# Photo Scrub

Check a photo for hidden details and download a cleaned copy. Choose **Try a sample photo**, inspect the fictional location and camera details, then select **Clean & download**. Reopen `sample-holiday-clean.jpg` to check the result. Look for visible names or faces separately.

If a PNG is missing its end marker, get a complete copy of the original before cleaning. For local development, use Node.js 22 and npm.

**See what your photos give away. Remove it before you share.**

Photos carry hidden details: GPS coordinates, the camera's serial number, the exact time they were taken, the owner's name, and sometimes a small preview of the uncropped original. Photo Scrub shows you what is in each file in plain language, strips it without touching the pixels, and lets you blur or cover faces and number plates, all inside your browser tab.

**Nothing is uploaded.** There is no server, no account and no analytics. Files are read, cleaned and saved by the page itself, and a strict Content Security Policy blocks it from contacting any other site. The face finder model ships with the page.

![Photo Scrub on desktop](docs/screenshot-desktop.png)

<img src="docs/screenshot-mobile.png" alt="Photo Scrub on a phone" width="300">

![Several photos at once, with per-photo chips](docs/screenshot-batch.png)

## What it does

- **A plain verdict first** ("This photo reveals your location and camera serial number") with one "Clean & download" button. "See all details" lists everything found: GPS location (coordinates, plus a link you can choose to open in OpenStreetMap; no lookups happen on their own), camera make and model, camera and lens serial numbers, owner/artist name, date taken with timezone, software, maker notes, the embedded EXIF thumbnail (shown, because it can reveal a pre-crop version), XMP (creator, tool, GPS, edit history), IPTC (by-line, city…), JPEG comments, data hidden after the end of the image, and PNG `tEXt`/`zTXt`/`iTXt`/`tIME`/`eXIf` chunks.
- **Lossless cleaning**, verified by re-parsing the output:
  - **JPEG**: the segment stream is rewritten. APP1–APP15 and COM are dropped (EXIF, XMP, IPTC, MPF, vendor blocks), the JFIF APP0 is kept with any thumbnail removed, bytes after EOI are dropped. The ICC colour profile is kept by default (toggle under Options), as is the tiny Adobe APP14 colour-transform flag, which decoders need to show CMYK/YCCK files correctly. Quantisation tables, Huffman tables, frame headers and every scan are copied byte for byte.
  - **PNG**: critical chunks, transparency/animation chunks and (optionally) `iCCP`/`gAMA`/`sRGB`/`cHRM`/`pHYs` are kept; text, time, `eXIf` and unknown ancillary chunks are dropped. `IDAT` is untouched.
  - **WebP**: `EXIF` and `XMP ` RIFF chunks are removed (and optionally `ICCP`), the VP8X flags are cleared to match, and the RIFF size is fixed.
  - **HEIC**: explained and converted to JPEG through a canvas when the browser can decode it (for example Safari); otherwise you are told how to convert it.
- **Redaction** ("Cover faces & plates"): draw boxes by mouse or touch, move and resize them, delete them. "Find faces" runs MediaPipe's BlazeFace detector on-device (full image plus overlapping tiles for smaller faces) and adds suggested boxes. Effects: strong blur (default), solid box, pixelate. If the model cannot load, manual boxes still work.
- **Batch**: drop many photos, see a compact list with what each one reveals, "Clean all", then download each file or a ZIP. Cleaned files get a `-clean` suffix.
- **Before and after**: a diff of every finding, showing what was removed and what was kept.

### Honest limits

- Weak blur or large-pixel mosaics can sometimes be partly reversed or recognised. Strong settings are the default; use a solid box for anything sensitive.
- Covering an area or fixing rotation re-encodes the image (canvas output contains no metadata). Only the untouched path is lossless.
- Removing EXIF also removes the rotation flag. If a photo relies on it, Photo Scrub warns you and offers "Fix rotation", which re-encodes it upright.
- The face finder is a helper. It can miss small, turned or partly hidden faces. Always look at the photo before sharing.
- Nothing can remove what is visible in the picture itself: street signs, reflections, screens, house numbers.

## Develop

```bash
npm ci
npm run dev       # local server (copies the MediaPipe wasm runtime into public/ first)
npm test          # unit tests
npm run build     # static site in dist/
npm run sample    # regenerate the fictional sample photo and test fixtures (Python + Pillow)
```

The file-format code has no DOM dependencies and lives in [`src/lib/`](src/lib):

| File | What |
| --- | --- |
| `jpeg.ts` | Segment parser (fill bytes, progressive scans, RST markers, trailers), lossless stripper |
| `tiff.ts` | EXIF/TIFF reader: IFD0, Exif IFD, GPS IFD, IFD1 thumbnail, both byte orders |
| `png.ts` | Chunk parser, text chunk reader, stripper, CRC-32 |
| `webp.ts` | RIFF parser, stripper with VP8X flag fix-up |
| `inspect.ts` | Plain-language findings, reveal chips, before/after diff |
| `boxes.ts` | Box math for the editor: hit-testing, resizing, scaling, IoU |
| `redact.ts` | Blur, pixelate and solid fill on RGBA buffers |
| `verdict.ts` | The one-line summary shown on the verdict card |

The sample photo (`public/sample.jpg`) is generated by `scripts/make-sample.py`: a drawn scene with a cartoon face and a toy car with a made-up plate, plus fictional EXIF (camera, serials, owner, GPS, thumbnail), XMP, IPTC, ICC and a comment. The same script writes the PNG, WebP and progressive-JPEG fixtures the tests use.

## Deploy

`.github/workflows/pages.yml` runs the tests, builds and publishes `dist/` to GitHub Pages on every push to `main`. Enable it once under **Settings → Pages → Source: GitHub Actions**.

## Credits

Face detection: [MediaPipe Tasks Vision](https://ai.google.dev/edge/mediapipe/solutions/vision/face_detector) with the BlazeFace short-range model (Apache 2.0). ZIP: [JSZip](https://stuk.github.io/jszip/). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## License

MIT
