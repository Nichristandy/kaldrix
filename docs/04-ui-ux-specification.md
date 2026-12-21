# 04 - UI/UX Specification

## 1. Visual direction
- Dark-first interface optimized for reading.
- Minimal chrome and low visual noise.
- Comic covers are the main visual element in the library.
- Clear typography and strong contrast.
- Responsive layout, designed mobile-first.
- Avoid heavy animation and large UI dependencies.

## 2. Screens

### Login
- Kaldrix wordmark/title.
- Username and password fields.
- Show/hide password control.
- Login button and clear validation feedback.
- No sign-up link.
- Setup screen appears only before the owner account has been initialized.

### Library
Header:
- App name/logo.
- Search.
- Upload action.
- Settings.
- Logout.

Main content:
- Responsive cover grid.
- Comic title.
- Page count.
- Processing badge when not ready.
- Last-read indicator or progress.
- Empty state with upload call to action.

Desktop:
- Grid may use 5-7 columns depending on viewport.
Mobile:
- Grid uses 2 columns by default, with spacing and cover sizes optimized for touch.

### Upload dialog/page
- Drag-and-drop zone on desktop.
- File picker on mobile.
- Accepted formats shown: CBR, CBZ, PDF.
- Upload progress.
- Processing progress/status where measurable.
- Clear failure message and retry action.
- Do not imply extraction progress is exact if the processor cannot measure it.

### Comic details
- Large cover.
- Title and source format.
- Page count and file size.
- Continue reading / start reading.
- Rebuild cache action.
- Delete action with confirmation.

### Reader
- Main focus is the page image.
- Minimal top bar with back/library, title, page count, and menu.
- Previous/next controls.
- Page indicator.
- Fit width / fit page.
- Zoom controls.
- Fullscreen control.
- Keyboard arrows on desktop.
- Touch swipe on mobile.
- Tap zones may be supported, but must not interfere with zoom or controls.
- Remember reading direction setting can be considered later; default to left-to-right navigation.
- Restore current page after refresh or reopening.

### Settings
- Optimization format and quality.
- Preserve original dimensions enabled by default.
- Storage usage if measured reliably.
- Rebuild cache explanation.
- App version.
- Logout.

## 3. Reader performance requirements
- Render current page promptly.
- Load only current page and a small number of adjacent pages.
- Revoke object URLs when no longer needed.
- Avoid retaining large decoded images unnecessarily.
- Keep controls usable with one hand on mobile.
- Prevent accidental page turns while the user is interacting with zoom/pan.
- Persist progress after page changes with a debounce and on page exit where possible.

## 4. Accessibility
- Keyboard focus indicators.
- Semantic buttons and form labels.
- Sufficient contrast.
- Touch targets around 44px where practical.
- Do not rely on color alone for processing states.
- Respect reduced-motion preference.

## 5. PWA behavior
- App name: Kaldrix.
- Short name: Kaldrix.
- Display mode: standalone.
- Theme/background colors consistent with app theme.
- Cache frontend shell only by default.
- Authenticated comic images and API data must not be placed into a shared cache without an explicit private offline design.
- If offline, show that network access is required for library and comic content not already available.
