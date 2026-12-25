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
| Compress | Four presets (Lossless, High, Ebook, Screen), optional grayscale on Screen, the common upload limits the result fits under, and a before and after view |
| Stamp | Watermarks and page numbers |
| Scan | Camera or photos to PDF: the page is outlined live, shot by itself when held still ("Auto", can be switched off), cropped and straightened, with a torch where the camera has one, corners to adjust by hand under a magnifier, turning and clean-up filters |
| Read | Find in the document (also in OCR text), go to a page, select and copy text, copy a page's text |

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

## Android app

The same build runs as an Android app (Android 8 or later) through a thin Capacitor shell in `android/`. The app scans documents with the camera, opens PDFs and images from the file picker, and takes them from other apps through "Open with" and "Share". Saving opens the system "save as" picker; sharing opens the system share sheet; printing opens Android's print dialog. The browser version has no Print button, because the content security policy does not allow the frame it would need.

What differs from the browser:

- Every file ships inside the app, including both OCR languages and the fonts. There is no service worker and nothing to download.
- Android backup and device transfer are switched off for the app, so documents, drafts and signatures stay on the device. Uninstalling the app deletes them.
- The app asks for the camera only when the scanner opens. It declares the internet permission because Android's WebView needs it to load the app from its own package; the app makes no network requests.
- Back closes the open panel, then returns to the start screen, then leaves the app.
- The start screen can list the PDFs stored on the phone, newest first, to open one with a tap. This needs Android's "All files access" (on Android 8 to 10, permission to read storage), which the app asks for only when you tap "Show the PDFs", never at start. The list can be filtered and sorted by date, name or size. The app only reads: it lists file names, folders, sizes and dates, copies the one file you tap into its own storage to open it, and never changes, moves or deletes a file. Nothing leaves the device. Without the permission everything else works as before.
- Google Play allows "All files access" only for apps whose core purpose needs it and asks for a declaration when the app is published. For a Play release, expect to justify it or to build without the list (remove the two storage permissions from `AndroidManifest.xml` and the `DevicePdfs` section from the start screen). Installing the APK directly is not affected.

Build it (needs Node 24 for the Capacitor CLI, JDK 21 and the Android SDK with `platforms;android-37.0` and `build-tools;36.0.0`):

```sh
npm run android:sync                               # web build, copied into android/
cd android
./gradlew :app:testDebugUnitTest                   # JVM tests of the file rules
./gradlew :app:assembleDebug                       # app/build/outputs/apk/debug/app-debug.apk
./gradlew :app:assembleRelease                     # app/build/outputs/apk/release/
```

A release build is signed when `REDLINE_KEYSTORE` (absolute path), `REDLINE_KEYSTORE_PASSWORD`, `REDLINE_KEY_ALIAS` and `REDLINE_KEY_PASSWORD` are set, as environment variables or `-P` properties. Without them the result is `app-release-unsigned.apk`, which Android does not install. Keep the keystore out of the repository and do not lose it: Android only installs an update that is signed with the same key.

`npm run android:icons` draws the launcher icons again from `public/icons`.

## Good to know

- **Editing text covers the old words, it does not delete them.** The original text stays in the file under the replacement. To remove something secret, use Redact.
- **Redaction cannot be undone** once applied. Redacted pages become images, so run OCR on them if you need searchable text.
- Opening a password-protected PDF asks for its password and saves an unprotected copy.
- **The last 10 documents are kept as drafts** in the browser's storage, so Home and a crash lose nothing. Delete them from the start screen or in Settings. Close removes the open document at once.
- **Low-memory devices get Eco Mode**: fewer pages drawn at once and OCR in smaller batches. If a worker crashes, the page or scan is tried once more with half the pixels, and pages that still fail are named.
- Settings has "Check offline use", which checks that everything needed is stored on the device.
- Browsers: Chrome or Edge 111+, Safari 16.4+, Firefox 128+.

## Layout

```
src/core        PDF loading and export, storage, device tiers, canvas pool, and one engine per tool
src/workers     image and OCR workers, job queue
src/types       the shared data contract
src/store       document state with undo, session, preferences, UI state
src/components  interface: layout, viewer, tools, settings
src/tests       unit tests
e2e             browser tests, also of the Android bridge with a stand-in app shell
android         Android app shell: file plugin, manifest, icons
scripts         copies the pdf.js and Tesseract files into public/, draws the icons
```

`scripts/copy-assets.mjs` also corrects a one-word bug in Tesseract.js 7.0.0's worker. It stops the build if the line it expects is not there, so check it when upgrading.

## Third-party licences

Libraries are MIT, ISC or Apache 2.0. The Noto fonts in `public/fonts` are under the SIL Open Font License, and the language data in `public/tessdata` is Apache 2.0.
