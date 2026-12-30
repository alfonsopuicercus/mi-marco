# Mi marco album export

This utility makes a private local copy of the Mi marco .8 or .9 EE04 library. It has no upload, restore or firmware commands. It uses Python 3.9+ and the standard library.

## Export and verify

Run from the checkout on the Mac that holds the verified installation marker. Use a trusted home network. Wait until the frame is idle and leave albums and the display unchanged during both reads. If local discovery fails, replace `photoframe.local` with the frame's current private IPv4 address.

```sh
python3 -B scripts/album_export/export_frame.py --host photoframe.local
```

The program requires one `Backups/*/install-verified.txt` under `~/Library/Application Support/Family Photo Frame/`. It verifies the device identity against that local marker before reading albums and checks again between and after the two passes. The only requests are direct HTTP GETs for system info, album and image listings, photo files and the current image. Router settings, Wi-Fi credentials and schedule configuration stay out of the export.

Each successful run prints a new owner-only directory inside `~/Library/Application Support/Family Photo Frame/Album Exports/`. The directory contains a manifest, its SHA-256 checksum and private image data. Keep the entire directory outside the checkout, cloud sync and public logs. An editable JPEG can include the area outside its visible crop. Local permissions do not encrypt the files.

To verify a copy offline, give the full directory path printed by the export.

```sh
python3 -B scripts/album_export/export_frame.py --verify "/absolute/path/to/the/export"
```

The checksum detects accidental changes. Two matching reads provide a consistency check. The frame offers no transactional snapshot. A failed run leaves earlier exports intact. Ignore any hidden `.partial-*` directories left by an interrupted process.

## Contents and limits

- `manifest.json` contains `format` (`mi-marco-export-v1`), `created_at` (UTC), `firmware`, `albums` and `current`. The ordered albums retain their internal names, enabled flags and ordered `images`, including disabled or empty albums.
- Each image records `filename`, `thumbnail`, `epd` and `jpeg`. Both file references have `path` (`blobs/<sha256>`), `sha256` and `bytes`. Duplicate bytes share storage while each album entry remains distinct. Compressed panel files and JPEGs including embedded edit data are copied byte for byte.
- `current.epd` and `current.jpeg` independently hold a file reference or `null` if that endpoint returned 404 on both passes. These are the frame's current files. They cannot establish which album was selected if identical copies exist.
- An unsupported album file type, missing JPEG, inconsistent inventory, changed file, invalid EPD, invalid JPEG boundary or HTTP failure aborts the export. Checks include gzip CRC, 192,000 packed bytes, valid ink codes, JPEG boundary markers and file hashes. JPEG pixels and embedded recipes are not decoded.
- This is a copy of the visible album inventory and display files. It cannot recover uncropped phone originals, orphaned thumbnails, history, settings or flash contents.

## Offline tests

```sh
python3 -B -m unittest discover -s scripts/album_export -v
```

The tests use synthetic bytes and a simulated device with temporary private directories.
