# Redline

A private PDF studio that runs entirely in the browser. Files, scans, signatures and OCR stay on the device: there is no server, no account and no telemetry, and the production build's content security policy blocks requests to any other origin. After the first visit it works offline.

## What it does

| Tool | Notes |
| --- | --- |
| Pages | Merge, reorder, rotate, copy, delete, split to ZIP, export as JPEG or PNG |
| Edit text | Rewrite a line in place or add new text, including Devanagari |
| Mark up | Highlight and pen with adjustable opacity, sticky notes |
| Sign | Draw a signature or lift one from a photo. Up to five stay saved on the device |
| Forms | Fill fields, add text, check, date and list fields, mark them required, keep them fillable or flatten them on save |
| Redact | By area, search or pattern (emails, phones, cards, 12-digit IDs, PAN, amounts), covered in black or white. Marked pages are rebuilt as images, then audited |
| OCR | English and Hindi, adds a searchable text layer |
| Compress | Presets or a target size, optional grayscale, with a before and after view |
| Stamp | Watermarks and page numbers |
| Scan | Camera or photos to PDF, with turning, cropping and clean-up filters |

## Run it

Needs Node 22 or later.

```sh
npm install
npm run dev        # development server
npm run build      # type check and production build into dist/
npm run preview    # serve dist/ on http://localhost:4173
```

## Test it

```sh
npm test                               # unit tests
npx playwright install chromium        # once
npm run test:e2e                       # builds, then runs at 375×812 and 1440×900
```

## Host it

Upload `dist/` to any static host. Serve it over HTTPS (service workers and the camera need it) and from the root of a domain or subdomain, because the app's paths start at `/`. The first visit loads about 100 kB, compressed; PDF engines load when a file is opened, and the OCR pack (about 7 MB) downloads only when asked for.

## Good to know

- **Editing text covers the old words, it does not delete them.** The original text stays in the file under the replacement. To remove something secret, use Redact.
- **Redaction cannot be undone** once applied. Redacted pages become images, so run OCR on them if you need searchable text.
- Opening a password-protected PDF asks for its password and saves an unprotected copy.
- **The last 10 documents are kept as drafts** in the browser's storage, so Home and a crash lose nothing. Delete them from the start screen or in Settings. Close removes the open document at once.
- **Low-memory devices get Eco Mode**: fewer pages drawn at once and OCR in smaller batches. If a worker crashes, the page or scan is tried once more with half the pixels, and pages that still fail are named.
- Settings has "Verify offline readiness", which checks that everything needed is stored on the device.
- Browsers: Chrome or Edge 111+, Safari 16.4+, Firefox 128+.

## Layout

```
src/core        PDF loading and export, storage, device tiers, canvas pool, and one engine per tool
src/workers     image and OCR workers, job queue
src/types       the shared data contract
src/store       document state with undo, session, preferences, UI state
src/components  interface: layout, viewer, tools, settings
src/tests       unit tests
e2e             browser tests
scripts         copies the pdf.js and Tesseract files into public/, draws the icons
```

`scripts/copy-assets.mjs` also corrects a one-word bug in Tesseract.js 7.0.0's worker. It stops the build if the line it expects is not there, so check it when upgrading.

## Third-party licences

Libraries are MIT, ISC or Apache 2.0. The Noto fonts in `public/fonts` are under the SIL Open Font License, and the language data in `public/tessdata` is Apache 2.0.
