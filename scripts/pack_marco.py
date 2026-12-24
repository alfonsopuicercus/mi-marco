"""Pack the self-contained Spanish frame UI into a deterministic gzip asset."""

import gzip
import sys
from pathlib import Path


def pack_page(source: Path, destination: Path) -> None:
    document = source.read_bytes()
    text = document.decode("utf-8").lower()
    if "<html" not in text or "</html>" not in text:
        raise ValueError(f"Expected a complete HTML document in {source}")
    destination.write_bytes(gzip.compress(document, compresslevel=9, mtime=0))


if __name__ == "__main__":
    pack_page(Path(sys.argv[1]), Path(sys.argv[2]))
