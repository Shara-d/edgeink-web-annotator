# EdgeInk — Web Page Annotator & Full-Page Capture (for Brave Browser)

A local, offline, privacy-first Manifest V3 extension that brings **Microsoft Edge PDF Editor–style annotation tools** to any webpage — complete with **full-page scrolling screenshots** (beginning to end) with all your highlights, drawings, text boxes, shapes, and sticky notes baked right in.

## Features

- **Text Highlight** (`H`) — 5 Edge-style colors + custom color picker; works smoothly across links, bold text, and multiple paragraphs. Clicking any highlight lets you recolor it, switch type (Highlight / Underline / Strikethrough), attach a comment, or delete it.
- **Underline** (`U`) & **Strikethrough** (`S`) — crisp PDF-style text markup.
- **Edge-style Selection Mini-Bar** — select any text while the toolbar is open to highlight, underline, strikethrough, add a comment, or copy in one click.
- **Freehand Highlighter Marker** (`M`) — wide translucent marker for highlighting images, charts, tables, or formulas (auto-adapts blend mode on light vs. dark pages).
- **Draw / Ink Pen** (`P`) — smooth quadratic Bezier freehand drawing locked to the exact page position (both normal window scrolling and inner scrollable containers) with color swatches, custom picker, thickness slider, and **right-click context menu shortcuts** for **Brush Color** and **Brush Thickness**.
- **Shapes** (`R`) — Arrow, Line, Rectangle, and Ellipse with optional translucent fill. Hold **Shift** for snapped angles, squares, or circles.
- **Add Text** (`T`) — drop draggable, resizable inline text boxes anywhere on the page with font size (`A−`/`A+`), bold, color, and card/transparent background toggle.
- **Sticky Notes & Comment Pins** (`N`) — drop numbered, color-coded pins anywhere; click to expand/collapse rich editable note cards, drag to reposition.
- **Eraser** (`E`) — click or drag over strokes/shapes, or click highlights/text boxes/notes to remove them (single drag = one undo step).
- **Undo / Redo** (`Ctrl+Z` / `Ctrl+Y` / `Ctrl+Shift+Z`) — full snapshot history stack.
- **Notes Sidebar** — searchable, filterable list of all highlights, comments, sticky notes, text boxes, and drawings in document order; click any entry to smoothly scroll & pulse-highlight it.
- **Persistent Local Database (`EdgeInkAnnotationsDB`)** — all annotations save to a dedicated, unlimited-storage local IndexedDB (never auto-pruned, with automatic `chrome.storage.local` migration & mirror backup), flushing immediately on page reload/close. Dynamic/SPA pages automatically retry re-anchoring highlights so every highlight, underline, strikethrough, color, comment, drawing, text box size, and sticky note height reloads in its exact place with exact properties.
- **Saved Pages Tree Library (`Open Full Tree ↗` in popup)** — browse all saved/annotated pages in a structured tree with **custom folders & subfolders** plus an automatic **Ungrouped by Domain** section. Give any saved page a **custom name**, pin favorites to the top, add **tags & color badges**, run instant full-text search across names/URLs/tags/highlights/notes, view **inline annotation previews** (exact colors, sticky notes, text boxes & SVG drawings) without opening the page, and export an **entire folder/branch as a combined PDF or JSON backup**.
- **Exact-Format Export / Import** — download a formatted **PDF Report** (preserving exact highlight colors, underlines, strikethroughs, font sizes, bold, sticky note card colors, and vector drawings/shapes), a standalone **HTML Report** (with inline `<svg>` drawings), **Markdown (`.md`)**, page **JSON**, or a full **Local DB Backup (`.json`)**.
- **Full-Page Scrolling Screenshot (with ALL edits)** (`Alt+Shift+S`):
  - Automatically hides the floating toolbar & scrollbars while keeping all your annotations visible.
  - Handles `position: fixed` headers (shown once at top) and `position: sticky` headers (parked in place so they don't repeat down the page).
  - Option to **expand all sticky note cards** inside the captured screenshot.
  - Opens a dedicated **Preview & Export tab** with zoom/pan, **Download PNG**, **Download JPG**, **Download multi-page PDF** (pure JS, offline), and **Copy Image to Clipboard**.
  - Extra-tall pages automatically split into seamless PNG parts so Brave never produces a blank canvas, while PDF merges everything into one file.
- **Visible Area Screenshot** (`Alt+Shift+V`) — instant snapshot of the current viewport.
- **Saved Screenshot Location & Controls** — uses `chrome.downloads` to show the **exact saved file path** right in the preview tab and extension popup, with **Show in Folder**, **Open File**, **Copy Path**, and a **Save As…** toggle to pick any custom folder.

## Install in Brave Browser

1. Unzip `edgeink-web-annotator-v1.3.zip` to a permanent folder on your computer.
2. Open Brave and navigate to `brave://extensions`.
3. Enable **Developer mode** (toggle in the top-right corner).
4. Click **Load unpacked**.
5. Select the unzipped `edgeink-web-annotator` folder (the folder containing `manifest.json`).
6. *(Optional)* Pin **EdgeInk** to the toolbar using the puzzle icon.
7. *(Optional)* If you want to annotate local `.html` / `file://` pages, open **Details** for EdgeInk in `brave://extensions` and turn on **Allow access to file URLs**.

## Quick Keyboard Shortcuts

| Action | Shortcut |
| --- | --- |
| Toggle floating annotation toolbar | `Alt + A` |
| Full scrolling page screenshot | `Alt + Shift + S` |
| Visible viewport screenshot | `Alt + Shift + V` |
| Select / Browse | `V` |
| Highlight text | `H` |
| Underline / Strikethrough | `U` / `S` |
| Freehand marker | `M` |
| Ink pen / Shapes | `P` / `R` |
| Text box / Sticky note | `T` / `N` |
| Eraser | `E` |
| Undo / Redo | `Ctrl + Z` / `Ctrl + Y` |
| Return to Select / Cancel | `Esc` |

*(You can customize the global `Alt+...` shortcuts anytime at `brave://extensions/shortcuts`.)*

## Troubleshooting

- **`brave://`, `chrome://`, or Web Store tabs:** Chromium blocks extensions from modifying internal browser pages and the Web Store. Open any regular `http://` or `https://` website.
- **Very tall / infinite-scroll pages:** Capture caps at 60 scroll sections (~45,000 CSS px) to keep Brave responsive. Press `Esc` or click **Cancel Capture** in the popup to stop early.
- **Local privacy:** Everything runs 100% locally inside Brave with zero analytics, zero CDNs, and zero external requests. Temporary screenshot tiles are stored locally in IndexedDB and automatically pruned after 2 hours (max 5 recent captures kept).
