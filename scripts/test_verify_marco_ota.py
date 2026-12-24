import hashlib
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import verify_marco_ota as ota

VERSION = "v2.26.0-marco.6"


def image():
    header = bytearray(288)
    header[0] = 0xE9
    header[12] = 9
    header[23] = 1
    header[32:36] = bytes.fromhex("3254cdab")
    header[48:80] = VERSION.encode("ascii").ljust(32, b"\0")
    header[80:112] = b"esp32-photoframe".ljust(32, b"\0")
    body = bytes(header) + ota.BOARD
    return body + hashlib.sha256(body).digest()


class MarcoOtaTest(unittest.TestCase):
    def test_digest_covers_entire_distribution_file(self):
        app = image()
        self.assertEqual(
            ota.verify_image(app, VERSION), hashlib.sha256(app).hexdigest()
        )

    def test_tag_matches_image_and_channel(self):
        for version in ("v2.26.0", "v2.26.0-marco.7", VERSION + "-preview"):
            with self.subTest(version=version), self.assertRaises(ValueError):
                ota.verify_image(image(), version)

    def test_rejects_bad_sizes_merged_images_and_corruption(self):
        for app in (b"", image()[:256], bytes(0x380001), bytes(0x20000) + image()):
            with self.assertRaises(ValueError):
                ota.verify_image(app, VERSION)
        with self.assertRaisesRegex(ValueError, "checksum"):
            ota.verify_image(image()[:-1] + b"\0\0", VERSION)

    def test_rejects_wrong_target_despite_correct_checksum(self):
        for offset in (0, 12, 23, 32, 80, 288):
            with self.subTest(offset=offset), self.assertRaises(ValueError):
                body = bytearray(image()[:-32])
                body[offset] ^= 1
                ota.verify_image(body + hashlib.sha256(body).digest(), VERSION)

    def test_partition_changes_block_release(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "partition_table").mkdir()
            (root / "partition_table/partition-table.bin").write_bytes(b"changed")
            (root / "esp32-photoframe.bin").write_bytes(image())
            with self.assertRaisesRegex(ValueError, "partition"):
                ota.verify_build(root, VERSION)
            with patch.object(
                ota, "PARTITION_SHA256", hashlib.sha256(b"changed").hexdigest()
            ):
                self.assertEqual(
                    ota.verify_build(root, VERSION), ota.verify_image(image(), VERSION)
                )
