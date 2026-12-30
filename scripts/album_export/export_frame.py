"""GET-only album export for the 800x480 EE04 running Mi marco .8."""

import argparse
import hashlib
import http.client
import ipaddress
import json
import os
import re
import shutil
import socket
import stat
import tempfile
import time
import zlib
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote

ROOT = Path.home() / "Library/Application Support/Family Photo Frame"
VERSION = "v2.26.0-marco.8"
SUPPORTED = (VERSION, "v2.26.0-marco.9")
FORMAT = "mi-marco-export-v1"
LIMIT = 1024 * 1024
PANEL_SIZE = 800 * 480 // 2
INKS = (0, 1, 2, 3, 5, 6)
PIXEL_PAIRS = {a * 16 + b for a in INKS for b in INKS}


class ExportError(Exception):
    """Only fixed messages, with no private paths, device IDs or API data."""


def require(condition, message):
    if not condition:
        raise ExportError(message)


def verified_device(root):
    markers = list((root / "Backups").glob("*/install-verified.txt"))
    require(len(markers) == 1, "Expected exactly one verified installation marker.")
    marker = markers[0]
    require(
        marker.is_file()
        and not any(
            p.is_symlink() for p in (marker, marker.parent, marker.parent.parent)
        ),
        "Invalid installation marker.",
    )
    return marker.parent.name


def local_reader(host):
    if host == "photoframe.local":
        host = socket.gethostbyname(host)
    addr = ipaddress.IPv4Address(host)
    require(
        any(
            addr in ipaddress.ip_network(net)
            for net in ("192.168.0.0/16", "10.0.0.0/8", "172.16.0.0/12")
        ),
        "Use the frame's private home IPv4 address.",
    )

    def get(path):
        # Pin the resolved IP across both passes. No proxy, redirects or writes.
        for attempt in range(3):
            conn = http.client.HTTPConnection(str(addr), 80, timeout=15)
            try:
                conn.request(
                    "GET", "/api/" + path, headers={"Cache-Control": "no-cache"}
                )
                response = conn.getresponse()
                if response.status == 404 and path in ("current-epd", "current_image"):
                    return None
                if response.status == 503:
                    raise OSError("Busy")
                require(response.status == 200, "Unexpected frame HTTP status.")
                data = response.read(LIMIT + 1)
                require(0 < len(data) <= LIMIT, "Empty or oversized frame response.")
                if response.length:
                    raise OSError("Truncated")
                return data
            except (OSError, http.client.HTTPException):
                if attempt == 2:
                    raise ExportError(
                        "The frame is busy or unreachable. Retry when idle."
                    ) from None
                time.sleep(1 + attempt)
            finally:
                conn.close()

    return get


def check_device(get, expected_id):
    info = json.loads(get("system-info"))
    require(
        isinstance(info, dict)
        and info.get("device_id") == expected_id
        and info.get("version") in SUPPORTED
        and info.get("project_name") == "esp32-photoframe"
        and info.get("board_name") == "seeedstudio_xiao_ee04"
        and info.get("panel") == "7in3_spectra6"
        and info.get("has_flash_storage") is True
        and (info.get("width"), info.get("height")) == (800, 480),
        "Frame identity, firmware, panel or storage mismatch.",
    )

    return info["version"]


def validate_name(value, seen):
    require(
        isinstance(value, str)
        and value
        and value.isprintable()
        and not value.startswith(".")
        and not any(s in value for s in ("..", "/", "\\"))
        and value not in seen,
        "Invalid or duplicate album or image name.",
    )
    seen.add(value)


def validate_album(album, seen):
    validate_name(album["name"], seen)
    require(type(album["enabled"]) is bool, "Invalid album enable flag.")


def validate_pair(item, names):
    filename = item["filename"]
    validate_name(filename, names)
    require(
        filename.lower().endswith(".epdgz")
        and item.get("thumbnail") == filename.rsplit(".", 1)[0] + ".jpg",
        "Unsupported image or missing JPEG. No partial export will be published.",
    )
    validate_name(item["thumbnail"], names)


def describe(data, kind):
    require(0 < len(data) <= LIMIT, "File size outside the supported range.")
    if kind == "epd":
        # Bound inflation and require exactly one complete gzip stream with a valid CRC.
        inflater = zlib.decompressobj(16 + zlib.MAX_WBITS)
        raw = inflater.decompress(data, PANEL_SIZE + 1)
        require(
            inflater.eof
            and not inflater.unused_data
            and len(raw) == PANEL_SIZE
            and set(raw) <= PIXEL_PAIRS,
            "Invalid EE04 panel data.",
        )
    else:
        # Keep JPEG APP15 editing masters and recipes intact. Never re-encode.
        require(
            data.startswith(b"\xff\xd8\xff") and data.endswith(b"\xff\xd9"),
            "Invalid JPEG boundary markers.",
        )
    digest = hashlib.sha256(data).hexdigest()
    return {"path": "blobs/" + digest, "sha256": digest, "bytes": len(data)}


def write_private(path, data):
    with path.open("xb") as f:
        os.fchmod(f.fileno(), 0o600)
        f.write(data)
        f.flush()
        os.fsync(f.fileno())


