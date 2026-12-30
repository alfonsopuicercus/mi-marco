"""Offline EE04 fixtures. No home network, frame, photo library or credentials."""

import gzip
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import export_frame as m

EPD = gzip.compress(b"\x51" * m.PANEL_SIZE, mtime=0)
# Synthetic JPEG envelope with a Mi marco APP15 segment. No real photo.
JPEG = b"\xff\xd8\xff\xef\x00\x10MARCO\x01\x00\x01sample\xff\xd9"
EPD_ROUTE = "image?filepath=Prueba%20%C3%B1%2Ftest.epdgz"
JPEG_ROUTE = "image?filepath=Prueba%20%C3%B1%2Ftest.jpg"
LIST_ROUTE = "images?album=Prueba%20%C3%B1"


def encoded(value):
    return json.dumps(value).encode()


class ExportTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.marker = self.root / "Backups" / "simulated" / "install-verified.txt"
        self.marker.parent.mkdir(parents=True)
        self.marker.touch()
        self.frame = {
            "system-info": encoded(
                dict(
                    device_id="simulated",
                    project_name="esp32-photoframe",
                    board_name="seeedstudio_xiao_ee04",
                    panel="7in3_spectra6",
                    has_flash_storage=True,
                    version=m.VERSION,
                    width=800,
                    height=480,
                )
            ),
            "albums": encoded(
                [
                    dict(name="Default", enabled=True),
                    dict(name="Prueba ñ", enabled=False),
                ]
            ),
            "images?album=Default": b"[]",
            LIST_ROUTE: encoded(
                [dict(filename="test.epdgz", thumbnail="test.jpg", album="Prueba ñ")]
            ),
            EPD_ROUTE: EPD,
            JPEG_ROUTE: JPEG,
            "current-epd": EPD,
            "current_image": JPEG,
        }

    def assert_rejected(self, read=None):
        with self.assertRaises((m.ExportError, m.zlib.error)):
            m.export(self.root, read or self.frame.__getitem__)
        self.assertEqual(list((self.root / "Album Exports").glob("*")), [])

    def test_round_trip_includes_disabled_album_and_current(self):
        folder, doc = m.export(self.root, self.frame.__getitem__)
        self.assertEqual(m.verify(folder), doc)
        self.assertNotIn(b"simulated", (folder / "manifest.json").read_bytes())
        self.assertEqual(
            doc["albums"][0], dict(name="Default", enabled=True, images=[])
        )
        self.assertFalse(doc["albums"][1]["enabled"])
        pair = doc["albums"][1]["images"][0]
        self.assertEqual(len(list((folder / "blobs").iterdir())), 2)
        for key, expected in (("epd", EPD), ("jpeg", JPEG)):
            self.assertEqual(doc["current"][key], pair[key])
            self.assertEqual((folder / pair[key]["path"]).read_bytes(), expected)
        for p in (folder, *folder.rglob("*")):
            self.assertEqual(p.stat().st_mode & 0o077, 0)
        again, _ = m.export(self.root, self.frame.__getitem__)
        self.assertNotEqual(folder, again)
        self.assertEqual(m.verify(folder), doc)

    def test_push_version_preserved(self):
        info = json.loads(self.frame["system-info"])
        info["version"] = "v2.26.0-marco.9"
        self.frame["system-info"] = encoded(info)
        folder, doc = m.export(self.root, self.frame.__getitem__)
        self.assertEqual(m.verify(folder)["firmware"], info["version"])
        info["version"] = "unknown"
        self.frame["system-info"] = encoded(info)
        with self.assertRaises(m.ExportError):
            m.check_device(self.frame.__getitem__, "simulated")

    def test_unavailable_display(self):
        self.frame.update({"current-epd": None, "current_image": None})
        _, doc = m.export(self.root, self.frame.__getitem__)
        self.assertEqual(doc["current"], dict(epd=None, jpeg=None))

    def test_identity_required_before_inventory(self):
        self.marker.unlink()
        self.assert_rejected(lambda _: self.fail("unexpected network read"))
        self.marker.touch()
        self.frame["system-info"] = b"{}"
        self.assert_rejected(
            lambda route: (
                self.frame[route]
                if route == "system-info"
                else self.fail("unexpected inventory read")
            )
        )

    def test_changes_between_passes_are_rejected(self):
        for path, replacement in (
            (JPEG_ROUTE, JPEG[:-2] + b"\x01\xff\xd9"),
            ("current-epd", None),
            ("albums", self.frame["albums"].replace(b"false", b"true")),
        ):
            with self.subTest(path=path):
                data = self.frame.copy()

                def changing_reader(route):
                    value = data[route]
                    if route == path:
                        data[route] = replacement
                    return value

                self.assert_rejected(changing_reader)

    def test_bad_inventory_or_file_is_rejected(self):
        image = json.loads(self.frame[LIST_ROUTE])[0]
        for path, value in (
            (LIST_ROUTE, encoded([dict(image, album="Default")])),
            (LIST_ROUTE, encoded([dict(image, thumbnail=None)])),
            (LIST_ROUTE, encoded([dict(image, filename="../test.epdgz")])),
            (LIST_ROUTE, encoded([image, image])),
            ("albums", encoded([dict(name="Default", enabled="true")])),
            (JPEG_ROUTE, JPEG[:-1]),
            (EPD_ROUTE, EPD[:-1]),
            (EPD_ROUTE, EPD + EPD),
            (EPD_ROUTE, gzip.compress(b"\x77" * m.PANEL_SIZE)),
            (EPD_ROUTE, gzip.compress(b"\x11" * (m.PANEL_SIZE + 1))),
        ):
            with self.subTest(path=path):
                self.assert_rejected(({**self.frame, path: value}).__getitem__)

    def test_offline_verifier_rejects_modified_data(self):
        folder, doc = m.export(self.root, self.frame.__getitem__)
        (folder / doc["current"]["jpeg"]["path"]).write_bytes(JPEG + JPEG)
        with self.assertRaises(m.ExportError):
            m.verify(folder)
        (folder / doc["current"]["jpeg"]["path"]).write_bytes(JPEG)
        manifest = folder / "manifest.json"
        manifest.write_bytes(manifest.read_bytes() + b" ")
        with self.assertRaises(m.ExportError):
            m.verify(folder)

    def test_symlink_or_repository_is_rejected(self):
        (self.root / "Album Exports").symlink_to(self.root, target_is_directory=True)
        with self.assertRaises(m.ExportError):
            m.export(self.root, self.frame.__getitem__)
        (self.root / "Album Exports").unlink()
        (self.root / ".git").mkdir()
        self.assert_rejected(lambda _: self.fail("unexpected network read"))

    @patch("export_frame.http.client.HTTPConnection")
    def test_get_only_private_no_redirect_or_missing_photo(self, connection):
        with self.assertRaises(m.ExportError):
            m.local_reader("203.0.113.1")
        connection.assert_not_called()
        read = m.local_reader("192.168.10.11")
        conn = connection.return_value
        response = conn.getresponse.return_value
        response.status = 302
        with self.assertRaises(m.ExportError):
            read("system-info")
        conn.request.assert_called_once_with(
            "GET", "/api/system-info", headers={"Cache-Control": "no-cache"}
        )
        response.status = 404
        self.assertIsNone(read("current_image"))
        with self.assertRaises(m.ExportError):
            read(JPEG_ROUTE)


if __name__ == "__main__":
    unittest.main()
