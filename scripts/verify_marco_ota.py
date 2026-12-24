"""Refuse to publish anything except a matching EE04 application image."""

import argparse
import hashlib
import re
from pathlib import Path

# The installed EE04 uses two 3.5 MiB OTA slots. Never distribute a new partition
# layout automatically, even if an application compiled against it would fit.
PARTITION_SHA256 = "ab499245c20a38f4516596ca5d9feb8d582b054ca4321e0fddab668e73f185ef"
BOARD = b"PHOTOFRAME_BOARD:seeedstudio_xiao_ee04\0"


def verify_image(app: bytes, version: str) -> str:
    if not re.fullmatch(r"v2\.26\.0-marco\.[1-9][0-9]{0,8}", version):
        raise ValueError("Unexpected Mi marco release tag")
    if len(app) < 288 or len(app) > 0x380000:
        raise ValueError("Invalid size for the installed OTA slot")
    if app[0] != 0xE9 or app[12:14] != b"\x09\x00":
        raise ValueError("Expected an ESP32-S3 image")
    if app[32:36] != bytes.fromhex("3254cdab"):
        raise ValueError("Missing ESP-IDF application descriptor")
    if app[48:80].split(b"\0")[0] != version.encode("ascii"):
        raise ValueError("The firmware version must match the release tag")
    if app[80:112].split(b"\0")[0] != b"esp32-photoframe" or BOARD not in app:
        raise ValueError("Expected the EE04 photo frame application")
    if app[23] != 1 or hashlib.sha256(app[:-32]).digest() != app[-32:]:
        raise ValueError("Invalid ESP-IDF image checksum")
    return hashlib.sha256(app).hexdigest()


def verify_build(build: Path, version: str) -> str:
    table = build / "partition_table/partition-table.bin"
    if hashlib.sha256(table.read_bytes()).hexdigest() != PARTITION_SHA256:
        raise ValueError("The partition layout has changed")
    return verify_image((build / "esp32-photoframe.bin").read_bytes(), version)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("version")
    parser.add_argument("--build", type=Path, default=Path("build"))
    args = parser.parse_args()
    print(verify_build(args.build, args.version))
