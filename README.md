# EdgeInk — Web Page Annotator & Full-Page Capture

![Version](https://img.shields.io/badge/version-1.3.0-blue)
![Manifest](https://img.shields.io/badge/Manifest-V3-orange)
![Privacy](https://img.shields.io/badge/privacy-100%25%20local%20%26%20offline-green)
![Browser](https://img.shields.io/badge/browser-Brave%20%7C%20Chromium-purple)

A local, offline, privacy-first **Manifest V3** browser extension that brings **Microsoft Edge PDF Editor–style annotation tools** to any webpage—complete with **full-page scrolling screenshots** (beginning to end) with every highlight, drawing, text box, shape, and sticky note baked right in.

**Contents:** [Features](#features) • [Installation](#installation) • [Keyboard Shortcuts](#keyboard-shortcuts) • [Project Structure](#project-structure) • [Privacy & Storage](#privacy--storage) • [Troubleshooting](#troubleshooting)

---

## Features

### Text Markup & Selection
| Tool | Key | What It Does |
| --- | :---: | --- |
| **Text Highlight** | `H` | 5 Edge-style colors + custom picker across links, bold text, and multi-paragraph selections. Click any highlight to recolor, switch type, comment, or delete. |
| **Underline & Strikethrough** | `U` / `S` | Crisp PDF-style text markup. |
| **Selection Mini-Bar** | — | Select text while the toolbar is open to highlight, underline, strikethrough, comment, or copy in one click. |

### Drawing, Shapes & Notes
- **Freehand Highlighter Marker (`M`)** — Wide translucent marker for images, charts, tables, and formulas (auto-adapts blend mode on light vs. dark pages).
- **Draw / Ink Pen (`P`)** — Smooth quadratic Bezier freehand ink locked to exact page positions (supports both window scrolling and inner scrollable containers) with color swatches, custom picker, thickness slider, and **right-click context menu** shortcuts for brush color and thickness.
- **Shapes (`R`)** — Arrow, Line, Rectangle, and Ellipse with optional translucent fill. Hold **`Shift`** for snapped angles, squares, or circles.
- **Add Text (`T`)** — Draggable, resizable inline text boxes with font size (`A−`/`A+`), bold, color, and card/transparent background toggle.
- **Sticky Notes & Comment Pins (`N`)** — Numbered, color-coded pins anywhere on the page; click to expand/collapse rich editable note cards and drag to reposition.
- **Eraser (`E`)** — Click or drag over strokes/shapes, or click highlights, text boxes, and notes to remove them (single drag = one undo step).
- **Undo / Redo (`Ctrl+Z` / `Ctrl+Y` / `Ctrl+Shift+Z`)** — Full snapshot history stack.
- **Notes Sidebar** — Searchable, filterable list of every highlight, comment, sticky note, text box, and drawing in document order; click any entry to smoothly scroll and pulse-highlight it.

### Organization & Local Storage
- **Persistent Local Database (`EdgeInkAnnotationsDB`)** — Unlimited-storage local IndexedDB (never auto-pruned, with automatic `chrome.storage.local` migration and mirror backup). Flushes immediately on reload/close, and retries re-anchoring on dynamic/SPA pages so every annotation reloads in place with exact properties.
- **Saved Pages Tree Library** (`Open Full Tree ↗` in popup):
  - Organize saved pages in **custom folders & subfolders** plus an automatic **Ungrouped by Domain** view.
  - Add **custom names**, **pin favorites**, attach **tags & color badges**, and run instant full-text search across names, URLs, tags, highlights, and notes.
  - View **inline annotation previews** (exact colors, sticky notes, text boxes, and SVG drawings) without opening the page.
  - Export an **entire folder or branch** as a combined PDF or JSON backup.

### Full-Page Capture & Export
- **Full-Page Scrolling Screenshot (`Alt+Shift+S`)**:
  - Hides the floating toolbar and scrollbars while keeping all annotations visible.
  - Handles `position: fixed` headers (shown once at top) and `position: sticky` headers (parked in place without repeating).
  - Option to **expand all sticky note cards** in the captured image.
  - Opens a dedicated **Preview & Export tab** with zoom/pan, **Download PNG**, **Download JPG**, **Download multi-page PDF** (pure JS, offline), and **Copy Image to Clipboard**.
  - Extra-tall pages auto-split into seamless PNG parts so Chromium never renders a blank canvas, while PDF merges everything into one file.
- **Visible Area Screenshot (`Alt+Shift+V`)** — Instant snapshot of the current viewport.
- **Download Controls** — Uses `chrome.downloads` to display the exact saved file path in the preview tab and popup, with **Show in Folder**, **Open File**, **Copy Path**, and a **Save As…** toggle.
- **Exact-Format Export / Import** — Export formatted **PDF Reports** (preserving highlight colors, underlines, strikethroughs, font sizes, bold text, sticky note card colors, and vector drawings/shapes), standalone **HTML Reports** (with inline `<svg>` drawings), **Markdown (`.md`)**, page **JSON**, or a full **Local DB Backup (`.json`)**.

---

## Installation

1. **Get the code** — Either unzip `edgeink-web-annotator-v1.3.zip` to a permanent folder, or clone the repo:
   ```bash
   git clone https://github.com/Shara-d/edgeink-web-annotator.git
   ```
2. Open Brave and navigate to `brave://extensions` *(works on other Chromium browsers too)*.
3. Enable **Developer mode** (toggle in the top-right corner).
4. Click **Load unpacked**.
5. Select the `edgeink-web-annotator` folder (the one containing `manifest.json`).
6. *(Optional)* Pin **EdgeInk** to your toolbar via the puzzle icon.
7. *(Optional)* To annotate local `.html` / `file://` pages, open **Details** for EdgeInk and enable **Allow access to file URLs**.

---

## Keyboard Shortcuts

### Global Shortcuts
*(Customizable anytime at `brave://extensions/shortcuts`)*

| Action | Shortcut |
| --- | --- |
| Toggle floating annotation toolbar | `Alt + A` |
| Full scrolling page screenshot | `Alt + Shift + S` |
| Visible viewport screenshot | `Alt + Shift + V` |

### Toolbar Shortcuts

| Action | Shortcut |
| --- | --- |
| Select / Browse | `V` |
| Text Highlight | `H` |
| Underline / Strikethrough | `U` / `S` |
| Freehand Marker | `M` |
| Ink Pen / Shapes | `P` / `R` |
| Text Box / Sticky Note | `T` / `N` |
| Eraser | `E` |
| Undo / Redo | `Ctrl + Z` / `Ctrl + Y` |
| Return to Select / Cancel | `Esc` |

---

## Project Structure

```text
edgeink-web-annotator/
├── manifest.json            # Extension manifest (MV3)
├── README.md                # Documentation
├── background/
│   ├── service-worker.js    # Background coordinator, menus & downloads
│   ├── annotations-db.js    # Persistent IndexedDB for saved pages/annotations
│   └── db.js                # Temporary IndexedDB for screenshot capture tiles
├── content/
│   ├── annotator.js         # Core toolbar & annotation engine
│   ├── annotations-pdf.js   # Formatted PDF report generator
│   ├── capture-bridge.js    # Scrolling capture coordination
│   ├── highlights.css       # Annotation overlay styles
│   └── storage.js           # Client storage helpers & sync
├── library/
│   ├── library.html         # Saved Pages Tree Library UI
│   ├── library.css
│   └── library.js
├── popup/
│   ├── popup.html           # Extension popup UI
│   ├── popup.css
│   └── popup.js
├── viewer/
│   ├── screenshot.html      # Capture preview & export tab
│   ├── screenshot.css
│   ├── screenshot.js
│   └── pdf-export.js        # Offline multi-page PDF exporter
└── icons/                   # Extension icons (16, 32, 48, 128 px)
```

---

## Privacy & Storage

- **100% local & offline** — Zero analytics, zero CDNs, and zero external requests.
- **Persistent annotations** — Saved locally in `EdgeInkAnnotationsDB` (IndexedDB) with `chrome.storage.local` mirror backup.
- **Temporary screenshot tiles** — Automatically pruned after **2 hours** (maximum 5 recent captures kept).

---

## Troubleshooting

- **`brave://`, `chrome://`, or Web Store tabs:** Chromium blocks extensions from modifying internal browser pages and the Web Store. Open any regular `http://` or `https://` page instead.
- **Very tall / infinite-scroll pages:** Full-page capture caps at **60 scroll sections (~45,000 CSS px)** to keep the browser responsive. Press **`Esc`** or click **Cancel Capture** in the popup to stop early.
