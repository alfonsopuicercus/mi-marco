import gzip
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from pack_marco import pack_page


class MarcoAssetTest(unittest.TestCase):
    def test_lossless_utf8_and_deterministic_gzip(self):
        with TemporaryDirectory() as tmp:
            source = Path(tmp) / "marco.html"
            target = Path(tmp) / "marco.html.gz"
            source.write_text('<html lang="es">Mamá y yo</html>', encoding="utf-8")
            pack_page(source, target)
            packed = target.read_bytes()
            self.assertEqual(gzip.decompress(packed), source.read_bytes())
            self.assertEqual(packed[4:8], bytes(4))
            pack_page(source, target)
            self.assertEqual(target.read_bytes(), packed)

    def test_missing_or_incomplete_page_fails_the_build(self):
        with TemporaryDirectory() as tmp:
            source = Path(tmp) / "marco.html"
            target = Path(tmp) / "marco.html.gz"
            with self.assertRaises(FileNotFoundError):
                pack_page(source, target)
            source.write_text("<html>", encoding="utf-8")
            with self.assertRaises(ValueError):
                pack_page(source, target)
            self.assertFalse(target.exists())


class MarcoFirmwareTest(unittest.TestCase):
    """Check a local build without requiring a physical frame."""

    root = Path(__file__).resolve().parents[1]
    image = root / "build" / "esp32-photoframe.bin"

    @unittest.skipUnless(
        image.exists(), "Build the custom firmware to inspect its assets"
    )
    def test_both_uis_and_iphone_icon_are_embedded(self):
        image = self.image.read_bytes()
        source = (self.root / "marco/index.html").read_bytes()
        compressed = (self.root / "build/esp-idf/main/marco.html.gz").read_bytes()
        self.assertEqual(gzip.decompress(compressed), source)
        self.assertIn(b"/apple-touch-icon.png", source)
        icon = (self.root / "marco/apple-touch-icon.png").read_bytes()
        self.assertEqual(icon[:8], b"\x89PNG\r\n\x1a\n")
        self.assertEqual(icon[16:24], (180).to_bytes(4, "big") * 2)
        original = (self.root / "main/webapp/index.html.gz").read_bytes()
        for asset, name in [
            (compressed, "Spanish UI"),
            (original, "original UI"),
            (icon, "iPhone icon"),
            (b"/apple-touch-icon.png\0", "icon path"),
            (b"image/png\0", "PNG media type"),
            (b"/original\0", "original path"),
        ]:
            self.assertTrue(asset in image, f"Missing {name} in the firmware")
