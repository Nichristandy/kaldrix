# 01 - Product Requirements Document

## 1. Product vision
Build a lightweight, fast, responsive, installable personal comic reader that can be accessed securely from anywhere.

Working name: **Kaldrix**.

## 2. Target user
One owner using personal devices:
- Desktop/laptop browser
- Mobile browser
- Tablet browser
- Installed PWA where supported

There is no public sign-up and no multi-user administration in the MVP.

## 3. Core user journey
1. Open the Kaldrix URL.
2. Authenticate with the owner's credentials.
3. View the comic library.
4. Upload a `.cbr`, `.cbz`, or PDF through the UI.
5. The server stores the original file and processes it in the background.
6. The comic appears in the library when processing is complete.
7. Open a comic and read it.
8. Kaldrix automatically saves reading progress.
9. Continue reading from another authenticated device.

## 4. MVP functional requirements

### Authentication
- Provide a login screen.
- Use one owner account.
- No public registration.
- Provide logout.
- Protect all library pages and private APIs.
- Use server-side sessions and secure cookies.
- Provide a documented first-run admin bootstrap process using environment variables or a one-time setup command.
- Do not expose passwords, password hashes, session IDs, or secrets to the frontend.

### Library
- Show comics in a responsive cover grid.
- Show title, file type, processing status, page count when available, and last-read information.
- Search by title.
- Sort by title, date added, and last read.
- Filter by processing status and file type.
- Provide an empty state and useful error states.

### Upload and processing
- Upload from the browser UI.
- Accept `.cbr`, `.cbz`, and PDF.
- Show upload progress and processing status.
- Validate extension, file signature/content, size limits, archive entries, and extraction paths.
- Store the original upload unchanged.
- Extract/convert pages into regenerable cache.
- Generate a cover thumbnail.
- Prevent path traversal and archive extraction attacks.
- Handle duplicate uploads safely. At minimum, calculate a SHA-256 hash and warn or reject exact duplicates.
- Do not block the entire server while processing a large archive. Use a bounded background job queue with concurrency defaulting to 1.

### Reader
- Display one page at a time by default.
- Support next/previous page.
- Support keyboard arrows on desktop.
- Support touch swipe on mobile.
- Support fit-width and fit-page modes.
- Support zoom.
- Support fullscreen where available.
- Display current page and total pages.
- Save reading progress automatically, with debouncing.
- Restore the last-read page when reopening a comic.
- Load the current page and nearby pages progressively. Do not fetch every page at once.

### PWA
- Include a valid web app manifest and install icons.
- Make the app installable where supported.
- Cache the application shell and static assets.
- Do not cache authenticated API responses or private comic pages in a shared/public service-worker cache by default.
- Show a useful offline state. Remote comic reading is not guaranteed offline in MVP.
- Provide an update strategy so users can refresh to the latest deployed version.

### Settings
- Show storage usage if it can be measured reliably.
- Provide image processing defaults:
  - Preserve original dimensions.
  - WebP output.
  - Initial quality 88.
- Provide a way to rebuild cache for a comic.
- Provide delete comic with confirmation. Deleting a comic removes its original, cache, thumbnail, and related metadata.

## 5. Non-functional requirements
- Lightweight frontend with minimal dependencies.
- Responsive from 360px mobile width upward.
- Secure remote access over HTTPS.
- Avoid loading entire archives or entire books into RAM.
- Use streaming uploads and bounded processing.
- Use persistent volumes for database and files.
- Log errors without logging credentials, cookies, or sensitive tokens.
- Provide health-check endpoint.
- Support graceful shutdown.
- Keep code modular and maintainable.

## 6. Out of scope for MVP
- Multiple users, invitations, roles, and public registration.
- Social features, comments, ratings, and sharing.
- Cloud sync with third-party services.
- OCR, translation, AI summaries, and recommendations.
- Editing or destructively recompressing the original CBR/CBZ archive.
- Guaranteed offline storage of the full comic library.
- Native iOS/Android applications.

## 7. Acceptance criteria
- Owner can log in and log out.
- Unauthenticated users cannot access the library, comic metadata, original files, page images, or private APIs.
- Owner can upload valid CBR, CBZ, and PDF files from desktop and mobile.
- Invalid or malicious archives fail safely and do not write outside storage directories.
- Original upload remains intact after processing.
- Processed pages are available to the reader.
- Cache can be deleted and regenerated from the original.
- Reading progress persists across devices.
- PWA can be installed where supported.
- Application and data survive container redeployment when persistent volumes are configured.
- A clean deployment can be completed through Dokploy using the documented steps.
