"""Host tests for the actual offline gallery walker with a fake panel."""

import ctypes
import gzip
import hashlib
import os
import shlex
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
# Use the host's SHA-256 for the PSA calls. No ESP-IDF or network dependency.
PSA = r"""
#pragma once
#include <stdint.h>
#ifdef __APPLE__
#include <CommonCrypto/CommonDigest.h>
typedef CC_SHA256_CTX psa_hash_operation_t;
#define SHA256_Init CC_SHA256_Init
#define SHA256_Update CC_SHA256_Update
#define SHA256_Final CC_SHA256_Final
#else
#define OPENSSL_SUPPRESS_DEPRECATED
#include <openssl/sha.h>
typedef SHA256_CTX psa_hash_operation_t;
#endif
#define PSA_HASH_OPERATION_INIT {0}
#define PSA_ALG_SHA_256 1
#define PSA_SUCCESS 0
#define psa_hash_setup(o, a) (SHA256_Init(o) == 1 ? 0 : -1)
#define psa_hash_update(o, p, n) (SHA256_Update(o, p, n) == 1 ? 0 : -1)
#define psa_hash_finish(o, p, n, z) (*(z) = (n), SHA256_Final(p, o) == 1 ? 0 : -1)
#define psa_hash_abort(o) ((void)(o))
"""
PANEL = r"""
#include <stdio.h>
#include "display_manager.h"
#include "esp_random.h"
int fail, calls;
char last_path[512];
uint32_t random_value;
uint32_t esp_random(void) { return random_value; }
esp_err_t display_manager_show_image(const char *path) {
    calls++;
    snprintf(last_path, sizeof(last_path), "%s", path);
    return fail ? ESP_FAIL : ESP_OK;
}
"""


def digest(data):
    return hashlib.sha256(data).hexdigest()[:16]


class OfflineGalleryTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        base = Path(tmp.name)
        cls.gallery = base / "images"
        (base / "psa").mkdir()
        (base / "psa/crypto.h").write_text(PSA)
        (base / "panel.c").write_text(PANEL)
        output = base / "gallery.so"
        cc = shlex.split(os.environ.get("CC", "cc"))
        # A standalone Command Line Tools installation also works without Xcode.
        tools = Path("/Library/Developer/CommandLineTools")
        if (
            sys.platform == "darwin"
            and "CC" not in os.environ
            and (tools / "usr/bin/clang").exists()
        ):
            cc = [
                str(tools / "usr/bin/clang"),
                "-isysroot",
                str(tools / "SDKs/MacOSX.sdk"),
            ]
        cmd = [
            *cc,
            "-std=gnu11",
            "-Wall",
            "-Wextra",
            "-Werror",
            "-fPIC",
            "-I",
            str(base),
            "-I",
            "host_tests/stubs",
            "-I",
            "main",
            f'-DFS_MOUNT_POINT="{base}"',
            "main/marco_offline.c",
            "main/album_name.c",
            str(base / "panel.c"),
            "-o",
            str(output),
        ]
        cmd += ["-dynamiclib"] if sys.platform == "darwin" else ["-shared", "-lcrypto"]
        subprocess.run(cmd, check=True, cwd=ROOT)
        cls.lib = ctypes.CDLL(str(output))
        cls.show = cls.lib.marco_offline_show
        cls.show.restype = ctypes.c_bool
        cls.show.argtypes = [
            ctypes.c_char_p,
            ctypes.c_bool,
            ctypes.POINTER(ctypes.c_int),
        ]

    def setUp(self):
        self.gallery.mkdir()
        self.addCleanup(shutil.rmtree, self.gallery)
        self.calls = ctypes.c_int.in_dll(self.lib, "calls")
        self.calls.value = 0
        self.fail = ctypes.c_int.in_dll(self.lib, "fail")
        self.fail.value = 0
        self.last = (ctypes.c_char * 512).in_dll(self.lib, "last_path")
        self.random = ctypes.c_uint32.in_dll(self.lib, "random_value")
        self.index = ctypes.c_int(-1)
        self.a = self.add_file("Local/A.epdgz", 17)
        self.b = self.add_file("Other/B.EPDGZ", 35)
        self.missing = "0" * 16

    def add_file(self, name, ink):
        # A long compressed stream exercises multiple read chunks.
        data = gzip.compress(bytes([ink]) * 192000, compresslevel=0, mtime=0)
        path = self.gallery / name
        path.parent.mkdir(exist_ok=True)
        path.write_bytes(data)
        return digest(data)

    def test_cloud_order_wrap_and_gaps(self):
        seq = (self.b + self.missing + self.a).encode()
        for idx, path in [
            (0, "Other/B.EPDGZ"),
            (2, "Local/A.epdgz"),
            (0, "Other/B.EPDGZ"),
        ]:
            self.assertTrue(self.show(seq, True, self.index))
            self.assertEqual(self.index.value, idx)
            self.assertEqual(Path(self.last.value.decode()), self.gallery / path)
        self.assertEqual(self.calls.value, 3)

    def test_random_avoids_current_and_duplicate_local_copies(self):
        self.add_file("Other/A.epdgz", 17)
        c = self.add_file("Other/C.epdgz", 16)
        seq = (self.a + self.b + c).encode()
        chosen = set()
        for seed in range(2):
            self.random.value = seed
            self.index.value = 1
            self.assertTrue(self.show(seq, False, self.index))
            chosen.add(self.index.value)
        self.assertEqual(chosen, {0, 2})

    def test_only_match_and_file_replaced_without_rename(self):
        self.index.value = 1
        seq = (self.missing + self.a).encode()
        self.assertTrue(self.show(seq, False, self.index))
        self.add_file("Local/A.epdgz", 18)
        self.assertFalse(self.show(seq, True, self.index))
        self.assertEqual(self.calls.value, 1)
        self.assertEqual(self.index.value, 1)

    def test_malformed_input_and_unlisted_files_never_trigger_display(self):
        for path in (
            ".hidden/no.epdgz",
            "Local/no.jpg",
            "Local/._ignore.epdgz",
            "Local/a..b.epdgz",
        ):
            hidden = self.add_file(path, 85)
        for text in [
            None,
            b"",
            b"0",
            b"A" * 16,
            b"x" * 16,
            self.missing.encode(),
            (self.a + "x").encode(),
            hidden.encode(),
        ]:
            self.assertFalse(self.show(text, True, self.index))
        self.assertFalse(self.show(self.a.encode(), True, None))
        self.assertEqual(self.calls.value, 0)
        self.assertEqual(self.index.value, -1)

    def test_failed_display_leaves_index_and_does_not_retry_other_photo(self):
        self.index.value = 0
        self.fail.value = 1
        self.assertFalse(self.show((self.a + self.b).encode(), True, self.index))
        self.assertEqual(self.index.value, 0)
        self.assertEqual(self.calls.value, 1)


if __name__ == "__main__":
    unittest.main()