def read_library(get, folder):
    def save(route, kind, optional=False):
        data = get(route)
        if optional and data is None:
            return None
        ref = describe(data, kind)
        if folder is not None:
            path = folder / ref["path"]
            if not path.exists():
                write_private(path, data)
        return ref

    albums = json.loads(get("albums"))
    require(type(albums) is list and albums, "Missing album inventory.")
    seen, library = set(), []
    for album in albums:
        validate_album(album, seen)
        name = album["name"]
        images = json.loads(get("images?album=" + quote(name, safe="")))
        require(type(images) is list, "Invalid image inventory.")
        names, pairs = set(), []
        for image in images:
            require(image.get("album") == name, "Inconsistent album membership.")
            validate_pair(image, names)
            pair = {}
            for field, kind in (("filename", "epd"), ("thumbnail", "jpeg")):
                pair[field] = image[field]
                path = quote(name + "/" + image[field], safe="")
                pair[kind] = save("image?filepath=" + path, kind)
            pairs.append(pair)
        library.append({"name": name, "enabled": album["enabled"], "images": pairs})
    return {
        "albums": library,
        "current": {
            "epd": save("current-epd", "epd", optional=True),
            "jpeg": save("current_image", "jpeg", optional=True),
        },
    }


def private_path(path, directory=False):
    st = path.lstat()
    correct_kind = stat.S_ISDIR(st.st_mode) if directory else stat.S_ISREG(st.st_mode)
    require(
        correct_kind and st.st_uid == os.getuid() and st.st_mode & 0o077 == 0,
        "Expected an owner-only private file or directory.",
    )
    if not directory:
        require(
            st.st_nlink == 1 and 0 < st.st_size <= LIMIT,
            "Unexpected file link or size.",
        )


def verify(folder):
    """Offline readback. Never follow paths supplied by an album or a manifest."""
    private_path(folder, directory=True)
    private_path(folder / "blobs", directory=True)
    private_path(folder / "manifest.json")
    private_path(folder / "manifest.sha256")
    raw = (folder / "manifest.json").read_bytes()
    require(
        (folder / "manifest.sha256").read_text()
        == hashlib.sha256(raw).hexdigest() + "\n",
        "Manifest checksum mismatch.",
    )
    doc = json.loads(raw)
    require(
        doc["format"] == FORMAT
        and doc["firmware"] in SUPPORTED
        and type(doc["albums"]) is list
        and doc["albums"],
        "Invalid export format.",
    )
    blobs = set()

    def check(ref, kind):
        digest = ref["sha256"]
        require(re.fullmatch(r"[a-f0-9]{64}", digest), "Malformed blob digest.")
        path = folder / "blobs" / digest
        private_path(path)
        require(
            describe(path.read_bytes(), kind) == ref, "Image checksum or size mismatch."
        )
        blobs.add(digest)

    seen = set()
    for album in doc["albums"]:
        validate_album(album, seen)
        require(type(album["images"]) is list, "Invalid stored collection.")
        names = set()
        for pair in album["images"]:
            validate_pair(pair, names)
            for key in ("epd", "jpeg"):
                check(pair[key], key)
    for key in ("epd", "jpeg"):
        if doc["current"][key] is not None:
            check(doc["current"][key], key)
    require(
        blobs == {p.name for p in (folder / "blobs").iterdir()},
        "Unexpected blob inventory.",
    )
    return doc


def export(root, get):
    private_path(root, directory=True)
    require(
        root.resolve() == root
        and not any((p / ".git").exists() for p in [root, *root.parents]),
        "Use the private Application Support folder outside source control.",
    )
    expected = verified_device(root)
    version = check_device(get, expected)
    parent = root / "Album Exports"
    parent.mkdir(mode=0o700, exist_ok=True)
    private_path(parent, directory=True)
    require(not (parent / ".git").exists(), "Export destination is a repository.")
    now = datetime.now(timezone.utc)
    stage = Path(tempfile.mkdtemp(dir=parent, prefix=".partial-"))
    try:
        (stage / "blobs").mkdir(mode=0o700)
        library = read_library(get, stage)
        require(
            check_device(get, expected) == version, "Firmware changed during export."
        )
        require(
            read_library(get, None) == library,
            "Frame contents changed during export. Retry.",
        )
        require(
            check_device(get, expected) == version, "Firmware changed during export."
        )
        doc = {
            "format": FORMAT,
            "created_at": now.isoformat(),
            "firmware": version,
            **library,
        }
        raw = (json.dumps(doc, ensure_ascii=False, indent=2) + "\n").encode()
        write_private(stage / "manifest.json", raw)
        write_private(
            stage / "manifest.sha256", (hashlib.sha256(raw).hexdigest() + "\n").encode()
        )
        require(verify(stage) == doc, "Readback mismatch.")
        final = parent / (
            now.strftime("%Y%m%dT%H%M%SZ-") + stage.name.removeprefix(".partial-")
        )
        require(not final.exists(), "Duplicate export destination.")
        stage.rename(final)
        return final, doc
    except BaseException:
        shutil.rmtree(stage, ignore_errors=True)
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group(required=True)
    modes.add_argument("--host", help="Private IPv4 address or photoframe.local")
    modes.add_argument("--verify", type=Path, help="Verify an existing export offline")
    args = parser.parse_args()
    os.umask(0o077)
    try:
        if args.verify:
            doc = verify(args.verify)
        else:
            folder, doc = export(ROOT, local_reader(args.host))
            print("Private export:", folder)
        count = sum(len(a["images"]) for a in doc["albums"])
        print("Verified", len(doc["albums"]), "albums and", count, "EPD/JPEG pairs.")
        print(
            "Available current image files:",
            sum(x is not None for x in doc["current"].values()),
        )
    except ExportError as exc:
        parser.exit(1, str(exc) + "\n")
    except (
        OSError,
        ValueError,
        TypeError,
        KeyError,
        AttributeError,
        RecursionError,
        zlib.error,
    ):
        parser.exit(
            1,
            "Invalid data, address, or filesystem error. No private details printed.\n",
        )


if __name__ == "__main__":
    main()
