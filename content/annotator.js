/* EdgeInk Main Content Script — Edge PDF Editor features for any webpage */
(function () {
  'use strict';

  if (window.__EDGEINK_ANNOTATOR_LOADED__) return;
  window.__EDGEINK_ANNOTATOR_LOADED__ = true;

  const S = window.EdgeInkStorage;
  const CB = window.EdgeInkCaptureBridge;
  const SVG_NS = 'http://www.w3.org/2000/svg';

  const HIGHLIGHT_COLORS = ['#ffeb3b', '#69f0ae', '#40c4ff', '#ff80ab', '#ffb74d'];
  const PEN_COLORS = ['#ef4444', '#2563eb', '#0f172a', '#16a34a', '#9333ea', '#f59e0b', '#ffffff'];
  const NOTE_COLORS = ['#fef08a', '#bbf7d0', '#bae6fd', '#fbcfe8', '#ddd6fe'];

  // ---------------- State ----------------
  const state = {
    prefs: { ...S.DEFAULT_PREFS },
    items: [],
    undoStack: [],
    redoStack: [],
    toolbarVisible: false,
    sidebarVisible: false,
    overlayVisible: true,
    activeTool: 'select', // select | highlight | underline | strikethrough | marker | pen | shape | text | note | eraser
    openPopover: null, // tool name or 'shot' | 'more'
    activeHighlightId: null,
    clearArmed: false,
    filter: 'all',
    search: '',
    isDarkPage: false,
    // Interactive drawing state
    drawing: null,
    erasing: false,
    eraseChanged: false,
    draggingItem: null,
    toolbarDrag: null,
    savedNoteCollapse: null,
    savedToolbarVis: null,
    savedSidebarVis: null,
    pendingTextFocusId: null,
    pendingNoteFocusId: null,
    saveTimer: null,
    resizeObserver: null,
    mutationTimer: null,
    scrollInfo: null, // { el, isDocument }
    scrollRaf: null,
    toolbarPos: null // { left, top } once dragged
  };

  let canvasHost = null;
  let canvasShadow = null;
  let svgEl = null;
  let svgPreviewEl = null;
  let objectsLayer = null;

  let uiHost = null;
  let uiShadow = null;
  let toolbarEl = null;
  let popoverEl = null;
  let miniBarEl = null;
  let commentPopEl = null;
  let sidebarEl = null;
  let toastEl = null;
  let modalEl = null;
  let toastTimer = null;

  // ---------------- Utilities ----------------
  function uid(prefix = 'ei') {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  }

  function cloneItems(arr) {
    return JSON.parse(JSON.stringify(arr || []));
  }

  function pushUndo() {
    state.undoStack.push(cloneItems(state.items));
    if (state.undoStack.length > 60) state.undoStack.shift();
    state.redoStack = [];
    updateToolbarActiveStates();
  }

  function round1(v) {
    return Math.round(v * 10) / 10;
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatTime(ts) {
    try {
      const d = new Date(ts || Date.now());
      return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch (_) {
      return '';
    }
  }

  function flushSaveNow() {
    if (state.saveTimer) {
      clearTimeout(state.saveTimer);
      state.saveTimer = null;
    }
    S.savePageData(location.href, state.items).catch(() => {});
    chrome.runtime.sendMessage({
      type: 'EDGEINK_BADGE_UPDATE',
      count: state.items.length
    }).catch(() => {});
  }

  function scheduleSave() {
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(() => {
      state.saveTimer = null;
      flushSaveNow();
    }, 180);
  }

  function savePrefsNow() {
    S.savePrefs(state.prefs).catch(() => {});
  }

  function showToast(text, duration = 2400) {
    if (!toastEl) return;
    toastEl.textContent = text;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.classList.remove('show');
    }, duration);
  }

  function isEditableTarget(ev) {
    const path = typeof ev.composedPath === 'function' ? ev.composedPath() : [ev.target];
    for (const node of path) {
      if (!node || !node.tagName) continue;
      const tag = node.tagName.toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
      if (node.isContentEditable) return true;
    }
    return false;
  }

  // Smooth SVG quadratic Bezier path from point array [[x, y], ...]
  function pointsToPath(pts) {
    if (!pts || pts.length === 0) return '';
    if (pts.length === 1) {
      const [x, y] = pts[0];
      return `M ${x} ${y} L ${x + 0.1} ${y}`;
    }
    if (pts.length === 2) {
      return `M ${pts[0][0]} ${pts[0][1]} L ${pts[1][0]} ${pts[1][1]}`;
    }
    let d = `M ${pts[0][0]} ${pts[0][1]}`;
    for (let i = 1; i < pts.length - 1; i++) {
      const cx = pts[i][0];
      const cy = pts[i][1];
      const mx = round1((cx + pts[i + 1][0]) / 2);
      const my = round1((cy + pts[i + 1][1]) / 2);
      d += ` Q ${cx} ${cy} ${mx} ${my}`;
    }
    const last = pts[pts.length - 1];
    d += ` L ${last[0]} ${last[1]}`;
    return d;
  }

  function getPageCoords(e) {
    const wrap = canvasShadow && canvasShadow.getElementById('ei-wrap');
    const target = wrap || svgEl;
    if (!target) return { x: e.pageX, y: e.pageY };
    const rect = target.getBoundingClientRect();
    return {
      x: round1(e.clientX - rect.left),
      y: round1(e.clientY - rect.top)
    };
  }

  function distToSegment(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    if (lenSq === 0) return Math.hypot(px - x1, py - y1);
    let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }

  function getItemVerticalY(item) {
    if (item.type === 'pen' || item.type === 'marker') {
      return item.points && item.points.length ? item.points[0][1] : 0;
    }
    if (item.type === 'shape') return Math.min(item.y1, item.y2);
    if (item.type === 'text' || item.type === 'note') return item.y || 0;
    const firstMark = document.querySelector(`mark.edgeink-markup[data-edgeink-id="${item.id}"]`);
    if (firstMark) {
      const r = firstMark.getBoundingClientRect();
      return r.top + window.scrollY;
    }
    return 0;
  }

  // ---------------- Inline SVG Icons (crisp 18x18 Fluent style) ----------------
  const ICONS = {
    select: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M5 3l14 9-6.5 1.5L9 20z"/></svg>',
    highlight: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 11l-6 6v3h9l3-3"/><path d="M22 12l-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/></svg>',
    underline: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 4v6a6 6 0 0 0 12 0V4"/><path d="M4 20h16"/></svg>',
    strikethrough: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M16 4H9a3 3 0 0 0-2.83 4"/><path d="M14 12a4 4 0 0 1 0 8H6"/><path d="M4 12h16"/></svg>',
    marker: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3l7 7-9.5 9.5-7-7z"/><path d="M4.5 12.5L2 22l9.5-2.5"/><path d="M12 22h9"/></svg>',
    pen: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.85 2.85 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>',
    shape: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="9" height="9" rx="1.5"/><circle cx="16.5" cy="16.5" r="4.5"/></svg>',
    text: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"><path d="M4 7V4h16v3"/><path d="M12 4v16"/><path d="M9 20h6"/></svg>',
    note: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15.5 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V8.5L15.5 3z"/><path d="M15 3v6h6"/><path d="M8 13h8"/><path d="M8 17h5"/></svg>',
    eraser: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 20H7L3 16a1.5 1.5 0 0 1 0-2.1l9.9-9.9a1.5 1.5 0 0 1 2.1 0l6 6a1.5 1.5 0 0 1 0 2.1L14 19"/></svg>',
    undo: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7v6h6"/><path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"/></svg>',
    redo: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 7v6h-6"/><path d="M3 17a9 9 0 0 1 9-9 9 9 0 0 1 6 2.3l3 2.7"/></svg>',
    sidebar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M15 3v18"/></svg>',
    eye: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/></svg>',
    eyeOff: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-6.5 0-10-8-10-8a18.5 18.5 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c6.5 0 10 8 10 8a18.5 18.5 0 0 1-2.16 3.19"/><path d="M1 1l22 22"/></svg>',
    camera: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>',
    more: '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M18 6L6 18"/><path d="M6 6l12 12"/></svg>',
    grip: '<svg viewBox="0 0 12 20" fill="currentColor"><circle cx="3" cy="4" r="1.4"/><circle cx="9" cy="4" r="1.4"/><circle cx="3" cy="10" r="1.4"/><circle cx="9" cy="10" r="1.4"/><circle cx="3" cy="16" r="1.4"/><circle cx="9" cy="16" r="1.4"/></svg>',
    trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/></svg>',
    comment: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>',
    copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
    arrow: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 19L19 5"/><path d="M9 5h10v10"/></svg>',
    line: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M5 19L19 5"/></svg>',
    rect: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><rect x="4" y="5" width="16" height="14" rx="2"/></svg>',
    ellipse: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><ellipse cx="12" cy="12" rx="9" ry="6.5"/></svg>',
    download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="M7 10l5 5 5-5"/><path d="M12 15V3"/></svg>',
    upload: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="M17 8l-5-5-5 5"/><path d="M12 3v12"/></svg>'
  };

  // ---------------- Build Shadow DOM Layers ----------------
  function initCanvasLayer() {
    canvasHost = document.createElement('div');
    canvasHost.id = 'edgeink-canvas-host';
    canvasHost.style.cssText =
      'position:absolute;top:0;left:0;width:100%;height:0;pointer-events:none;z-index:2147483640;margin:0;padding:0;border:0;';

    canvasShadow = canvasHost.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = `
      :host { all: initial; display: block; pointer-events: none; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
      #ei-wrap { position: relative; top: 0; left: 0; transform-origin: 0 0; pointer-events: none; }
      #ei-svg { position: absolute; top: 0; left: 0; overflow: visible; pointer-events: none; touch-action: none; }
      #ei-svg.active-draw { pointer-events: auto; cursor: crosshair; }
      #ei-svg.active-marker { pointer-events: auto; cursor: crosshair; }
      #ei-svg.active-eraser { pointer-events: auto; cursor: cell; }
      #ei-svg.active-place { pointer-events: auto; cursor: text; }
      #ei-svg.active-note { pointer-events: auto; cursor: copy; }
      #ei-objects { position: absolute; top: 0; left: 0; width: 100%; height: 100%; pointer-events: none; }
      .ei-hidden { display: none !important; }

      /* Inline Text Box */
      .ei-textbox {
        position: absolute;
        pointer-events: auto;
        min-width: 90px;
        min-height: 28px;
        border-radius: 6px;
        border: 1.5px solid transparent;
        box-sizing: border-box;
        transition: border-color 120ms ease, box-shadow 120ms ease;
      }
      .ei-textbox.ei-card {
        background: rgba(255, 255, 255, 0.92);
        box-shadow: 0 2px 10px rgba(15, 23, 42, 0.14);
        border-color: rgba(15, 23, 42, 0.14);
      }
      .ei-textbox.ei-selected, .ei-textbox:focus-within, .ei-textbox:hover {
        border-color: rgba(37, 99, 235, 0.65);
        box-shadow: 0 4px 16px rgba(37, 99, 235, 0.18);
      }
      .ei-textbox-bar {
        position: absolute;
        top: -28px;
        left: 0;
        display: none;
        align-items: center;
        gap: 3px;
        padding: 2px 5px;
        border-radius: 6px;
        background: #0f172a;
        color: #f8fafc;
        font-size: 11px;
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.25);
        white-space: nowrap;
        z-index: 5;
      }
      .ei-textbox:focus-within .ei-textbox-bar,
      .ei-textbox:hover .ei-textbox-bar { display: flex; }
      .ei-textbox-drag {
        cursor: grab;
        padding: 2px 5px;
        border-radius: 4px;
        color: #cbd5e1;
        user-select: none;
      }
      .ei-textbox-drag:active { cursor: grabbing; }
      .ei-mini-ctrl {
        border: 0;
        background: transparent;
        color: #f8fafc;
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        padding: 2px 5px;
        border-radius: 4px;
      }
      .ei-mini-ctrl:hover { background: rgba(255, 255, 255, 0.16); }
      .ei-mini-ctrl.danger:hover { background: #dc2626; }
      .ei-textbox-input {
        width: 100%;
        min-height: 24px;
        padding: 4px 8px;
        box-sizing: border-box;
        outline: none;
        background: transparent;
        border: 0;
        resize: both;
        overflow: hidden;
        line-height: 1.38;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        white-space: pre-wrap;
        word-break: break-word;
      }
      .ei-textbox-input:empty::before {
        content: attr(data-placeholder);
        opacity: 0.45;
      }

      /* Sticky Note Pin + Card */
      .ei-note-wrap {
        position: absolute;
        pointer-events: auto;
        z-index: 4;
      }
      .ei-note-pin {
        width: 30px;
        height: 30px;
        border-radius: 50% 50% 50% 4px;
        transform: rotate(-45deg);
        box-shadow: 0 3px 10px rgba(15, 23, 42, 0.28), inset 0 1px 0 rgba(255, 255, 255, 0.65);
        border: 1.5px solid rgba(15, 23, 42, 0.2);
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: center;
        transition: transform 120ms ease;
      }
      .ei-note-pin:hover { transform: rotate(-45deg) scale(1.1); }
      .ei-note-pin span {
        transform: rotate(45deg);
        font-size: 12px;
        font-weight: 700;
        color: #0f172a;
        line-height: 1;
        user-select: none;
      }
      .ei-note-card {
        position: absolute;
        top: 0;
        left: 36px;
        width: 240px;
        border-radius: 10px;
        box-shadow: 0 10px 28px rgba(15, 23, 42, 0.22), 0 1px 3px rgba(15, 23, 42, 0.14);
        border: 1px solid rgba(15, 23, 42, 0.16);
        overflow: hidden;
        color: #0f172a;
      }
      .ei-note-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 5px 8px;
        background: rgba(15, 23, 42, 0.08);
        cursor: grab;
        font-size: 11px;
        font-weight: 600;
        user-select: none;
        gap: 6px;
      }
      .ei-note-head:active { cursor: grabbing; }
      .ei-note-actions { display: flex; align-items: center; gap: 3px; }
      .ei-note-btn {
        border: 0;
        background: transparent;
        color: #1e293b;
        cursor: pointer;
        width: 20px;
        height: 20px;
        border-radius: 4px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 13px;
        line-height: 1;
        padding: 0;
      }
      .ei-note-btn:hover { background: rgba(15, 23, 42, 0.14); }
      .ei-note-btn.danger:hover { background: #ef4444; color: #fff; }
      .ei-note-body {
        width: 100%;
        min-height: 82px;
        max-height: 260px;
        padding: 8px 10px;
        box-sizing: border-box;
        border: 0;
        outline: none;
        resize: vertical;
        background: transparent;
        color: #0f172a;
        font-size: 12.5px;
        line-height: 1.45;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      }
      .ei-note-colors { display: flex; gap: 4px; padding: 0 8px 7px; }
      .ei-ndot {
        width: 14px;
        height: 14px;
        border-radius: 50%;
        border: 1.5px solid rgba(15, 23, 42, 0.25);
        cursor: pointer;
        padding: 0;
      }
      .ei-ndot.active { border-color: #0f172a; transform: scale(1.18); }

      /* Pulse highlight on sidebar jump */
      .ei-pulse {
        animation: eiPulse 0.8s ease-out 2;
      }
      @keyframes eiPulse {
        0% { transform: scale(1); filter: drop-shadow(0 0 0 rgba(37, 99, 235, 0.9)); }
        50% { transform: scale(1.06); filter: drop-shadow(0 0 14px rgba(37, 99, 235, 0.75)); }
        100% { transform: scale(1); filter: drop-shadow(0 0 0 rgba(37, 99, 235, 0)); }
      }

      /* Capturing hides tiny editor chrome bars inside text boxes/notes */
      .ei-capturing .ei-textbox-bar,
      .ei-capturing .ei-note-colors { display: none !important; }
      .ei-capturing .ei-textbox { border-color: transparent !important; box-shadow: none !important; }
      .ei-capturing .ei-textbox.ei-card { border-color: rgba(15, 23, 42, 0.14) !important; box-shadow: 0 2px 10px rgba(15, 23, 42, 0.14) !important; }
      .ei-capturing .ei-note-body { resize: none !important; }
    `;
    canvasShadow.appendChild(style);

    const wrap = document.createElement('div');
    wrap.id = 'ei-wrap';

    svgEl = document.createElementNS(SVG_NS, 'svg');
    svgEl.id = 'ei-svg';
    const defs = document.createElementNS(SVG_NS, 'defs');
    svgEl.appendChild(defs);

    const strokesGroup = document.createElementNS(SVG_NS, 'g');
    strokesGroup.id = 'ei-strokes';
    svgEl.appendChild(strokesGroup);

    svgPreviewEl = document.createElementNS(SVG_NS, 'g');
    svgPreviewEl.id = 'ei-preview';
    svgEl.appendChild(svgPreviewEl);

    objectsLayer = document.createElement('div');
    objectsLayer.id = 'ei-objects';

    wrap.appendChild(svgEl);
    wrap.appendChild(objectsLayer);
    canvasShadow.appendChild(wrap);

    document.documentElement.appendChild(canvasHost);
    bindCanvasEvents();
    syncOverlaySize();
  }

  function syncOverlayPosition() {
    if (!canvasHost || !canvasShadow) return;
    const sc = state.scrollInfo;
    const wrap = canvasShadow.getElementById('ei-wrap');
    if (!wrap) return;

    if (!sc || sc.isDocument || !sc.el || !sc.el.isConnected) {
      canvasHost.style.position = 'absolute';
      canvasHost.style.top = '0px';
      canvasHost.style.left = '0px';
      canvasHost.style.overflow = 'visible';
      wrap.style.position = 'relative';
      wrap.style.transform = 'none';
      wrap.style.willChange = 'auto';
      return;
    }

    const rect = sc.el.getBoundingClientRect();
    canvasHost.style.position = 'fixed';
    canvasHost.style.top = `${Math.round(rect.top)}px`;
    canvasHost.style.left = `${Math.round(rect.left)}px`;
    canvasHost.style.width = `${Math.round(rect.width)}px`;
    canvasHost.style.height = `${Math.round(rect.height)}px`;
    canvasHost.style.overflow = 'hidden';

    wrap.style.position = 'absolute';
    wrap.style.top = '0px';
    wrap.style.left = '0px';
    const sx = Math.round(sc.el.scrollLeft || 0);
    const sy = Math.round(sc.el.scrollTop || 0);
    wrap.style.transform = `translate3d(${-sx}px, ${-sy}px, 0)`;
    wrap.style.willChange = 'transform';
  }

  function syncOverlaySize() {
    if (!canvasHost || !svgEl) return;
    const sc = typeof CB.findPrimaryScrollContainer === 'function'
      ? CB.findPrimaryScrollContainer()
      : { el: document.scrollingElement || document.documentElement, isDocument: true };
    state.scrollInfo = sc;

    const m = CB.getDocMetrics(sc);
    const w = Math.max(1, Math.round(m.scrollWidth));
    const h = Math.max(1, Math.round(m.scrollHeight));

    const wrap = canvasShadow.getElementById('ei-wrap');
    if (wrap) {
      wrap.style.width = `${w}px`;
      wrap.style.height = `${h}px`;
    }

    if (sc.isDocument) {
      canvasHost.style.width = `${w}px`;
      canvasHost.style.height = `${h}px`;
    }

    svgEl.setAttribute('viewBox', `0 0 ${w} ${h}`);
    svgEl.setAttribute('preserveAspectRatio', 'xMinYMin meet');
    svgEl.setAttribute('width', String(w));
    svgEl.setAttribute('height', String(h));
    svgEl.style.width = `${w}px`;
    svgEl.style.height = `${h}px`;

    syncOverlayPosition();
  }

  function initUILayer() {
    uiHost = document.createElement('div');
    uiHost.id = 'edgeink-ui-host';
    uiHost.style.cssText =
      'position:fixed;top:0;left:0;width:0;height:0;z-index:2147483647;margin:0;padding:0;border:0;pointer-events:none;';

    uiShadow = uiHost.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = `
      :host {
        all: initial;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      }
      * { box-sizing: border-box; }

      /* Theme tokens */
      .ei-root {
        --bg: rgba(255, 255, 255, 0.94);
        --bg-solid: #ffffff;
        --bg-hover: rgba(15, 23, 42, 0.07);
        --border: rgba(15, 23, 42, 0.14);
        --text: #0f172a;
        --muted: #64748b;
        --accent: #2563eb;
        --accent-bg: rgba(37, 99, 235, 0.13);
        --shadow: 0 12px 32px rgba(15, 23, 42, 0.18), 0 2px 6px rgba(15, 23, 42, 0.08);
        --danger: #dc2626;
      }
      .ei-root.dark {
        --bg: rgba(22, 27, 38, 0.94);
        --bg-solid: #161b26;
        --bg-hover: rgba(255, 255, 255, 0.10);
        --border: rgba(255, 255, 255, 0.16);
        --text: #f1f5f9;
        --muted: #94a3b8;
        --accent: #60a5fa;
        --accent-bg: rgba(96, 165, 250, 0.22);
        --shadow: 0 14px 36px rgba(0, 0, 0, 0.45), 0 2px 8px rgba(0, 0, 0, 0.3);
        --danger: #f87171;
      }

      /* Floating Toolbar */
      #ei-toolbar {
        position: fixed;
        top: 14px;
        left: 50%;
        transform: translateX(-50%);
        display: none;
        align-items: center;
        gap: 2px;
        padding: 5px 8px;
        background: var(--bg);
        backdrop-filter: blur(18px) saturate(160%);
        -webkit-backdrop-filter: blur(18px) saturate(160%);
        border: 1px solid var(--border);
        border-radius: 14px;
        box-shadow: var(--shadow);
        color: var(--text);
        pointer-events: auto;
        user-select: none;
        max-width: calc(100vw - 24px);
        flex-wrap: nowrap;
        overflow-x: auto;
        scrollbar-width: none;
      }
      #ei-toolbar.visible { display: flex; }
      #ei-toolbar.positioned { transform: none; }
      #ei-toolbar::-webkit-scrollbar { display: none; }

      .ei-grip {
        width: 14px;
        height: 28px;
        display: flex;
        align-items: center;
        justify-content: center;
        color: var(--muted);
        cursor: grab;
        margin-right: 2px;
        flex-shrink: 0;
      }
      .ei-grip:active { cursor: grabbing; }
      .ei-grip svg { width: 10px; height: 18px; }

      .ei-sep {
        width: 1px;
        height: 22px;
        background: var(--border);
        margin: 0 4px;
        flex-shrink: 0;
      }

      .ei-btn {
        position: relative;
        height: 34px;
        min-width: 34px;
        padding: 0 7px;
        border: 0;
        border-radius: 9px;
        background: transparent;
        color: var(--text);
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 4px;
        font-size: 12px;
        font-weight: 500;
        flex-shrink: 0;
        transition: background 110ms ease, color 110ms ease;
      }
      .ei-btn svg { width: 17px; height: 17px; }
      .ei-btn:hover { background: var(--bg-hover); }
      .ei-btn.active {
        background: var(--accent-bg);
        color: var(--accent);
      }
      .ei-btn:disabled {
        opacity: 0.35;
        cursor: default;
      }
      .ei-btn:disabled:hover { background: transparent; }
      .ei-btn.shot-btn {
        background: var(--accent);
        color: #ffffff;
        padding: 0 10px;
        font-weight: 600;
      }
      .ei-btn.shot-btn:hover { filter: brightness(1.08); background: var(--accent); }
      .ei-color-bar {
        position: absolute;
        bottom: 4px;
        left: 8px;
        right: 8px;
        height: 3px;
        border-radius: 2px;
        border: 0.5px solid rgba(0, 0, 0, 0.16);
      }
      .ei-badge {
        font-size: 10px;
        font-weight: 700;
        background: var(--accent);
        color: #fff;
        min-width: 16px;
        height: 16px;
        padding: 0 4px;
        border-radius: 999px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
      }

      /* Tool Options Popover */
      #ei-popover {
        position: fixed;
        display: none;
        flex-direction: column;
        gap: 10px;
        min-width: 210px;
        max-width: 270px;
        padding: 12px;
        background: var(--bg-solid);
        border: 1px solid var(--border);
        border-radius: 12px;
        box-shadow: var(--shadow);
        color: var(--text);
        pointer-events: auto;
        font-size: 12px;
      }
      #ei-popover.visible { display: flex; }
      .ei-pop-label {
        font-size: 10.5px;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.05em;
        color: var(--muted);
        margin-bottom: 4px;
      }
      .ei-swatches {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 6px;
      }
      .ei-swatch {
        width: 24px;
        height: 24px;
        border-radius: 50%;
        border: 2px solid rgba(15, 23, 42, 0.18);
        cursor: pointer;
        padding: 0;
        transition: transform 100ms ease;
      }
      .ei-swatch:hover { transform: scale(1.12); }
      .ei-swatch.active {
        border-color: var(--accent);
        box-shadow: 0 0 0 2px var(--accent-bg);
      }
      .ei-color-input {
        width: 24px;
        height: 24px;
        padding: 0;
        border: 1.5px solid var(--border);
        border-radius: 50%;
        cursor: pointer;
        background: transparent;
      }
      .ei-slider-row {
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .ei-slider-row input[type="range"] { flex: 1; accent-color: var(--accent); }
      .ei-slider-val { min-width: 30px; text-align: right; font-weight: 600; color: var(--muted); font-size: 11px; }

      .ei-chip-row { display: flex; flex-wrap: wrap; gap: 5px; }
      .ei-chip {
        flex: 1;
        min-width: 50px;
        height: 30px;
        padding: 0 8px;
        border: 1px solid var(--border);
        border-radius: 8px;
        background: transparent;
        color: var(--text);
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 4px;
        font-size: 11.5px;
        font-weight: 500;
      }
      .ei-chip svg { width: 15px; height: 15px; }
      .ei-chip:hover { background: var(--bg-hover); }
      .ei-chip.active {
        border-color: var(--accent);
        background: var(--accent-bg);
        color: var(--accent);
      }

      .ei-menu-item {
        width: 100%;
        border: 0;
        background: transparent;
        color: var(--text);
        padding: 8px 10px;
        border-radius: 8px;
        display: flex;
        align-items: center;
        gap: 9px;
        font-size: 12.5px;
        font-weight: 500;
        cursor: pointer;
        text-align: left;
      }
      .ei-menu-item svg { width: 16px; height: 16px; color: var(--muted); flex-shrink: 0; }
      .ei-menu-item:hover { background: var(--bg-hover); }
      .ei-menu-item.danger { color: var(--danger); }
      .ei-menu-item.danger svg { color: var(--danger); }
      .ei-menu-sub { font-size: 10.5px; color: var(--muted); margin-top: 1px; }

      /* Mini Selection Toolbar (Edge-style) */
      #ei-minibar {
        position: fixed;
        display: none;
        align-items: center;
        gap: 4px;
        padding: 5px 7px;
        background: var(--bg-solid);
        border: 1px solid var(--border);
        border-radius: 12px;
        box-shadow: var(--shadow);
        color: var(--text);
        pointer-events: auto;
      }
      #ei-minibar.visible { display: flex; }
      .ei-mdot {
        width: 20px;
        height: 20px;
        border-radius: 50%;
        border: 1.5px solid rgba(15, 23, 42, 0.22);
        cursor: pointer;
        padding: 0;
        transition: transform 100ms ease;
      }
      .ei-mdot:hover { transform: scale(1.18); }
      .ei-mbtn {
        width: 28px;
        height: 28px;
        border: 0;
        border-radius: 7px;
        background: transparent;
        color: var(--text);
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
      }
      .ei-mbtn svg { width: 15px; height: 15px; }
      .ei-mbtn:hover { background: var(--bg-hover); }
      .ei-mbtn.active { background: var(--accent-bg); color: var(--accent); }

      /* Highlight Comment Popover */
      #ei-comment-pop {
        position: fixed;
        display: none;
        flex-direction: column;
        gap: 8px;
        width: 268px;
        padding: 11px;
        background: var(--bg-solid);
        border: 1px solid var(--border);
        border-radius: 12px;
        box-shadow: var(--shadow);
        color: var(--text);
        pointer-events: auto;
        font-size: 12px;
      }
      #ei-comment-pop.visible { display: flex; }
      .ei-cpop-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
      }
      .ei-cpop-textarea {
        width: 100%;
        min-height: 70px;
        border: 1px solid var(--border);
        border-radius: 8px;
        padding: 7px 9px;
        font-size: 12.5px;
        line-height: 1.4;
        resize: vertical;
        outline: none;
        background: transparent;
        color: var(--text);
        font-family: inherit;
      }
      .ei-cpop-textarea:focus { border-color: var(--accent); }
      .ei-cpop-foot {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
      }
      .ei-action-btn {
        border: 0;
        padding: 6px 11px;
        border-radius: 7px;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        background: var(--accent);
        color: #fff;
      }
      .ei-action-btn.ghost {
        background: transparent;
        color: var(--danger);
        padding: 6px 8px;
      }
      .ei-action-btn.ghost:hover { background: rgba(220, 38, 38, 0.1); }

      /* Sidebar Notes Drawer */
      #ei-sidebar {
        position: fixed;
        top: 66px;
        right: 14px;
        bottom: 14px;
        width: 310px;
        max-width: calc(100vw - 28px);
        display: none;
        flex-direction: column;
        background: var(--bg);
        backdrop-filter: blur(18px) saturate(160%);
        -webkit-backdrop-filter: blur(18px) saturate(160%);
        border: 1px solid var(--border);
        border-radius: 14px;
        box-shadow: var(--shadow);
        color: var(--text);
        pointer-events: auto;
        overflow: hidden;
      }
      #ei-sidebar.visible { display: flex; }
      .ei-sb-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 12px 14px 10px;
        border-bottom: 1px solid var(--border);
      }
      .ei-sb-title { font-size: 13.5px; font-weight: 700; display: flex; align-items: center; gap: 6px; }
      .ei-sb-search-wrap { padding: 9px 12px 6px; }
      .ei-sb-search {
        width: 100%;
        padding: 7px 10px;
        border-radius: 8px;
        border: 1px solid var(--border);
        background: var(--bg-solid);
        color: var(--text);
        font-size: 12px;
        outline: none;
      }
      .ei-sb-search:focus { border-color: var(--accent); }
      .ei-sb-filters {
        display: flex;
        gap: 4px;
        padding: 0 12px 8px;
        overflow-x: auto;
        scrollbar-width: none;
      }
      .ei-sb-filters::-webkit-scrollbar { display: none; }
      .ei-fchip {
        border: 1px solid var(--border);
        background: transparent;
        color: var(--muted);
        border-radius: 999px;
        padding: 3px 9px;
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        white-space: nowrap;
      }
      .ei-fchip.active {
        background: var(--accent);
        border-color: var(--accent);
        color: #fff;
      }
      .ei-sb-list {
        flex: 1;
        overflow-y: auto;
        padding: 6px 10px 10px;
        display: flex;
        flex-direction: column;
        gap: 7px;
      }
      .ei-sb-empty {
        text-align: center;
        color: var(--muted);
        font-size: 12px;
        padding: 28px 16px;
        line-height: 1.5;
      }
      .ei-sb-item {
        background: var(--bg-solid);
        border: 1px solid var(--border);
        border-left: 4px solid var(--accent);
        border-radius: 9px;
        padding: 8px 10px;
        cursor: pointer;
        transition: border-color 120ms ease, transform 100ms ease;
      }
      .ei-sb-item:hover { transform: translateX(-2px); border-color: var(--accent); }
      .ei-sb-item-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        font-size: 10.5px;
        color: var(--muted);
        margin-bottom: 4px;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.03em;
      }
      .ei-sb-item-text {
        font-size: 12px;
        line-height: 1.4;
        color: var(--text);
        word-break: break-word;
        display: -webkit-box;
        -webkit-line-clamp: 3;
        -webkit-box-orient: vertical;
        overflow: hidden;
      }
      .ei-sb-item-comment {
        margin-top: 5px;
        font-size: 11.5px;
        color: var(--muted);
        font-style: italic;
        padding-top: 4px;
        border-top: 1px dashed var(--border);
      }
      .ei-sb-del {
        border: 0;
        background: transparent;
        color: var(--muted);
        cursor: pointer;
        padding: 2px;
        border-radius: 4px;
        display: inline-flex;
      }
      .ei-sb-del:hover { color: var(--danger); background: rgba(220, 38, 38, 0.1); }
      .ei-sb-del svg { width: 13px; height: 13px; }
      .ei-sb-foot {
        padding: 9px 12px;
        border-top: 1px solid var(--border);
        display: flex;
        gap: 6px;
      }
      .ei-sb-foot .ei-chip { font-size: 11px; height: 30px; min-width: 0; }

      /* Toast */
      #ei-toast {
        position: fixed;
        bottom: 22px;
        left: 50%;
        transform: translateX(-50%) translateY(16px);
        background: #0f172a;
        color: #f8fafc;
        padding: 9px 16px;
        border-radius: 999px;
        font-size: 12.5px;
        font-weight: 500;
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.32);
        opacity: 0;
        pointer-events: none;
        transition: opacity 160ms ease, transform 160ms ease;
      }
      #ei-toast.show { opacity: 1; transform: translateX(-50%) translateY(0); }

      /* Shortcuts Modal */
      #ei-modal {
        position: fixed;
        inset: 0;
        background: rgba(15, 23, 42, 0.45);
        display: none;
        align-items: center;
        justify-content: center;
        pointer-events: auto;
      }
      #ei-modal.visible { display: flex; }
      .ei-modal-card {
        width: 380px;
        max-width: calc(100vw - 32px);
        background: var(--bg-solid);
        color: var(--text);
        border: 1px solid var(--border);
        border-radius: 14px;
        box-shadow: var(--shadow);
        padding: 16px 18px;
      }
      .ei-sc-row {
        display: flex;
        justify-content: space-between;
        padding: 5px 0;
        border-bottom: 1px solid var(--border);
        font-size: 12.5px;
      }
      .ei-sc-row:last-child { border-bottom: 0; }
      kbd {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 11px;
        padding: 2px 6px;
        border-radius: 5px;
        border: 1px solid var(--border);
        background: var(--bg-hover);
      }
    `;
    uiShadow.appendChild(style);

    const root = document.createElement('div');
    root.className = 'ei-root';
    root.id = 'ei-root';

    toolbarEl = document.createElement('div');
    toolbarEl.id = 'ei-toolbar';
    toolbarEl.innerHTML = buildToolbarHTML();

    popoverEl = document.createElement('div');
    popoverEl.id = 'ei-popover';

    miniBarEl = document.createElement('div');
    miniBarEl.id = 'ei-minibar';
    miniBarEl.innerHTML = buildMiniBarHTML();

    commentPopEl = document.createElement('div');
    commentPopEl.id = 'ei-comment-pop';

    sidebarEl = document.createElement('div');
    sidebarEl.id = 'ei-sidebar';
    sidebarEl.innerHTML = buildSidebarHTML();

    toastEl = document.createElement('div');
    toastEl.id = 'ei-toast';

    modalEl = document.createElement('div');
    modalEl.id = 'ei-modal';
    modalEl.innerHTML = buildShortcutsModalHTML();

    root.appendChild(toolbarEl);
    root.appendChild(popoverEl);
    root.appendChild(miniBarEl);
    root.appendChild(commentPopEl);
    root.appendChild(sidebarEl);
    root.appendChild(toastEl);
    root.appendChild(modalEl);
    uiShadow.appendChild(root);

    document.documentElement.appendChild(uiHost);
    applyTheme();
    bindUIEvents();
    updateToolbarActiveStates();
  }

  function buildToolbarHTML() {
    return `
      <div class="ei-grip" data-action="drag-bar" title="Drag toolbar">${ICONS.grip}</div>
      <button class="ei-btn" data-tool="select" title="Select / Browse (V)">${ICONS.select}</button>
      <button class="ei-btn" data-tool="highlight" title="Highlight Text (H)">${ICONS.highlight}<span class="ei-color-bar" data-cbar="highlight"></span></button>
      <button class="ei-btn" data-tool="underline" title="Underline Text (U)">${ICONS.underline}<span class="ei-color-bar" data-cbar="underline"></span></button>
      <button class="ei-btn" data-tool="strikethrough" title="Strikethrough Text (S)">${ICONS.strikethrough}<span class="ei-color-bar" data-cbar="strike"></span></button>
      <div class="ei-sep"></div>
      <button class="ei-btn" data-tool="marker" title="Freehand Highlighter Marker (M)">${ICONS.marker}<span class="ei-color-bar" data-cbar="marker"></span></button>
      <button class="ei-btn" data-tool="pen" title="Draw / Ink Pen (P)">${ICONS.pen}<span class="ei-color-bar" data-cbar="pen"></span></button>
      <button class="ei-btn" data-tool="shape" title="Shapes: Arrow, Line, Box, Ellipse (R)">${ICONS.shape}<span class="ei-color-bar" data-cbar="shape"></span></button>
      <button class="ei-btn" data-tool="text" title="Add Text Box (T)">${ICONS.text}</button>
      <button class="ei-btn" data-tool="note" title="Add Sticky Note / Comment (N)">${ICONS.note}</button>
      <button class="ei-btn" data-tool="eraser" title="Eraser (E) — click or drag over edits">${ICONS.eraser}</button>
      <div class="ei-sep"></div>
      <button class="ei-btn" data-action="undo" title="Undo (Ctrl+Z)">${ICONS.undo}</button>
      <button class="ei-btn" data-action="redo" title="Redo (Ctrl+Y)">${ICONS.redo}</button>
      <button class="ei-btn" data-action="sidebar" title="Notes & Highlights Panel">${ICONS.sidebar}<span class="ei-badge" id="ei-count-badge">0</span></button>
      <button class="ei-btn" data-action="toggle-eye" title="Show/Hide Annotations">${ICONS.eye}</button>
      <div class="ei-sep"></div>
      <button class="ei-btn shot-btn" data-action="shot-menu" title="Screenshot with all edits">${ICONS.camera}<span>Capture</span></button>
      <button class="ei-btn" data-action="more-menu" title="More options">${ICONS.more}</button>
      <button class="ei-btn" data-action="close-bar" title="Hide toolbar (keeps edits visible, Alt+A to reopen)">${ICONS.close}</button>
    `;
  }

  function buildMiniBarHTML() {
    const dots = HIGHLIGHT_COLORS.map(
      (c) => `<button class="ei-mdot" data-mhl="${c}" style="background:${c}" title="Highlight"></button>`
    ).join('');
    return `
      ${dots}
      <div class="ei-sep" style="height:18px;margin:0 2px;"></div>
      <button class="ei-mbtn" data-mact="underline" title="Underline">${ICONS.underline}</button>
      <button class="ei-mbtn" data-mact="strikethrough" title="Strikethrough">${ICONS.strikethrough}</button>
      <button class="ei-mbtn" data-mact="comment" title="Highlight & add comment">${ICONS.comment}</button>
      <button class="ei-mbtn" data-mact="copy" title="Copy selected text">${ICONS.copy}</button>
    `;
  }

  function buildSidebarHTML() {
    return `
      <div class="ei-sb-head">
        <div class="ei-sb-title">${ICONS.note}<span>Page Notes</span><span class="ei-badge" id="ei-sb-badge">0</span></div>
        <button class="ei-btn" data-action="sidebar" style="min-width:28px;height:28px;" title="Close">${ICONS.close}</button>
      </div>
      <div class="ei-sb-search-wrap">
        <input class="ei-sb-search" id="ei-sb-search" type="search" placeholder="Search highlights, notes, text..." />
      </div>
      <div class="ei-sb-filters">
        <button class="ei-fchip active" data-filter="all">All</button>
        <button class="ei-fchip" data-filter="markup">Highlights</button>
        <button class="ei-fchip" data-filter="note">Notes</button>
        <button class="ei-fchip" data-filter="text">Text</button>
        <button class="ei-fchip" data-filter="draw">Drawings</button>
      </div>
      <div class="ei-sb-list" id="ei-sb-list"></div>
      <div class="ei-sb-foot" style="flex-wrap:wrap;">
        <button class="ei-chip active" data-action="export-pdf" title="Download Exact-Format PDF Report">${ICONS.download} PDF</button>
        <button class="ei-chip" data-action="export-html" title="Download Styled HTML Report">${ICONS.download} HTML</button>
        <button class="ei-chip" data-action="export-md" title="Export Markdown">${ICONS.download} .md</button>
        <button class="ei-chip" data-action="export-json" title="Export JSON Backup">${ICONS.download} JSON</button>
        <button class="ei-chip" data-action="import-json" title="Import JSON Backup">${ICONS.upload} Import</button>
      </div>
      <input type="file" id="ei-import-input" accept="application/json,.json" style="display:none" />
    `;
  }

  function buildShortcutsModalHTML() {
    const rows = [
      ['Toggle toolbar', 'Alt + A'],
      ['Full-page screenshot', 'Alt + Shift + S'],
      ['Visible screenshot', 'Alt + Shift + V'],
      ['Select / browse', 'V'],
      ['Highlight text', 'H'],
      ['Underline / Strike', 'U / S'],
      ['Highlighter marker', 'M'],
      ['Ink pen / Shapes', 'P / R'],
      ['Text box / Sticky note', 'T / N'],
      ['Eraser (click or drag)', 'E'],
      ['Undo / Redo', 'Ctrl + Z / Ctrl + Y'],
      ['Cancel / Back to Select', 'Esc']
    ];
    return `
      <div class="ei-modal-card">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
          <strong style="font-size:14.5px;">EdgeInk Keyboard Shortcuts</strong>
          <button class="ei-btn" data-action="close-modal" style="min-width:28px;height:28px;">${ICONS.close}</button>
        </div>
        ${rows.map(([k, v]) => `<div class="ei-sc-row"><span>${k}</span><kbd>${v}</kbd></div>`).join('')}
        <div style="margin-top:10px;font-size:11px;color:var(--muted);">
          Tip: Hold <strong>Shift</strong> while drawing shapes for straight lines, squares, or circles.
        </div>
      </div>
    `;
  }

  function applyTheme() {
    const root = uiShadow && uiShadow.getElementById('ei-root');
    if (!root) return;
    root.classList.toggle('dark', state.prefs.theme === 'dark');
  }

  // ---------------- Text Markup (Highlight / Underline / Strikethrough) ----------------
  function unwrapMarkup(id) {
    const selector = id
      ? `mark.edgeink-markup[data-edgeink-id="${id}"]`
      : 'mark.edgeink-markup';
    const marks = Array.from(document.querySelectorAll(selector));
    const parents = new Set();
    for (const m of marks) {
      const parent = m.parentNode;
      if (!parent) continue;
      parents.add(parent);
      while (m.firstChild) parent.insertBefore(m.firstChild, m);
      parent.removeChild(m);
    }
    for (const p of parents) {
      try {
        p.normalize();
      } catch (_) {}
    }
  }

  function applyMarkupToRange(item, range) {
    if (!range || range.collapsed) return false;
    const root = range.commonAncestorContainer.nodeType === 1
      ? range.commonAncestorContainer
      : range.commonAncestorContainer.parentElement;
    if (!root) return false;

    const segments = [];
    if (range.startContainer === range.endContainer && range.startContainer.nodeType === 3) {
      if (!S.isSkippableTextNode(range.startContainer)) {
        segments.push({
          node: range.startContainer,
          start: range.startOffset,
          end: range.endOffset
        });
      }
    } else {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode: (n) => {
          if (S.isSkippableTextNode(n)) return NodeFilter.FILTER_REJECT;
          try {
            return range.intersectsNode(n) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
          } catch (_) {
            return NodeFilter.FILTER_REJECT;
          }
        }
      });
      let n;
      while ((n = walker.nextNode())) {
        const start = n === range.startContainer ? range.startOffset : 0;
        const end = n === range.endContainer ? range.endOffset : n.nodeValue.length;
        if (end > start) {
          segments.push({ node: n, start, end });
        }
      }
    }

    if (segments.length === 0) return false;

    const cssColor = item.type === 'highlight'
      ? S.hexToRgba(item.color, state.isDarkPage ? 0.42 : 0.55)
      : item.color;

    let lastMark = null;
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      let target = seg.node;
      // Ignore pure whitespace newlines between blocks
      const sliceText = target.nodeValue.slice(seg.start, seg.end);
      if (!sliceText.trim()) continue;

      if (seg.end < target.nodeValue.length) {
        target.splitText(seg.end);
      }
      if (seg.start > 0) {
        target = target.splitText(seg.start);
      }

      const mark = document.createElement('mark');
      mark.className = 'edgeink-markup';
      mark.dataset.edgeinkId = item.id;
      mark.dataset.edgeinkType = item.type;
      mark.style.setProperty('--edgeink-color', cssColor);
      if (item.comment && item.comment.trim()) {
        mark.title = item.comment;
      }

      target.parentNode.insertBefore(mark, target);
      mark.appendChild(target);
      lastMark = mark;
    }

    if (lastMark && item.comment && item.comment.trim()) {
      lastMark.classList.add('edgeink-has-comment');
    }
    return !!lastMark;
  }

  function updateMarkupVisual(item) {
    const marks = document.querySelectorAll(`mark.edgeink-markup[data-edgeink-id="${item.id}"]`);
    if (!marks.length) return;
    const cssColor = item.type === 'highlight'
      ? S.hexToRgba(item.color, state.isDarkPage ? 0.42 : 0.55)
      : item.color;
    marks.forEach((m, idx) => {
      m.dataset.edgeinkType = item.type;
      m.style.setProperty('--edgeink-color', cssColor);
      m.classList.remove('edgeink-has-comment');
      if (item.comment && item.comment.trim()) {
        m.title = item.comment;
        if (idx === marks.length - 1) m.classList.add('edgeink-has-comment');
      } else {
        m.removeAttribute('title');
      }
    });
  }

  function createMarkupFromSelection(type, colorOverride, openComment = false) {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
    const range = sel.getRangeAt(0);
    if (S.isEdgeInkNode(range.startContainer) || S.isEdgeInkNode(range.endContainer)) return null;

    const anchor = S.buildRangeFromSelection(range);
    if (!anchor) return null;

    const defaultColor =
      type === 'underline'
        ? state.prefs.underlineColor
        : type === 'strikethrough'
        ? state.prefs.strikeColor
        : state.prefs.highlightColor;

    pushUndo();
    const item = {
      id: uid('mk'),
      type,
      color: colorOverride || defaultColor,
      comment: '',
      ...anchor,
      createdAt: Date.now(),
      updatedAt: Date.now()
    };

    const ok = applyMarkupToRange(item, range);
    if (!ok) {
      state.undoStack.pop();
      return null;
    }

    sel.removeAllRanges();
    hideMiniBar();
    state.items.push(item);
    scheduleSave();
    renderSidebar();
    updateToolbarActiveStates();

    if (openComment) {
      setTimeout(() => openCommentPopover(item.id), 30);
    }
    return item;
  }

  // ---------------- Render All Layers ----------------
  function renderMarkups() {
    unwrapMarkup(null);
    for (const item of state.items) {
      if (item.type === 'highlight' || item.type === 'underline' || item.type === 'strikethrough') {
        const range = S.findRangeFromAnchor(item);
        if (range) applyMarkupToRange(item, range);
      }
    }
  }

  function createSvgShapeEl(item) {
    if (item.type === 'pen' || item.type === 'marker') {
      const path = document.createElementNS(SVG_NS, 'path');
      path.setAttribute('d', pointsToPath(item.points));
      path.setAttribute('fill', 'none');
      path.setAttribute('stroke', item.color);
      path.setAttribute('stroke-width', String(item.width));
      path.setAttribute('stroke-linecap', item.type === 'marker' ? 'square' : 'round');
      path.setAttribute('stroke-linejoin', 'round');
      path.dataset.id = item.id;
      if (item.type === 'marker') {
        path.setAttribute('opacity', String(item.opacity ?? (state.isDarkPage ? 0.36 : 0.42)));
        if (!state.isDarkPage) {
          path.style.mixBlendMode = 'multiply';
        }
      }
      return path;
    }

    if (item.type === 'shape') {
      const g = document.createElementNS(SVG_NS, 'g');
      g.dataset.id = item.id;
      const stroke = item.color;
      const sw = String(item.width);
      const fill = item.fill && item.fill !== 'none' ? item.fill : 'none';

      if (item.shape === 'line') {
        const ln = document.createElementNS(SVG_NS, 'line');
        ln.setAttribute('x1', item.x1);
        ln.setAttribute('y1', item.y1);
        ln.setAttribute('x2', item.x2);
        ln.setAttribute('y2', item.y2);
        ln.setAttribute('stroke', stroke);
        ln.setAttribute('stroke-width', sw);
        ln.setAttribute('stroke-linecap', 'round');
        g.appendChild(ln);
      } else if (item.shape === 'arrow') {
        const ln = document.createElementNS(SVG_NS, 'line');
        ln.setAttribute('x1', item.x1);
        ln.setAttribute('y1', item.y1);
        ln.setAttribute('x2', item.x2);
        ln.setAttribute('y2', item.y2);
        ln.setAttribute('stroke', stroke);
        ln.setAttribute('stroke-width', sw);
        ln.setAttribute('stroke-linecap', 'round');
        g.appendChild(ln);

        const angle = Math.atan2(item.y2 - item.y1, item.x2 - item.x1);
        const headLen = Math.max(12, item.width * 4.2);
        const a1 = angle - Math.PI / 6;
        const a2 = angle + Math.PI / 6;
        const head = document.createElementNS(SVG_NS, 'path');
        const hx1 = round1(item.x2 - headLen * Math.cos(a1));
        const hy1 = round1(item.y2 - headLen * Math.sin(a1));
        const hx2 = round1(item.x2 - headLen * Math.cos(a2));
        const hy2 = round1(item.y2 - headLen * Math.sin(a2));
        head.setAttribute('d', `M ${hx1} ${hy1} L ${item.x2} ${item.y2} L ${hx2} ${hy2}`);
        head.setAttribute('fill', 'none');
        head.setAttribute('stroke', stroke);
        head.setAttribute('stroke-width', sw);
        head.setAttribute('stroke-linecap', 'round');
        head.setAttribute('stroke-linejoin', 'round');
        g.appendChild(head);
      } else if (item.shape === 'rect') {
        const x = Math.min(item.x1, item.x2);
        const y = Math.min(item.y1, item.y2);
        const w = Math.abs(item.x2 - item.x1);
        const h = Math.abs(item.y2 - item.y1);
        const rect = document.createElementNS(SVG_NS, 'rect');
        rect.setAttribute('x', x);
        rect.setAttribute('y', y);
        rect.setAttribute('width', w);
        rect.setAttribute('height', h);
        rect.setAttribute('rx', '4');
        rect.setAttribute('stroke', stroke);
        rect.setAttribute('stroke-width', sw);
        rect.setAttribute('fill', fill);
        g.appendChild(rect);
      } else if (item.shape === 'ellipse') {
        const cx = (item.x1 + item.x2) / 2;
        const cy = (item.y1 + item.y2) / 2;
        const rx = Math.abs(item.x2 - item.x1) / 2;
        const ry = Math.abs(item.y2 - item.y1) / 2;
        const el = document.createElementNS(SVG_NS, 'ellipse');
        el.setAttribute('cx', cx);
        el.setAttribute('cy', cy);
        el.setAttribute('rx', rx);
        el.setAttribute('ry', ry);
        el.setAttribute('stroke', stroke);
        el.setAttribute('stroke-width', sw);
        el.setAttribute('fill', fill);
        g.appendChild(el);
      }
      return g;
    }
    return null;
  }

  function renderSvgStrokes() {
    const strokesGroup = canvasShadow && canvasShadow.getElementById('ei-strokes');
    if (!strokesGroup) return;
    strokesGroup.innerHTML = '';
    for (const item of state.items) {
      if (item.type === 'pen' || item.type === 'marker' || item.type === 'shape') {
        const el = createSvgShapeEl(item);
        if (el) strokesGroup.appendChild(el);
      }
    }
  }

  function renderObjects() {
    if (!objectsLayer) return;
    objectsLayer.innerHTML = '';

    let noteNumber = 0;
    for (const item of state.items) {
      if (item.type === 'text') {
        objectsLayer.appendChild(buildTextBoxEl(item));
      } else if (item.type === 'note') {
        noteNumber += 1;
        objectsLayer.appendChild(buildNoteEl(item, noteNumber));
      }
    }

    if (state.pendingTextFocusId) {
      const target = objectsLayer.querySelector(`.ei-textbox[data-id="${state.pendingTextFocusId}"] .ei-textbox-input`);
      state.pendingTextFocusId = null;
      if (target) setTimeout(() => target.focus(), 10);
    }
    if (state.pendingNoteFocusId) {
      const target = objectsLayer.querySelector(`.ei-note-wrap[data-id="${state.pendingNoteFocusId}"] .ei-note-body`);
      state.pendingNoteFocusId = null;
      if (target) setTimeout(() => target.focus(), 10);
    }
  }

  function buildTextBoxEl(item) {
    const box = document.createElement('div');
    box.className = 'ei-textbox' + (item.bg === 'card' ? ' ei-card' : '');
    box.dataset.id = item.id;
    box.style.left = `${item.x}px`;
    box.style.top = `${item.y}px`;
    box.style.width = `${item.width || 220}px`;

    const bar = document.createElement('div');
    bar.className = 'ei-textbox-bar';
    bar.innerHTML = `
      <span class="ei-textbox-drag" title="Drag to move">⋮⋮ Move</span>
      <button class="ei-mini-ctrl" data-tact="dec" title="Smaller text">A−</button>
      <button class="ei-mini-ctrl" data-tact="inc" title="Larger text">A+</button>
      <button class="ei-mini-ctrl" data-tact="bold" title="Bold"><b>B</b></button>
      <button class="ei-mini-ctrl" data-tact="bg" title="Toggle background card">Card</button>
      <input type="color" data-tact="color" value="${item.color}" style="width:18px;height:18px;border:0;padding:0;background:transparent;cursor:pointer;" title="Text color" />
      <button class="ei-mini-ctrl danger" data-tact="del" title="Delete">✕</button>
    `;

    const editor = document.createElement('div');
    editor.className = 'ei-textbox-input';
    editor.contentEditable = 'true';
    editor.dataset.placeholder = 'Type annotation...';
    editor.textContent = item.text || '';
    editor.style.color = item.color || '#0f172a';
    editor.style.fontSize = `${item.fontSize || 15}px`;
    editor.style.fontWeight = item.bold ? '700' : '400';
    if (item.height) editor.style.height = `${item.height}px`;
    editor.addEventListener('pointerup', () => {
      const bw = Math.round(box.offsetWidth);
      const eh = Math.round(editor.offsetHeight);
      let changed = false;
      if (bw > 60 && Math.abs((item.width || 220) - bw) > 3) {
        item.width = bw;
        changed = true;
      }
      if (eh > 20 && Math.abs((item.height || 0) - eh) > 3) {
        item.height = eh;
        changed = true;
      }
      if (changed) {
        item.updatedAt = Date.now();
        scheduleSave();
      }
    });

    editor.addEventListener('input', () => {
      item.text = editor.textContent;
      item.updatedAt = Date.now();
      scheduleSave();
      renderSidebar();
    });

    editor.addEventListener('mousedown', (e) => {
      if (state.activeTool === 'eraser') {
        e.preventDefault();
        e.stopPropagation();
        deleteItem(item.id);
      }
    });

    editor.addEventListener('focus', () => {
      box.dataset.origText = item.text || '';
    });

    editor.addEventListener('blur', () => {
      // Auto-remove empty newly created box
      if (!(item.text || '').trim()) {
        state.items = state.items.filter((x) => x.id !== item.id);
        renderObjects();
        scheduleSave();
        renderSidebar();
        updateToolbarActiveStates();
      }
    });

    bar.querySelector('.ei-textbox-drag').addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      pushUndo();
      const pt = getPageCoords(e);
      state.draggingItem = {
        id: item.id,
        el: box,
        offsetX: pt.x - item.x,
        offsetY: pt.y - item.y
      };
    });

    bar.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-tact]');
      if (!btn) return;
      const act = btn.dataset.tact;
      if (act === 'del') {
        deleteItem(item.id);
      } else if (act === 'inc') {
        pushUndo();
        item.fontSize = Math.min(54, (item.fontSize || 15) + 2);
        editor.style.fontSize = `${item.fontSize}px`;
        scheduleSave();
      } else if (act === 'dec') {
        pushUndo();
        item.fontSize = Math.max(10, (item.fontSize || 15) - 2);
        editor.style.fontSize = `${item.fontSize}px`;
        scheduleSave();
      } else if (act === 'bold') {
        pushUndo();
        item.bold = !item.bold;
        editor.style.fontWeight = item.bold ? '700' : '400';
        scheduleSave();
      } else if (act === 'bg') {
        pushUndo();
        item.bg = item.bg === 'card' ? 'transparent' : 'card';
        box.classList.toggle('ei-card', item.bg === 'card');
        scheduleSave();
      }
    });

    bar.querySelector('[data-tact="color"]').addEventListener('input', (e) => {
      item.color = e.target.value;
      editor.style.color = item.color;
      scheduleSave();
    });

    box.appendChild(bar);
    box.appendChild(editor);
    return box;
  }

  function buildNoteEl(item, number) {
    const wrap = document.createElement('div');
    wrap.className = 'ei-note-wrap';
    wrap.dataset.id = item.id;
    wrap.style.left = `${item.x}px`;
    wrap.style.top = `${item.y}px`;

    const pin = document.createElement('div');
    pin.className = 'ei-note-pin';
    pin.style.background = item.color || '#fef08a';
    pin.title = item.text ? item.text.slice(0, 120) : `Note #${number}`;
    pin.innerHTML = `<span>${number}</span>`;

    pin.addEventListener('click', (e) => {
      e.stopPropagation();
      if (state.activeTool === 'eraser') {
        deleteItem(item.id);
        return;
      }
      item.collapsed = !item.collapsed;
      renderObjects();
      scheduleSave();
    });

    wrap.appendChild(pin);

    if (!item.collapsed) {
      const card = document.createElement('div');
      card.className = 'ei-note-card';
      card.style.background = item.color || '#fef08a';
      // Flip card left if close to right viewport edge
      if (item.x + 290 > document.documentElement.scrollWidth) {
        card.style.left = 'auto';
        card.style.right = '36px';
      }

      const head = document.createElement('div');
      head.className = 'ei-note-head';
      head.innerHTML = `
        <span>Note #${number} · ${formatTime(item.updatedAt || item.createdAt)}</span>
        <div class="ei-note-actions">
          <button class="ei-note-btn" data-nact="min" title="Collapse to pin">−</button>
          <button class="ei-note-btn danger" data-nact="del" title="Delete note">✕</button>
        </div>
      `;

      head.addEventListener('pointerdown', (e) => {
        if (e.target.closest('button')) return;
        e.preventDefault();
        e.stopPropagation();
        pushUndo();
        const pt = getPageCoords(e);
        state.draggingItem = {
          id: item.id,
          el: wrap,
          offsetX: pt.x - item.x,
          offsetY: pt.y - item.y
        };
      });

      head.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-nact]');
        if (!btn) return;
        e.stopPropagation();
        if (btn.dataset.nact === 'min') {
          item.collapsed = true;
          renderObjects();
          scheduleSave();
        } else if (btn.dataset.nact === 'del') {
          deleteItem(item.id);
        }
      });

      const body = document.createElement('textarea');
      body.className = 'ei-note-body';
      body.placeholder = 'Write your note here...';
      body.value = item.text || '';
      if (item.noteHeight) body.style.height = `${item.noteHeight}px`;
      body.addEventListener('pointerup', () => {
        const h = Math.round(body.offsetHeight);
        if (h > 40 && Math.abs((item.noteHeight || 0) - h) > 3) {
          item.noteHeight = h;
          item.updatedAt = Date.now();
          scheduleSave();
        }
      });
      body.addEventListener('input', () => {
        item.text = body.value;
        item.updatedAt = Date.now();
        pin.title = item.text.slice(0, 120);
        scheduleSave();
        renderSidebar();
      });

      const colors = document.createElement('div');
      colors.className = 'ei-note-colors';
      colors.innerHTML = NOTE_COLORS.map(
        (c) =>
          `<button class="ei-ndot ${item.color === c ? 'active' : ''}" data-nc="${c}" style="background:${c}" title="Note color"></button>`
      ).join('');
      colors.addEventListener('click', (e) => {
        const b = e.target.closest('[data-nc]');
        if (!b) return;
        pushUndo();
        item.color = b.dataset.nc;
        card.style.background = item.color;
        pin.style.background = item.color;
        colors.querySelectorAll('.ei-ndot').forEach((d) => d.classList.toggle('active', d.dataset.nc === item.color));
        scheduleSave();
        renderSidebar();
      });

      card.appendChild(head);
      card.appendChild(body);
      card.appendChild(colors);
      wrap.appendChild(card);
    }

    return wrap;
  }

  function renderAll() {
    renderMarkups();
    renderSvgStrokes();
    renderObjects();
    renderSidebar();
    updateToolbarActiveStates();
    applyOverlayVisibility();
  }

  function applyOverlayVisibility() {
    document.documentElement.classList.toggle('edgeink-hidden', !state.overlayVisible);
    const wrap = canvasShadow && canvasShadow.getElementById('ei-wrap');
    if (wrap) wrap.classList.toggle('ei-hidden', !state.overlayVisible);
    updateToolbarActiveStates();
  }

  function deleteItem(id) {
    const idx = state.items.findIndex((x) => x.id === id);
    if (idx === -1) return;
    pushUndo();
    const removed = state.items[idx];
    state.items.splice(idx, 1);
    if (removed.type === 'highlight' || removed.type === 'underline' || removed.type === 'strikethrough') {
      unwrapMarkup(id);
    }
    if (state.activeHighlightId === id) closeCommentPopover();
    renderSvgStrokes();
    renderObjects();
    renderSidebar();
    updateToolbarActiveStates();
    scheduleSave();
  }

  function doUndo() {
    if (!state.undoStack.length) return;
    state.redoStack.push(cloneItems(state.items));
    state.items = state.undoStack.pop();
    renderAll();
    scheduleSave();
    showToast('Undid last action');
  }

  function doRedo() {
    if (!state.redoStack.length) return;
    state.undoStack.push(cloneItems(state.items));
    state.items = state.redoStack.pop();
    renderAll();
    scheduleSave();
    showToast('Redid action');
  }

  // ---------------- Canvas & Pointer Drawing Events ----------------
  function bindCanvasEvents() {
    svgEl.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const tool = state.activeTool;
      const pt = getPageCoords(e);

      if (tool === 'pen' || tool === 'marker') {
        e.preventDefault();
        svgEl.setPointerCapture(e.pointerId);
        const isMarker = tool === 'marker';
        state.drawing = {
          kind: tool,
          points: [[pt.x, pt.y]],
          color: isMarker ? state.prefs.markerColor : state.prefs.penColor,
          width: isMarker ? state.prefs.markerSize : state.prefs.penSize,
          opacity: isMarker ? (state.isDarkPage ? 0.36 : 0.42) : 1
        };
        drawPreview();
        return;
      }

      if (tool === 'shape') {
        e.preventDefault();
        svgEl.setPointerCapture(e.pointerId);
        state.drawing = {
          kind: 'shape',
          shape: state.prefs.shapeKind,
          x1: pt.x,
          y1: pt.y,
          x2: pt.x,
          y2: pt.y,
          color: state.prefs.shapeColor,
          width: state.prefs.shapeSize,
          fill: state.prefs.shapeFill === 'none'
            ? 'none'
            : S.hexToRgba(state.prefs.shapeColor, 0.18)
        };
        drawPreview();
        return;
      }

      if (tool === 'text') {
        e.preventDefault();
        pushUndo();
        const item = {
          id: uid('tx'),
          type: 'text',
          x: Math.max(8, pt.x - 4),
          y: Math.max(8, pt.y - 10),
          width: 220,
          text: '',
          color: state.prefs.textColor,
          fontSize: state.prefs.textSize,
          bold: state.prefs.textBold,
          bg: state.prefs.textBg,
          createdAt: Date.now(),
          updatedAt: Date.now()
        };
        state.items.push(item);
        state.pendingTextFocusId = item.id;
        state.activeTool = 'select';
        renderObjects();
        updateToolbarActiveStates();
        scheduleSave();
        return;
      }

      if (tool === 'note') {
        e.preventDefault();
        pushUndo();
        const item = {
          id: uid('nt'),
          type: 'note',
          x: Math.max(8, pt.x - 15),
          y: Math.max(8, pt.y - 15),
          text: '',
          color: state.prefs.noteColor,
          collapsed: false,
          createdAt: Date.now(),
          updatedAt: Date.now()
        };
        state.items.push(item);
        state.pendingNoteFocusId = item.id;
        state.activeTool = 'select';
        renderObjects();
        renderSidebar();
        updateToolbarActiveStates();
        scheduleSave();
        return;
      }

      if (tool === 'eraser') {
        e.preventDefault();
        svgEl.setPointerCapture(e.pointerId);
        state.erasing = true;
        state.eraseChanged = false;
        eraseAtPoint(pt.x, pt.y);
      }
    });

    svgEl.addEventListener('pointermove', (e) => {
      const pt = getPageCoords(e);
      if (state.drawing) {
        if (state.drawing.kind === 'pen' || state.drawing.kind === 'marker') {
          const pts = state.drawing.points;
          const prev = pts[pts.length - 1];
          if (Math.hypot(pt.x - prev[0], pt.y - prev[1]) >= 2) {
            pts.push([pt.x, pt.y]);
            drawPreview();
          }
        } else if (state.drawing.kind === 'shape') {
          let x2 = pt.x;
          let y2 = pt.y;
          if (e.shiftKey) {
            const dx = x2 - state.drawing.x1;
            const dy = y2 - state.drawing.y1;
            if (state.drawing.shape === 'line' || state.drawing.shape === 'arrow') {
              const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
              const len = Math.hypot(dx, dy);
              x2 = round1(state.drawing.x1 + len * Math.cos(angle));
              y2 = round1(state.drawing.y1 + len * Math.sin(angle));
            } else {
              const side = Math.max(Math.abs(dx), Math.abs(dy));
              x2 = round1(state.drawing.x1 + Math.sign(dx || 1) * side);
              y2 = round1(state.drawing.y1 + Math.sign(dy || 1) * side);
            }
          }
          state.drawing.x2 = x2;
          state.drawing.y2 = y2;
          drawPreview();
        }
      } else if (state.erasing) {
        eraseAtPoint(pt.x, pt.y);
      }
    });

    const endDraw = () => {
      if (state.drawing) {
        const d = state.drawing;
        state.drawing = null;
        svgPreviewEl.innerHTML = '';

        if (d.kind === 'pen' || d.kind === 'marker') {
          if (d.points.length >= 1) {
            pushUndo();
            state.items.push({
              id: uid(d.kind === 'marker' ? 'mr' : 'pn'),
              type: d.kind,
              color: d.color,
              width: d.width,
              opacity: d.opacity,
              points: d.points,
              createdAt: Date.now(),
              updatedAt: Date.now()
            });
            renderSvgStrokes();
            renderSidebar();
            updateToolbarActiveStates();
            scheduleSave();
          }
        } else if (d.kind === 'shape') {
          if (Math.hypot(d.x2 - d.x1, d.y2 - d.y1) >= 6) {
            pushUndo();
            state.items.push({
              id: uid('sh'),
              type: 'shape',
              shape: d.shape,
              color: d.color,
              width: d.width,
              fill: d.fill,
              x1: d.x1,
              y1: d.y1,
              x2: d.x2,
              y2: d.y2,
              createdAt: Date.now(),
              updatedAt: Date.now()
            });
            renderSvgStrokes();
            renderSidebar();
            updateToolbarActiveStates();
            scheduleSave();
          }
        }
      }
      if (state.erasing) {
        state.erasing = false;
        if (state.eraseChanged) {
          state.eraseChanged = false;
          scheduleSave();
          renderSidebar();
          updateToolbarActiveStates();
        }
      }
    };

    svgEl.addEventListener('pointerup', endDraw);
    svgEl.addEventListener('pointercancel', endDraw);

    // Global drag handler for Text Boxes, Notes, and Toolbar
    window.addEventListener('pointermove', (e) => {
      if (state.draggingItem) {
        const d = state.draggingItem;
        const item = state.items.find((x) => x.id === d.id);
        if (!item) return;
        const pt = getPageCoords(e);
        item.x = Math.max(4, round1(pt.x - d.offsetX));
        item.y = Math.max(4, round1(pt.y - d.offsetY));
        d.el.style.left = `${item.x}px`;
        d.el.style.top = `${item.y}px`;
      }
      if (state.toolbarDrag) {
        const d = state.toolbarDrag;
        const left = Math.max(8, Math.min(window.innerWidth - d.width - 8, d.origLeft + (e.clientX - d.startX)));
        const top = Math.max(8, Math.min(window.innerHeight - d.height - 8, d.origTop + (e.clientY - d.startY)));
        toolbarEl.classList.add('positioned');
        toolbarEl.style.left = `${left}px`;
        toolbarEl.style.top = `${top}px`;
        state.toolbarPos = { left, top };
      }
    });

    window.addEventListener('pointerup', () => {
      if (state.draggingItem) {
        state.draggingItem = null;
        scheduleSave();
      }
      if (state.toolbarDrag) {
        state.toolbarDrag = null;
      }
    });
  }

  function drawPreview() {
    if (!svgPreviewEl || !state.drawing) return;
    svgPreviewEl.innerHTML = '';
    const d = state.drawing;
    const tempItem =
      d.kind === 'shape'
        ? { type: 'shape', ...d }
        : { type: d.kind, color: d.color, width: d.width, opacity: d.opacity, points: d.points };
    const el = createSvgShapeEl(tempItem);
    if (el) svgPreviewEl.appendChild(el);
  }

  function hitTestSvgItem(item, x, y) {
    if (item.type === 'pen' || item.type === 'marker') {
      const thresh = Math.max(11, item.width / 2 + 7);
      const pts = item.points || [];
      if (pts.length === 1) {
        return Math.hypot(x - pts[0][0], y - pts[0][1]) <= thresh;
      }
      for (let i = 0; i < pts.length - 1; i++) {
        if (distToSegment(x, y, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]) <= thresh) {
          return true;
        }
      }
      return false;
    }

    if (item.type === 'shape') {
      const thresh = Math.max(11, item.width / 2 + 7);
      if (item.shape === 'line' || item.shape === 'arrow') {
        return distToSegment(x, y, item.x1, item.y1, item.x2, item.y2) <= thresh;
      }
      if (item.shape === 'rect') {
        const minX = Math.min(item.x1, item.x2);
        const maxX = Math.max(item.x1, item.x2);
        const minY = Math.min(item.y1, item.y2);
        const maxY = Math.max(item.y1, item.y2);
        const nearTop = distToSegment(x, y, minX, minY, maxX, minY) <= thresh;
        const nearBot = distToSegment(x, y, minX, maxY, maxX, maxY) <= thresh;
        const nearLeft = distToSegment(x, y, minX, minY, minX, maxY) <= thresh;
        const nearRight = distToSegment(x, y, maxX, minY, maxX, maxY) <= thresh;
        const insideFilled = item.fill && item.fill !== 'none' && x >= minX && x <= maxX && y >= minY && y <= maxY;
        return nearTop || nearBot || nearLeft || nearRight || insideFilled;
      }
      if (item.shape === 'ellipse') {
        const cx = (item.x1 + item.x2) / 2;
        const cy = (item.y1 + item.y2) / 2;
        const rx = Math.max(1, Math.abs(item.x2 - item.x1) / 2);
        const ry = Math.max(1, Math.abs(item.y2 - item.y1) / 2);
        const normDist = Math.sqrt(((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2);
        const edgeBand = thresh / Math.min(rx, ry);
        if (item.fill && item.fill !== 'none' && normDist <= 1 + edgeBand) return true;
        return Math.abs(normDist - 1) <= Math.max(0.18, edgeBand);
      }
    }
    return false;
  }

  function eraseAtPoint(x, y) {
    const toRemove = [];
    for (let i = state.items.length - 1; i >= 0; i--) {
      const item = state.items[i];
      if ((item.type === 'pen' || item.type === 'marker' || item.type === 'shape') && hitTestSvgItem(item, x, y)) {
        toRemove.push(item.id);
      }
    }
    if (toRemove.length) {
      if (!state.eraseChanged) {
        pushUndo();
        state.eraseChanged = true;
      }
      const removeSet = new Set(toRemove);
      state.items = state.items.filter((it) => !removeSet.has(it.id));
      renderSvgStrokes();
    }
  }

  // ---------------- UI Events, Popovers & Mini Selection Bar ----------------
  function bindUIEvents() {
    toolbarEl.addEventListener('pointerdown', (e) => {
      if (e.target.closest('[data-action="drag-bar"]')) {
        e.preventDefault();
        const r = toolbarEl.getBoundingClientRect();
        state.toolbarDrag = {
          startX: e.clientX,
          startY: e.clientY,
          origLeft: r.left,
          origTop: r.top,
          width: r.width,
          height: r.height
        };
      }
    });

    toolbarEl.addEventListener('click', (e) => {
      const toolBtn = e.target.closest('[data-tool]');
      if (toolBtn) {
        const tool = toolBtn.dataset.tool;
        const hasPop = ['highlight', 'underline', 'strikethrough', 'marker', 'pen', 'shape', 'text', 'note'].includes(tool);
        if (state.activeTool === tool && hasPop) {
          togglePopover(tool, toolBtn);
        } else {
          setTool(tool);
          if (hasPop && state.openPopover) {
            togglePopover(tool, toolBtn);
          } else {
            closePopover();
          }
        }
        return;
      }

      const actBtn = e.target.closest('[data-action]');
      if (!actBtn) return;
      const act = actBtn.dataset.action;

      if (act === 'undo') doUndo();
      else if (act === 'redo') doRedo();
      else if (act === 'sidebar') {
        state.sidebarVisible = !state.sidebarVisible;
        sidebarEl.classList.toggle('visible', state.sidebarVisible);
        if (state.sidebarVisible) renderSidebar();
        updateToolbarActiveStates();
      } else if (act === 'toggle-eye') {
        state.overlayVisible = !state.overlayVisible;
        applyOverlayVisibility();
        showToast(state.overlayVisible ? 'Annotations visible' : 'Annotations hidden');
      } else if (act === 'shot-menu') {
        togglePopover('shot', actBtn);
      } else if (act === 'more-menu') {
        togglePopover('more', actBtn);
      } else if (act === 'close-bar') {
        setToolbarVisible(false);
        showToast('Toolbar hidden — edits saved (Alt+A to reopen)');
      }
    });

    // Mini selection bar
    miniBarEl.addEventListener('mousedown', (e) => e.preventDefault());
    miniBarEl.addEventListener('click', (e) => {
      const dot = e.target.closest('[data-mhl]');
      if (dot) {
        state.prefs.highlightColor = dot.dataset.mhl;
        savePrefsNow();
        createMarkupFromSelection('highlight', dot.dataset.mhl, false);
        updateToolbarActiveStates();
        return;
      }
      const btn = e.target.closest('[data-mact]');
      if (!btn) return;
      const act = btn.dataset.mact;
      if (act === 'underline') createMarkupFromSelection('underline', null, false);
      else if (act === 'strikethrough') createMarkupFromSelection('strikethrough', null, false);
      else if (act === 'comment') createMarkupFromSelection('highlight', null, true);
      else if (act === 'copy') {
        const txt = String(window.getSelection() || '');
        if (txt) {
          navigator.clipboard?.writeText(txt).then(() => showToast('Copied text')).catch(() => {});
        }
        hideMiniBar();
      }
    });

    // Sidebar controls
    sidebarEl.addEventListener('click', (e) => {
      const closeBtn = e.target.closest('[data-action="sidebar"]');
      if (closeBtn) {
        state.sidebarVisible = false;
        sidebarEl.classList.remove('visible');
        updateToolbarActiveStates();
        return;
      }
      const fbtn = e.target.closest('[data-filter]');
      if (fbtn) {
        state.filter = fbtn.dataset.filter;
        sidebarEl.querySelectorAll('[data-filter]').forEach((b) =>
          b.classList.toggle('active', b.dataset.filter === state.filter)
        );
        renderSidebar();
        return;
      }
      const delBtn = e.target.closest('[data-del-id]');
      if (delBtn) {
        e.stopPropagation();
        deleteItem(delBtn.dataset.delId);
        return;
      }
      const card = e.target.closest('[data-jump-id]');
      if (card) {
        jumpToAnnotation(card.dataset.jumpId);
        return;
      }
      const act = e.target.closest('[data-action]')?.dataset.action;
      if (act === 'export-pdf') exportNotes('pdf');
      else if (act === 'export-html') exportNotes('html');
      else if (act === 'export-md') exportNotes('markdown');
      else if (act === 'export-json') exportNotes('json');
      else if (act === 'import-json') {
        sidebarEl.querySelector('#ei-import-input').click();
      }
    });

    sidebarEl.querySelector('#ei-sb-search').addEventListener('input', (e) => {
      state.search = e.target.value;
      renderSidebar();
    });

    sidebarEl.querySelector('#ei-import-input').addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(String(reader.result));
          const incoming = Array.isArray(parsed) ? parsed : parsed.items;
          if (!Array.isArray(incoming)) throw new Error('Invalid format');
          pushUndo();
          state.items = incoming;
          renderAll();
          scheduleSave();
          showToast(`Imported ${incoming.length} annotations`);
        } catch (_) {
          showToast('Could not import JSON file');
        }
      };
      reader.readAsText(file);
      e.target.value = '';
    });

    // Modal close
    modalEl.addEventListener('click', (e) => {
      if (e.target === modalEl || e.target.closest('[data-action="close-modal"]')) {
        modalEl.classList.remove('visible');
      }
    });

    // Close popover/comment on outside click
    document.addEventListener('pointerdown', (e) => {
      const path = typeof e.composedPath === 'function' ? e.composedPath() : [e.target];
      const inUI = path.includes(uiHost);
      if (!inUI) {
        closePopover();
        if (!e.target.closest || !e.target.closest('mark.edgeink-markup')) {
          closeCommentPopover();
        }
      }
    }, true);

    // Light-DOM click handler for text highlights / underlines / strikethroughs
    document.addEventListener('click', (e) => {
      const mark = e.target.closest && e.target.closest('mark.edgeink-markup');
      if (!mark || !state.overlayVisible) return;
      const id = mark.dataset.edgeinkId;
      if (!id) return;

      if (state.toolbarVisible || state.activeTool === 'eraser') {
        if (mark.closest('a')) e.preventDefault();
      }

      if (state.activeTool === 'eraser') {
        e.stopPropagation();
        deleteItem(id);
        return;
      }

      if (state.toolbarVisible || (state.activeTool === 'select' && !mark.closest('a'))) {
        // Ignore if user is dragging a fresh selection
        const sel = window.getSelection();
        if (sel && !sel.isCollapsed) return;
        e.stopPropagation();
        openCommentPopover(id, mark);
      }
    }, true);

    // Selection end -> instant highlight or floating mini toolbar
    document.addEventListener('mouseup', (e) => {
      const path = typeof e.composedPath === 'function' ? e.composedPath() : [e.target];
      if (path.includes(uiHost) || path.includes(canvasHost)) return;
      setTimeout(() => {
        const sel = window.getSelection();
        if (!sel || sel.isCollapsed || !String(sel).trim()) {
          hideMiniBar();
          return;
        }
        const range = sel.getRangeAt(0);
        if (S.isEdgeInkNode(range.startContainer) || S.isEdgeInkNode(range.endContainer)) return;

        // If user is explicitly on highlight / underline / strikethrough tool, apply immediately!
        if (state.toolbarVisible && ['highlight', 'underline', 'strikethrough'].includes(state.activeTool)) {
          createMarkupFromSelection(state.activeTool, null, false);
          return;
        }

        // Otherwise show Edge-style mini selection bar if toolbar is open
        if (state.toolbarVisible && state.activeTool === 'select') {
          showMiniBarForRange(range);
        }
      }, 10);
    });

    document.addEventListener('selectionchange', () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) hideMiniBar();
    });

    // Keyboard shortcuts when toolbar is active
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (modalEl.classList.contains('visible')) {
          modalEl.classList.remove('visible');
          return;
        }
        if (popoverEl.classList.contains('visible')) {
          closePopover();
          return;
        }
        if (commentPopEl.classList.contains('visible')) {
          closeCommentPopover();
          return;
        }
        if (state.toolbarVisible && state.activeTool !== 'select') {
          setTool('select');
          return;
        }
        chrome.runtime.sendMessage({ type: 'EDGEINK_CANCEL_CAPTURE' }).catch(() => {});
        return;
      }

      if (!state.toolbarVisible) return;
      if (isEditableTarget(e)) return;

      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) doRedo();
        else doUndo();
        return;
      }
      if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        doRedo();
        return;
      }
      if (mod || e.altKey) return;

      const map = {
        v: 'select',
        h: 'highlight',
        u: 'underline',
        s: 'strikethrough',
        m: 'marker',
        p: 'pen',
        r: 'shape',
        t: 'text',
        n: 'note',
        e: 'eraser'
      };
      const k = e.key.toLowerCase();
      if (map[k]) {
        e.preventDefault();
        setTool(map[k]);
        closePopover();
      }
    });
  }

  function setTool(tool) {
    state.activeTool = tool;
    document.documentElement.classList.toggle('edgeink-tool-eraser', tool === 'eraser');
    if (svgEl) {
      svgEl.classList.remove('active-draw', 'active-marker', 'active-eraser', 'active-place', 'active-note');
      if (tool === 'pen' || tool === 'shape') svgEl.classList.add('active-draw');
      else if (tool === 'marker') svgEl.classList.add('active-marker');
      else if (tool === 'eraser') svgEl.classList.add('active-eraser');
      else if (tool === 'text') svgEl.classList.add('active-place');
      else if (tool === 'note') svgEl.classList.add('active-note');
    }
    if (tool !== 'select') hideMiniBar();
    updateToolbarActiveStates();
  }

  function updateToolbarActiveStates() {
    if (!toolbarEl) return;
    toolbarEl.querySelectorAll('[data-tool]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tool === state.activeTool);
    });
    const undoBtn = toolbarEl.querySelector('[data-action="undo"]');
    const redoBtn = toolbarEl.querySelector('[data-action="redo"]');
    if (undoBtn) undoBtn.disabled = state.undoStack.length === 0;
    if (redoBtn) redoBtn.disabled = state.redoStack.length === 0;

    const sbBtn = toolbarEl.querySelector('[data-action="sidebar"]');
    if (sbBtn) sbBtn.classList.toggle('active', state.sidebarVisible);

    const eyeBtn = toolbarEl.querySelector('[data-action="toggle-eye"]');
    if (eyeBtn) eyeBtn.innerHTML = state.overlayVisible ? ICONS.eye : ICONS.eyeOff;

    const badge = uiShadow.getElementById('ei-count-badge');
    const sbBadge = uiShadow.getElementById('ei-sb-badge');
    const cnt = state.items.length;
    if (badge) {
      badge.textContent = cnt > 99 ? '99+' : String(cnt);
      badge.style.display = cnt > 0 ? 'inline-flex' : 'none';
    }
    if (sbBadge) sbBadge.textContent = String(cnt);

    // Update color indicator bars under buttons
    const cbar = (k, c) => {
      const el = toolbarEl.querySelector(`[data-cbar="${k}"]`);
      if (el) el.style.background = c;
    };
    cbar('highlight', state.prefs.highlightColor);
    cbar('underline', state.prefs.underlineColor);
    cbar('strike', state.prefs.strikeColor);
    cbar('marker', state.prefs.markerColor);
    cbar('pen', state.prefs.penColor);
    cbar('shape', state.prefs.shapeColor);
  }

  function showMiniBarForRange(range) {
    const rect = range.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) return;
    miniBarEl.classList.add('visible');
    const br = miniBarEl.getBoundingClientRect();
    let top = rect.top - br.height - 10;
    if (top < 64) top = rect.bottom + 10;
    let left = rect.left + rect.width / 2 - br.width / 2;
    left = Math.max(8, Math.min(window.innerWidth - br.width - 8, left));
    miniBarEl.style.top = `${top}px`;
    miniBarEl.style.left = `${left}px`;
  }

  function hideMiniBar() {
    if (miniBarEl) miniBarEl.classList.remove('visible');
  }

  // ---------------- Tool Options Popover ----------------
  function closePopover() {
    state.openPopover = null;
    state.clearArmed = false;
    if (popoverEl) popoverEl.classList.remove('visible');
  }

  function togglePopover(kind, anchorBtn) {
    if (state.openPopover === kind) {
      closePopover();
      return;
    }
    state.openPopover = kind;
    state.clearArmed = false;
    popoverEl.innerHTML = buildPopoverHTML(kind);
    popoverEl.classList.add('visible');
    bindPopoverControls(kind);

    const ar = anchorBtn.getBoundingClientRect();
    const pr = popoverEl.getBoundingClientRect();
    let left = ar.left + ar.width / 2 - pr.width / 2;
    left = Math.max(8, Math.min(window.innerWidth - pr.width - 8, left));
    let top = ar.bottom + 8;
    if (top + pr.height > window.innerHeight - 8) {
      top = Math.max(8, ar.top - pr.height - 8);
    }
    popoverEl.style.left = `${left}px`;
    popoverEl.style.top = `${top}px`;
  }

  function swatchHTML(colors, current, attr) {
    return (
      colors
        .map(
          (c) =>
            `<button class="ei-swatch ${current.toLowerCase() === c.toLowerCase() ? 'active' : ''}" data-${attr}="${c}" style="background:${c}"></button>`
        )
        .join('') +
      `<input class="ei-color-input" type="color" data-${attr}-custom value="${current}" title="Custom color" />`
    );
  }

  function buildPopoverHTML(kind) {
    const p = state.prefs;
    if (kind === 'highlight' || kind === 'underline' || kind === 'strikethrough') {
      const key = kind === 'highlight' ? 'highlightColor' : kind === 'underline' ? 'underlineColor' : 'strikeColor';
      const label = kind === 'highlight' ? 'Text Highlight Color' : kind === 'underline' ? 'Underline Color' : 'Strikethrough Color';
      return `
        <div>
          <div class="ei-pop-label">${label}</div>
          <div class="ei-swatches">${swatchHTML(HIGHLIGHT_COLORS.concat(['#ef4444', '#2563eb', '#9333ea']), p[key], 'color')}</div>
        </div>
        <div style="font-size:11px;color:var(--muted);">Select any text on the page to apply instantly. Click a highlight to add a comment or remove it.</div>
      `;
    }
    if (kind === 'marker') {
      return `
        <div>
          <div class="ei-pop-label">Highlighter Marker Color</div>
          <div class="ei-swatches">${swatchHTML(HIGHLIGHT_COLORS, p.markerColor, 'color')}</div>
        </div>
        <div>
          <div class="ei-pop-label">Tip Width</div>
          <div class="ei-slider-row">
            <input type="range" min="8" max="48" value="${p.markerSize}" data-slider="markerSize" />
            <span class="ei-slider-val" data-val="markerSize">${p.markerSize}px</span>
          </div>
        </div>
      `;
    }
    if (kind === 'pen') {
      return `
        <div>
          <div class="ei-pop-label">Ink Pen Color</div>
          <div class="ei-swatches">${swatchHTML(PEN_COLORS, p.penColor, 'color')}</div>
        </div>
        <div>
          <div class="ei-pop-label">Stroke Thickness</div>
          <div class="ei-slider-row">
            <input type="range" min="1" max="20" value="${p.penSize}" data-slider="penSize" />
            <span class="ei-slider-val" data-val="penSize">${p.penSize}px</span>
          </div>
        </div>
      `;
    }
    if (kind === 'shape') {
      const shapes = [
        ['arrow', ICONS.arrow, 'Arrow'],
        ['line', ICONS.line, 'Line'],
        ['rect', ICONS.rect, 'Box'],
        ['ellipse', ICONS.ellipse, 'Oval']
      ];
      return `
        <div>
          <div class="ei-pop-label">Shape</div>
          <div class="ei-chip-row">
            ${shapes.map(([id, icon, nm]) => `<button class="ei-chip ${p.shapeKind === id ? 'active' : ''}" data-shape="${id}">${icon}${nm}</button>`).join('')}
          </div>
        </div>
        <div>
          <div class="ei-pop-label">Stroke Color</div>
          <div class="ei-swatches">${swatchHTML(PEN_COLORS, p.shapeColor, 'color')}</div>
        </div>
        <div>
          <div class="ei-pop-label">Line Width</div>
          <div class="ei-slider-row">
            <input type="range" min="1" max="14" value="${p.shapeSize}" data-slider="shapeSize" />
            <span class="ei-slider-val" data-val="shapeSize">${p.shapeSize}px</span>
          </div>
        </div>
        <button class="ei-chip ${p.shapeFill !== 'none' ? 'active' : ''}" data-toggle-fill>
          ${p.shapeFill !== 'none' ? '✓ Translucent Fill On' : 'Outline Only (Click to Fill)'}
        </button>
      `;
    }
    if (kind === 'text') {
      return `
        <div>
          <div class="ei-pop-label">Text Color</div>
          <div class="ei-swatches">${swatchHTML(PEN_COLORS, p.textColor, 'color')}</div>
        </div>
        <div>
          <div class="ei-pop-label">Default Font Size</div>
          <div class="ei-slider-row">
            <input type="range" min="11" max="42" value="${p.textSize}" data-slider="textSize" />
            <span class="ei-slider-val" data-val="textSize">${p.textSize}px</span>
          </div>
        </div>
        <div class="ei-chip-row">
          <button class="ei-chip ${p.textBold ? 'active' : ''}" data-toggle-bold><b>B</b> Bold</button>
          <button class="ei-chip ${p.textBg === 'card' ? 'active' : ''}" data-toggle-bg>Card BG</button>
        </div>
      `;
    }
    if (kind === 'note') {
      return `
        <div>
          <div class="ei-pop-label">Sticky Note Color</div>
          <div class="ei-swatches">${swatchHTML(NOTE_COLORS, p.noteColor, 'color')}</div>
        </div>
        <div style="font-size:11px;color:var(--muted);">Click anywhere on the page to drop a note pin. Click a pin anytime to expand or collapse it.</div>
      `;
    }
    if (kind === 'shot') {
      return `
        <div class="ei-pop-label" style="padding:0 8px;">Screenshot with All Edits</div>
        <button class="ei-menu-item" data-shot="full">
          ${ICONS.camera}
          <div>
            <div>Full Scrolling Page</div>
            <div class="ei-menu-sub">Captures top to bottom, seamlessly stitched</div>
          </div>
        </button>
        <button class="ei-menu-item" data-shot="full-expanded">
          ${ICONS.note}
          <div>
            <div>Full Page (Expand All Notes)</div>
            <div class="ei-menu-sub">Shows every sticky note card open in shot</div>
          </div>
        </button>
        <button class="ei-menu-item" data-shot="visible">
          ${ICONS.rect}
          <div>
            <div>Visible Area Only</div>
            <div class="ei-menu-sub">Instant snapshot of current viewport</div>
          </div>
        </button>
      `;
    }
    if (kind === 'more') {
      return `
        <button class="ei-menu-item" data-more="theme">${state.prefs.theme === 'dark' ? '☀️ Switch to Light Toolbar' : '🌙 Switch to Dark Toolbar'}</button>
        <button class="ei-menu-item" data-more="reset-pos">⌖ Center Toolbar Position</button>
        <button class="ei-menu-item" data-more="export-pdf">${ICONS.download} Download PDF (Exact Format)</button>
        <button class="ei-menu-item" data-more="export-html">${ICONS.download} Download HTML Report</button>
        <button class="ei-menu-item" data-more="export-md">${ICONS.download} Export Notes (.md)</button>
        <button class="ei-menu-item" data-more="export-json">${ICONS.download} Export Page Backup (.json)</button>
        <button class="ei-menu-item" data-more="export-db">${ICONS.download} Backup Entire Local DB</button>
        <button class="ei-menu-item" data-more="shortcuts">⌨ Keyboard Shortcuts</button>
        <div style="height:1px;background:var(--border);margin:2px 0;"></div>
        <button class="ei-menu-item danger" data-more="clear">${ICONS.trash} Clear All Edits on Page</button>
      `;
    }
    return '';
  }

  function bindPopoverControls(kind) {
    const colorKeyMap = {
      highlight: 'highlightColor',
      underline: 'underlineColor',
      strikethrough: 'strikeColor',
      marker: 'markerColor',
      pen: 'penColor',
      shape: 'shapeColor',
      text: 'textColor',
      note: 'noteColor'
    };
    const ck = colorKeyMap[kind];
    if (ck) {
      popoverEl.querySelectorAll('[data-color]').forEach((sw) => {
        sw.addEventListener('click', () => {
          state.prefs[ck] = sw.dataset.color;
          savePrefsNow();
          popoverEl.querySelectorAll('[data-color]').forEach((b) =>
            b.classList.toggle('active', b.dataset.color.toLowerCase() === state.prefs[ck].toLowerCase())
          );
          updateToolbarActiveStates();
        });
      });
      const custom = popoverEl.querySelector('[data-color-custom]');
      if (custom) {
        custom.addEventListener('input', () => {
          state.prefs[ck] = custom.value;
          savePrefsNow();
          updateToolbarActiveStates();
        });
      }
    }

    popoverEl.querySelectorAll('[data-slider]').forEach((sl) => {
      sl.addEventListener('input', () => {
        const k = sl.dataset.slider;
        state.prefs[k] = Number(sl.value);
        const val = popoverEl.querySelector(`[data-val="${k}"]`);
        if (val) val.textContent = `${sl.value}px`;
        savePrefsNow();
      });
    });

    popoverEl.querySelectorAll('[data-shape]').forEach((b) => {
      b.addEventListener('click', () => {
        state.prefs.shapeKind = b.dataset.shape;
        savePrefsNow();
        popoverEl.querySelectorAll('[data-shape]').forEach((x) =>
          x.classList.toggle('active', x.dataset.shape === state.prefs.shapeKind)
        );
      });
    });

    const fillBtn = popoverEl.querySelector('[data-toggle-fill]');
    if (fillBtn) {
      fillBtn.addEventListener('click', () => {
        state.prefs.shapeFill = state.prefs.shapeFill === 'none' ? 'tinted' : 'none';
        savePrefsNow();
        fillBtn.classList.toggle('active', state.prefs.shapeFill !== 'none');
        fillBtn.textContent = state.prefs.shapeFill !== 'none' ? '✓ Translucent Fill On' : 'Outline Only (Click to Fill)';
      });
    }

    const boldBtn = popoverEl.querySelector('[data-toggle-bold]');
    if (boldBtn) {
      boldBtn.addEventListener('click', () => {
        state.prefs.textBold = !state.prefs.textBold;
        savePrefsNow();
        boldBtn.classList.toggle('active', state.prefs.textBold);
      });
    }

    const bgBtn = popoverEl.querySelector('[data-toggle-bg]');
    if (bgBtn) {
      bgBtn.addEventListener('click', () => {
        state.prefs.textBg = state.prefs.textBg === 'card' ? 'transparent' : 'card';
        savePrefsNow();
        bgBtn.classList.toggle('active', state.prefs.textBg === 'card');
      });
    }

    popoverEl.querySelectorAll('[data-shot]').forEach((b) => {
      b.addEventListener('click', () => {
        const mode = b.dataset.shot;
        closePopover();
        if (mode === 'full') triggerCapture('full', false);
        else if (mode === 'full-expanded') triggerCapture('full', true);
        else triggerCapture('visible', false);
      });
    });

    popoverEl.querySelectorAll('[data-more]').forEach((b) => {
      b.addEventListener('click', () => {
        const m = b.dataset.more;
        if (m === 'theme') {
          state.prefs.theme = state.prefs.theme === 'dark' ? 'light' : 'dark';
          applyTheme();
          savePrefsNow();
          closePopover();
        } else if (m === 'reset-pos') {
          toolbarEl.classList.remove('positioned');
          toolbarEl.style.left = '';
          toolbarEl.style.top = '';
          state.toolbarPos = null;
          closePopover();
        } else if (m === 'export-pdf') {
          closePopover();
          exportNotes('pdf');
        } else if (m === 'export-html') {
          closePopover();
          exportNotes('html');
        } else if (m === 'export-md') {
          closePopover();
          exportNotes('markdown');
        } else if (m === 'export-json') {
          closePopover();
          exportNotes('json');
        } else if (m === 'export-db') {
          closePopover();
          exportFullDatabase();
        } else if (m === 'shortcuts') {
          closePopover();
          modalEl.classList.add('visible');
        } else if (m === 'clear') {
          if (!state.clearArmed) {
            state.clearArmed = true;
            b.innerHTML = `${ICONS.trash} Click again to confirm clear`;
            b.style.background = 'rgba(220,38,38,0.12)';
          } else {
            clearAllItems();
            closePopover();
          }
        }
      });
    });
  }

  // ---------------- Highlight Comment Popover ----------------
  function openCommentPopover(id, markEl) {
    const item = state.items.find((x) => x.id === id);
    if (!item) return;
    const anchor = markEl || document.querySelector(`mark.edgeink-markup[data-edgeink-id="${id}"]`);
    if (!anchor) return;
    state.activeHighlightId = id;

    commentPopEl.innerHTML = `
      <div class="ei-cpop-head">
        <div class="ei-swatches" style="gap:5px;">
          ${HIGHLIGHT_COLORS.map(
            (c) => `<button class="ei-mdot" data-ccolor="${c}" style="background:${c};${item.color.toLowerCase() === c ? 'outline:2px solid var(--accent);' : ''}"></button>`
          ).join('')}
        </div>
        <div style="display:flex;gap:3px;">
          <button class="ei-mbtn ${item.type === 'highlight' ? 'active' : ''}" data-ctype="highlight" title="Highlight">${ICONS.highlight}</button>
          <button class="ei-mbtn ${item.type === 'underline' ? 'active' : ''}" data-ctype="underline" title="Underline">${ICONS.underline}</button>
          <button class="ei-mbtn ${item.type === 'strikethrough' ? 'active' : ''}" data-ctype="strikethrough" title="Strikethrough">${ICONS.strikethrough}</button>
        </div>
      </div>
      <textarea class="ei-cpop-textarea" id="ei-cpop-ta" placeholder="Add a note / comment about this text...">${escapeHtml(item.comment || '')}</textarea>
      <div class="ei-cpop-foot">
        <button class="ei-action-btn ghost" data-cact="delete">Delete</button>
        <button class="ei-action-btn" data-cact="save">Save Note</button>
      </div>
    `;

    commentPopEl.classList.add('visible');
    const r = anchor.getBoundingClientRect();
    const pr = commentPopEl.getBoundingClientRect();
    let left = r.left + r.width / 2 - pr.width / 2;
    left = Math.max(8, Math.min(window.innerWidth - pr.width - 8, left));
    let top = r.bottom + 8;
    if (top + pr.height > window.innerHeight - 8) top = Math.max(8, r.top - pr.height - 8);
    commentPopEl.style.left = `${left}px`;
    commentPopEl.style.top = `${top}px`;

    const ta = commentPopEl.querySelector('#ei-cpop-ta');
    setTimeout(() => ta && ta.focus(), 10);

    commentPopEl.querySelectorAll('[data-ccolor]').forEach((b) => {
      b.addEventListener('click', () => {
        pushUndo();
        item.color = b.dataset.ccolor;
        item.updatedAt = Date.now();
        updateMarkupVisual(item);
        scheduleSave();
        renderSidebar();
        openCommentPopover(id, anchor);
      });
    });
    commentPopEl.querySelectorAll('[data-ctype]').forEach((b) => {
      b.addEventListener('click', () => {
        pushUndo();
        item.type = b.dataset.ctype;
        item.updatedAt = Date.now();
        updateMarkupVisual(item);
        scheduleSave();
        renderSidebar();
        openCommentPopover(id, anchor);
      });
    });
    commentPopEl.querySelector('[data-cact="delete"]').addEventListener('click', () => deleteItem(id));
    commentPopEl.querySelector('[data-cact="save"]').addEventListener('click', () => {
      pushUndo();
      item.comment = ta.value;
      item.updatedAt = Date.now();
      updateMarkupVisual(item);
      scheduleSave();
      renderSidebar();
      closeCommentPopover();
      showToast(item.comment.trim() ? 'Comment saved' : 'Comment cleared');
    });
    ta.addEventListener('keydown', (ev) => {
      if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') {
        commentPopEl.querySelector('[data-cact="save"]').click();
      }
    });
  }

  function closeCommentPopover() {
    state.activeHighlightId = null;
    if (commentPopEl) commentPopEl.classList.remove('visible');
  }

  // ---------------- Notes Sidebar ----------------
  function renderSidebar() {
    if (!sidebarEl) return;
    const listEl = sidebarEl.querySelector('#ei-sb-list');
    if (!listEl) return;

    const q = (state.search || '').trim().toLowerCase();
    const sorted = [...state.items].sort((a, b) => getItemVerticalY(a) - getItemVerticalY(b));

    const filtered = sorted.filter((item) => {
      if (state.filter === 'markup' && !['highlight', 'underline', 'strikethrough'].includes(item.type)) return false;
      if (state.filter === 'note' && item.type !== 'note') return false;
      if (state.filter === 'text' && item.type !== 'text') return false;
      if (state.filter === 'draw' && !['pen', 'marker', 'shape'].includes(item.type)) return false;
      if (q) {
        const hay = `${item.exact || ''} ${item.comment || ''} ${item.text || ''} ${item.type} ${item.shape || ''}`.toLowerCase();
        return hay.includes(q);
      }
      return true;
    });

    if (filtered.length === 0) {
      listEl.innerHTML = `<div class="ei-sb-empty">${
        state.items.length === 0
          ? 'No edits on this page yet.<br/>Select text to highlight, draw with ink, or drop sticky notes!'
          : 'No matching annotations found.'
      }</div>`;
      return;
    }

    const labels = {
      highlight: 'Highlight',
      underline: 'Underline',
      strikethrough: 'Strike',
      note: 'Sticky Note',
      text: 'Text Box',
      pen: 'Ink Stroke',
      marker: 'Marker Stroke',
      shape: 'Shape'
    };

    listEl.innerHTML = filtered
      .map((item) => {
        const borderCol = item.color || '#2563eb';
        const label = item.type === 'shape' ? `Shape (${item.shape})` : labels[item.type] || item.type;
        let body = '';
        if (item.type === 'highlight' || item.type === 'underline' || item.type === 'strikethrough') {
          body = `<div class="ei-sb-item-text">“${escapeHtml(item.exact)}”</div>`;
          if (item.comment && item.comment.trim()) {
            body += `<div class="ei-sb-item-comment">${escapeHtml(item.comment)}</div>`;
          }
        } else if (item.type === 'note' || item.type === 'text') {
          body = `<div class="ei-sb-item-text">${escapeHtml(item.text || '(empty)')}</div>`;
        } else {
          body = `<div class="ei-sb-item-text" style="color:var(--muted);">At y=${Math.round(getItemVerticalY(item))}px</div>`;
        }
        return `
          <div class="ei-sb-item" data-jump-id="${item.id}" style="border-left-color:${borderCol};">
            <div class="ei-sb-item-top">
              <span>${label}</span>
              <button class="ei-sb-del" data-del-id="${item.id}" title="Delete">${ICONS.trash}</button>
            </div>
            ${body}
          </div>
        `;
      })
      .join('');
  }

  function jumpToAnnotation(id) {
    const item = state.items.find((x) => x.id === id);
    if (!item) return;

    if (item.type === 'highlight' || item.type === 'underline' || item.type === 'strikethrough') {
      const mark = document.querySelector(`mark.edgeink-markup[data-edgeink-id="${id}"]`);
      if (mark) {
        mark.scrollIntoView({ behavior: 'smooth', block: 'center' });
        document.querySelectorAll(`mark.edgeink-markup[data-edgeink-id="${id}"]`).forEach((m) => {
          m.classList.remove('edgeink-pulse');
          void m.offsetWidth;
          m.classList.add('edgeink-pulse');
        });
      }
      return;
    }

    if (item.type === 'note' || item.type === 'text') {
      if (item.type === 'note' && item.collapsed) {
        item.collapsed = false;
        renderObjects();
        scheduleSave();
      }
      const el = objectsLayer.querySelector(`[data-id="${id}"]`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.classList.remove('ei-pulse');
        void el.offsetWidth;
        el.classList.add('ei-pulse');
      }
      return;
    }

    const y = getItemVerticalY(item);
    const sc = state.scrollInfo;
    if (sc && !sc.isDocument && sc.el && sc.el.isConnected) {
      sc.el.scrollTo({ top: Math.max(0, y - sc.el.clientHeight * 0.35), behavior: 'smooth' });
    } else {
      window.scrollTo({ top: Math.max(0, y - window.innerHeight * 0.35), behavior: 'smooth' });
    }
  }

  // ---------------- Export / Clear ----------------
  function safeFileSlug() {
    return (document.title || 'webpage')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 48) || 'webpage';
  }

  function triggerBlobDownload(content, mime, filename) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error || new Error('Failed to encode file'));
      reader.readAsDataURL(blob);
    });
  }

  async function downloadViaExtension(blob, filename, kind) {
    try {
      const dataUrl = await blobToDataUrl(blob);
      const res = await new Promise((resolve) => {
        chrome.runtime.sendMessage(
          {
            type: 'EDGEINK_DOWNLOAD_DATAURL',
            dataUrl,
            filename,
            saveAs: !!(state.prefs && state.prefs.saveAsPrompt),
            title: document.title || filename,
            kind: kind || 'export'
          },
          (r) => resolve(chrome.runtime.lastError ? null : r)
        );
      });
      if (res && res.ok) {
        return { ok: true, filename: res.filename || filename };
      }
    } catch (_) {}
    // Fallback blob download
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2500);
    return { ok: true, filename };
  }

  async function exportFullDatabase() {
    try {
      const res = await new Promise((resolve) => {
        chrome.runtime.sendMessage({ type: 'EDGEINK_DB_EXPORT_ALL' }, (r) => {
          resolve(chrome.runtime.lastError ? null : r);
        });
      });
      if (!res || !res.ok || !res.data) {
        showToast('Could not read local database');
        return;
      }
      const json = JSON.stringify(res.data, null, 2);
      const blob = new Blob([json], { type: 'application/json' });
      const dl = await downloadViaExtension(blob, `edgeink-local-db-backup.json`, 'backup');
      showToast(`Backed up ${res.data.pageCount} page(s) to ${dl.filename}`, 3600);
    } catch (err) {
      showToast('DB backup failed: ' + (err.message || err), 3500);
    }
  }

  async function exportNotes(format) {
    if (!state.items.length) {
      showToast('Nothing to export yet');
      return;
    }
    const slug = safeFileSlug();
    const sorted = [...state.items].sort((a, b) => getItemVerticalY(a) - getItemVerticalY(b));

    if (format === 'pdf') {
      if (!window.EdgeInkAnnotationsPDF) {
        showToast('PDF exporter not loaded yet — reload the page and try again.', 3500);
        return;
      }
      try {
        showToast('Building exact-format PDF...');
        const { blob, pageCount } = window.EdgeInkAnnotationsPDF.buildAnnotatedPdfBlob({
          title: document.title || 'Annotated Webpage',
          url: location.href,
          items: sorted
        });
        const dl = await downloadViaExtension(blob, `${slug}-annotations.pdf`, 'pdf');
        showToast(`Saved ${pageCount}-page PDF → ${dl.filename}`, 4000);
      } catch (err) {
        showToast('PDF export failed: ' + (err.message || err), 3500);
      }
      return;
    }

    if (format === 'html') {
      if (!window.EdgeInkAnnotationsPDF) {
        showToast('HTML exporter not loaded yet — reload the page and try again.', 3500);
        return;
      }
      try {
        const html = window.EdgeInkAnnotationsPDF.buildAnnotatedHtmlReport({
          title: document.title || 'Annotated Webpage',
          url: location.href,
          items: sorted
        });
        const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
        const dl = await downloadViaExtension(blob, `${slug}-annotations.html`, 'html');
        showToast(`Saved HTML report → ${dl.filename}`, 4000);
      } catch (err) {
        showToast('HTML export failed: ' + (err.message || err), 3500);
      }
      return;
    }
    if (format === 'json') {
      const payload = JSON.stringify(
        {
          exportedBy: 'EdgeInk Web Annotator',
          exportedAt: new Date().toISOString(),
          title: document.title,
          url: S.normalizeUrl(location.href),
          items: state.items
        },
        null,
        2
      );
      triggerBlobDownload(payload, 'application/json', `${slug}-annotations.json`);
      showToast('Exported annotations JSON');
      return;
    }

    // Markdown export
    const lines = [
      `# ${document.title || 'Annotated Page'}`,
      ``,
      `- **URL:** ${location.href}`,
      `- **Exported:** ${new Date().toLocaleString()}`,
      `- **Total edits:** ${state.items.length}`,
      ``
    ];
    for (const item of sorted) {
      if (item.type === 'highlight' || item.type === 'underline' || item.type === 'strikethrough') {
        const tag = item.type === 'highlight' ? 'Highlight' : item.type === 'underline' ? 'Underline' : 'Strikethrough';
        lines.push(`> ${item.exact.replace(/\n+/g, '\n> ')}`);
        lines.push(`— *${tag}*${item.comment ? ` — ${item.comment}` : ''}`);
        lines.push('');
      } else if (item.type === 'note') {
        lines.push(`### Sticky Note`);
        lines.push(item.text || '*(empty)*');
        lines.push('');
      } else if (item.type === 'text') {
        lines.push(`### Text Annotation`);
        lines.push(item.text || '*(empty)*');
        lines.push('');
      }
    }
    triggerBlobDownload(lines.join('\n'), 'text/markdown;charset=utf-8', `${slug}-notes.md`);
    showToast('Exported Markdown notes');
  }

  function clearAllItems() {
    if (!state.items.length) return;
    pushUndo();
    state.items = [];
    closeCommentPopover();
    renderAll();
    scheduleSave();
    showToast('Cleared all annotations (Ctrl+Z to undo)');
  }

  function setToolbarVisible(show, tool) {
    state.toolbarVisible = !!show;
    toolbarEl.classList.toggle('visible', state.toolbarVisible);
    if (tool) setTool(tool);
    if (!state.toolbarVisible) {
      closePopover();
      hideMiniBar();
      closeCommentPopover();
      state.sidebarVisible = false;
      sidebarEl.classList.remove('visible');
      setTool('select');
    } else {
      syncOverlaySize();
      updateToolbarActiveStates();
    }
  }

  function getStats() {
    const counts = {
      highlight: 0,
      underline: 0,
      strikethrough: 0,
      marker: 0,
      pen: 0,
      shape: 0,
      text: 0,
      note: 0,
      total: state.items.length
    };
    for (const it of state.items) {
      if (counts[it.type] !== undefined) counts[it.type] += 1;
    }
    return {
      ok: true,
      counts,
      visible: state.toolbarVisible,
      overlayVisible: state.overlayVisible,
      url: S.normalizeUrl(location.href),
      title: document.title || ''
    };
  }

  // ---------------- Capture Trigger & Hooks ----------------
  function triggerCapture(mode, expandNotes) {
    chrome.runtime.sendMessage(
      {
        type: 'EDGEINK_START_CAPTURE',
        mode,
        expandNotes: !!expandNotes
      },
      (res) => {
        if (chrome.runtime.lastError) {
          showToast('Screenshot error: ' + chrome.runtime.lastError.message, 3500);
          return;
        }
        if (res && !res.ok && !res.cancelled) {
          showToast(res.error || 'Screenshot failed', 3500);
        }
      }
    );
  }

  const captureHooks = {
    beforeCapture({ expandNotes }) {
      state.savedToolbarVis = state.toolbarVisible;
      state.savedSidebarVis = state.sidebarVisible;
      closePopover();
      hideMiniBar();
      closeCommentPopover();
      // Hide entire UI host so zero toolbar/sidebar leaks into screenshot
      if (uiHost) uiHost.style.display = 'none';
      // Keep annotations visible during screenshot
      if (!state.overlayVisible) {
        document.documentElement.classList.remove('edgeink-hidden');
        const wrap = canvasShadow && canvasShadow.getElementById('ei-wrap');
        if (wrap) wrap.classList.remove('ei-hidden');
      }
      const wrap = canvasShadow && canvasShadow.getElementById('ei-wrap');
      if (wrap) wrap.classList.add('ei-capturing');

      if (expandNotes) {
        state.savedNoteCollapse = new Map();
        let changed = false;
        for (const it of state.items) {
          if (it.type === 'note') {
            state.savedNoteCollapse.set(it.id, it.collapsed);
            if (it.collapsed) {
              it.collapsed = false;
              changed = true;
            }
          }
        }
        if (changed) renderObjects();
      }
      syncOverlaySize();
    },
    syncOverlay() {
      syncOverlaySize();
    },
    afterCapture() {
      const wrap = canvasShadow && canvasShadow.getElementById('ei-wrap');
      if (wrap) wrap.classList.remove('ei-capturing');

      if (state.savedNoteCollapse) {
        for (const it of state.items) {
          if (state.savedNoteCollapse.has(it.id)) {
            it.collapsed = state.savedNoteCollapse.get(it.id);
          }
        }
        state.savedNoteCollapse = null;
        renderObjects();
      }

      if (!state.overlayVisible) {
        applyOverlayVisibility();
      }
      if (uiHost) uiHost.style.display = '';
      if (state.savedToolbarVis) {
        toolbarEl.classList.add('visible');
        if (state.savedSidebarVis) sidebarEl.classList.add('visible');
      }
      state.savedToolbarVis = null;
      state.savedSidebarVis = null;
      syncOverlaySize();
    }
  };

  // ---------------- Runtime Message Listener ----------------
  function reportAnchorHealth() {
    const markups = state.items.filter((it) => ['highlight', 'underline', 'strikethrough'].includes(it.type));
    if (markups.length === 0) return;
    let matched = 0;
    for (const item of markups) {
      if (document.querySelector(`mark.edgeink-markup[data-edgeink-id="${item.id}"]`)) {
        matched++;
      }
    }
    const health = {
      total: markups.length,
      matched,
      missing: markups.length - matched,
      checkedAt: Date.now()
    };
    if (typeof S.saveAnchorHealth === 'function') {
      S.saveAnchorHealth(location.href, health).catch(() => {});
    }
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || !msg.type) return false;

    if (msg.type === 'EDGEINK_PING') {
      sendResponse({ ok: true, visible: state.toolbarVisible, count: state.items.length, overlayVisible: state.overlayVisible });
      return false;
    }

    if (msg.type === 'EDGEINK_CAPTURE_SNAPSHOT') {
      const snap = typeof S.captureReaderSnapshot === 'function' ? S.captureReaderSnapshot() : null;
      if (!snap) {
        sendResponse({ ok: false, error: 'Could not capture page snapshot.' });
        return false;
      }
      S.saveSnapshot(location.href, snap)
        .then((res) => {
          if (typeof reportAnchorHealth === 'function') reportAnchorHealth();
          sendResponse(res || { ok: false, error: 'Failed to save snapshot.' });
        })
        .catch((err) => sendResponse({ ok: false, error: String(err && err.message || err) }));
      return true;
    }

    if (msg.type === 'EDGEINK_TOGGLE_TOOLBAR') {
      const next = typeof msg.show === 'boolean' ? msg.show : !state.toolbarVisible;
      setToolbarVisible(next, msg.tool);
      sendResponse({ ok: true, visible: state.toolbarVisible });
      return false;
    }

    if (msg.type === 'EDGEINK_SET_TOOL') {
      if (!state.toolbarVisible) setToolbarVisible(true);
      setTool(msg.tool || 'select');
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === 'EDGEINK_SET_BRUSH') {
      const parts = [];
      if (msg.color) {
        state.prefs.penColor = msg.color;
        parts.push(`Color: ${msg.colorName || msg.color}`);
      }
      if (typeof msg.size === 'number' && !Number.isNaN(msg.size)) {
        state.prefs.penSize = msg.size;
        parts.push(`Thickness: ${msg.size} px`);
      }
      savePrefsNow();
      if (!state.toolbarVisible) setToolbarVisible(true);
      if (state.activeTool !== 'pen' && state.activeTool !== 'marker') {
        setTool('pen');
      } else {
        updateToolbarActiveStates();
      }
      if (state.openPopover === 'pen' && popoverEl && popoverEl.classList.contains('visible')) {
        popoverEl.innerHTML = buildPopoverHTML('pen');
        bindPopoverControls('pen');
      }
      showToast(`Brush ${parts.join(' · ') || 'updated'}`);
      sendResponse({ ok: true, penColor: state.prefs.penColor, penSize: state.prefs.penSize });
      return false;
    }

    if (msg.type === 'EDGEINK_TOGGLE_SIDEBAR') {
      if (!state.toolbarVisible) setToolbarVisible(true);
      state.sidebarVisible = !state.sidebarVisible;
      sidebarEl.classList.toggle('visible', state.sidebarVisible);
      if (state.sidebarVisible) renderSidebar();
      updateToolbarActiveStates();
      sendResponse({ ok: true, sidebarVisible: state.sidebarVisible });
      return false;
    }

    if (msg.type === 'EDGEINK_TOGGLE_OVERLAY') {
      state.overlayVisible = !state.overlayVisible;
      applyOverlayVisibility();
      sendResponse({ ok: true, overlayVisible: state.overlayVisible });
      return false;
    }

    if (msg.type === 'EDGEINK_HIGHLIGHT_SELECTION') {
      const item = createMarkupFromSelection('highlight', null, !!msg.openComment);
      if (item && msg.openComment && !state.toolbarVisible) {
        setToolbarVisible(true);
      }
      sendResponse({ ok: !!item });
      return false;
    }

    if (msg.type === 'EDGEINK_GET_STATS') {
      sendResponse(getStats());
      return false;
    }

    if (msg.type === 'EDGEINK_EXPORT_NOTES') {
      exportNotes(msg.format || 'markdown');
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === 'EDGEINK_EXPORT_PDF') {
      exportNotes('pdf');
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === 'EDGEINK_EXPORT_HTML') {
      exportNotes('html');
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === 'EDGEINK_CLEAR_ALL') {
      clearAllItems();
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === 'EDGEINK_PREPARE_CAPTURE') {
      const res = CB.prepareCapture({
        mode: msg.mode || 'full',
        expandNotes: !!msg.expandNotes,
        hooks: captureHooks
      });
      sendResponse(res);
      return false;
    }

    if (msg.type === 'EDGEINK_SCROLL_TO') {
      CB.scrollToY(msg.y, !!msg.isFirst).then(sendResponse);
      return true;
    }

    if (msg.type === 'EDGEINK_FINISH_CAPTURE') {
      const res = CB.finishCapture(captureHooks);
      sendResponse(res);
      return false;
    }

    return false;
  });

  // ---------------- Boot ----------------
  async function boot() {
    state.isDarkPage = S.detectDarkPage();
    state.prefs = await S.loadPrefs();
    initCanvasLayer();
    initUILayer();

    const pageData = await S.loadPageData(location.href);
    state.items = Array.isArray(pageData.items) ? pageData.items : [];
    renderAll();

    // Retry re-anchoring highlights/underlines/strikethroughs as dynamic/SPA content finishes loading
    const reanchorMissingMarkups = () => {
      let added = false;
      for (const item of state.items) {
        if (!['highlight', 'underline', 'strikethrough'].includes(item.type)) continue;
        const exists = document.querySelector(`mark.edgeink-markup[data-edgeink-id="${item.id}"]`);
        if (exists) continue;
        const range = S.findRangeFromAnchor(item);
        if (range && applyMarkupToRange(item, range)) {
          added = true;
        }
      }
      if (added) {
        renderSidebar();
        updateToolbarActiveStates();
      }
    };
    const hasMarkups = state.items.some((it) => ['highlight', 'underline', 'strikethrough'].includes(it.type));
    if (hasMarkups) {
      [450, 1300, 2800, 5000].forEach((ms) => {
        setTimeout(() => {
          reanchorMissingMarkups();
          if (ms === 5000) reportAnchorHealth();
        }, ms);
      });
    }

    // Flush any pending unsaved changes immediately when leaving or hiding tab
    window.addEventListener('pagehide', flushSaveNow);
    window.addEventListener('beforeunload', flushSaveNow);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushSaveNow();
    });

    if (state.items.length > 0) {
      chrome.runtime.sendMessage({
        type: 'EDGEINK_BADGE_UPDATE',
        count: state.items.length
      }).catch(() => {});
    }

    // Keep overlay glued to the exact page position when scrolling (window OR inner scroll container)
    document.addEventListener(
      'scroll',
      (ev) => {
        const sc = state.scrollInfo;
        if (!sc || sc.isDocument) {
          // If an inner scroll container starts scrolling on a locked-html page, detect & lock to it
          if (ev.target && ev.target !== document && ev.target !== document.documentElement && ev.target.nodeType === 1) {
            const nextSc = typeof CB.findPrimaryScrollContainer === 'function' ? CB.findPrimaryScrollContainer() : null;
            if (nextSc && !nextSc.isDocument) {
              syncOverlaySize();
            }
          }
          return;
        }
        if (state.scrollRaf) return;
        state.scrollRaf = requestAnimationFrame(() => {
          state.scrollRaf = null;
          syncOverlayPosition();
        });
      },
      { capture: true, passive: true }
    );

    // Sync brush color / thickness / prefs when updated from right-click menu or another tab
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local' || !changes.edgeink_prefs) return;
      state.prefs = { ...S.DEFAULT_PREFS, ...(changes.edgeink_prefs.newValue || {}) };
      applyTheme();
      updateToolbarActiveStates();
      if (state.openPopover === 'pen' && popoverEl && popoverEl.classList.contains('visible')) {
        popoverEl.innerHTML = buildPopoverHTML('pen');
        bindPopoverControls('pen');
      }
    });

    // Keep overlay synced when page resizes or expands lazily
    window.addEventListener('resize', () => {
      syncOverlaySize();
      hideMiniBar();
    });
    if (typeof ResizeObserver !== 'undefined') {
      state.resizeObserver = new ResizeObserver(() => {
        clearTimeout(state.mutationTimer);
        state.mutationTimer = setTimeout(syncOverlaySize, 180);
      });
      if (document.body) state.resizeObserver.observe(document.body);
      state.resizeObserver.observe(document.documentElement);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();
