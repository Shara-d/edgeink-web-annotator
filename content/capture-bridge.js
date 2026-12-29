/* EdgeInk Full-Page Capture Bridge — handles window & inner scroll containers, fixed/sticky elements, scrollbars & safe restore */
(function (global) {
  'use strict';

  if (global.__EDGEINK_CAPTURE_BRIDGE_LOADED__) return;
  global.__EDGEINK_CAPTURE_BRIDGE_LOADED__ = true;

  let captureState = null;

  function raf2() {
    return new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve))
    );
  }

  function isOverflowScrollable(overflowVal) {
    return overflowVal === 'auto' || overflowVal === 'scroll' || overflowVal === 'overlay';
  }

  /**
   * Finds the primary scrolling container of the page:
   * - Normal webpages: document.scrollingElement (window scroll)
   * - Locked-html webpages: body or a large inner <main>/<div> with overflow-y: auto/scroll
   */
  function findPrimaryScrollContainer() {
    const docEl = document.documentElement;
    const body = document.body;
    const se = document.scrollingElement || docEl;

    // 1. Check if the document root itself actually scrolls
    const seScrolls = se && (se.scrollHeight > window.innerHeight + 8 || se.scrollWidth > window.innerWidth + 8);
    if (seScrolls) {
      let htmlCs = null;
      let bodyCs = null;
      try { htmlCs = getComputedStyle(docEl); } catch (_) {}
      try { bodyCs = body ? getComputedStyle(body) : null; } catch (_) {}
      const htmlLocked = htmlCs && htmlCs.overflowY === 'hidden';
      const bodyScrolls = body && bodyCs && isOverflowScrollable(bodyCs.overflowY) && body.scrollHeight > body.clientHeight + 20;
      if (htmlLocked && bodyScrolls) {
        return { el: body, isDocument: false };
      }
      return { el: se, isDocument: true };
    }

    // 2. Check if document.body is an explicit scroll container
    if (body) {
      try {
        const bcs = getComputedStyle(body);
        if (isOverflowScrollable(bcs.overflowY) && body.scrollHeight > body.clientHeight + 20) {
          return { el: body, isDocument: false };
        }
      } catch (_) {}
    }

    // 3. Scan for a large inner scroll container (common in SPAs / dashboards / docs)
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let best = null;
    let bestScore = 0;

    try {
      const candidates = document.querySelectorAll('main, [role="main"], article, section, div');
      const limit = Math.min(candidates.length, 600);
      for (let i = 0; i < limit; i++) {
        const el = candidates[i];
        if (!el || el.id === 'edgeink-ui-host' || el.id === 'edgeink-canvas-host') continue;
        if (el.closest && el.closest('#edgeink-ui-host, #edgeink-canvas-host')) continue;
        if (el.scrollHeight <= el.clientHeight + 40) continue;
        if (el.clientWidth < vw * 0.45 || el.clientHeight < vh * 0.45) continue;

        const cs = getComputedStyle(el);
        if (!isOverflowScrollable(cs.overflowY)) continue;

        const rect = el.getBoundingClientRect();
        if (rect.width < vw * 0.45 || rect.height < vh * 0.45) continue;
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;

        const score = rect.width * rect.height * Math.min(4, el.scrollHeight / Math.max(1, el.clientHeight));
        if (score > bestScore) {
          bestScore = score;
          best = el;
        }
      }
    } catch (_) {}

    if (best) {
      return { el: best, isDocument: false };
    }

    return { el: se || docEl, isDocument: true };
  }

  function getDocMetrics(target) {
    const sc = target || findPrimaryScrollContainer();
    const docEl = document.documentElement;
    const body = document.body;

    if (!sc.isDocument && sc.el) {
      const el = sc.el;
      const rect = el.getBoundingClientRect();
      return {
        scrollHeight: Math.max(el.scrollHeight, el.clientHeight),
        scrollWidth: Math.max(el.scrollWidth, el.clientWidth),
        viewportHeight: el.clientHeight || window.innerHeight,
        viewportWidth: el.clientWidth || window.innerWidth,
        innerHeight: window.innerHeight,
        innerWidth: window.innerWidth,
        scrollTop: el.scrollTop || 0,
        scrollLeft: el.scrollLeft || 0,
        containerTop: Math.max(0, Math.round(rect.top)),
        containerLeft: Math.max(0, Math.round(rect.left)),
        containerHeight: Math.round(rect.height),
        containerWidth: Math.round(rect.width),
        isScrollContainer: true,
        devicePixelRatio: window.devicePixelRatio || 1
      };
    }

    const scrollHeight = Math.max(
      docEl ? docEl.scrollHeight : 0,
      body ? body.scrollHeight : 0,
      docEl ? docEl.offsetHeight : 0,
      body ? body.offsetHeight : 0
    );
    const scrollWidth = Math.max(
      docEl ? docEl.scrollWidth : 0,
      body ? body.scrollWidth : 0,
      window.innerWidth
    );
    return {
      scrollHeight,
      scrollWidth,
      viewportHeight: window.innerHeight,
      viewportWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      innerWidth: window.innerWidth,
      scrollTop: window.scrollY || (docEl ? docEl.scrollTop : 0) || 0,
      scrollLeft: window.scrollX || (docEl ? docEl.scrollLeft : 0) || 0,
      containerTop: 0,
      containerLeft: 0,
      containerHeight: window.innerHeight,
      containerWidth: window.innerWidth,
      isScrollContainer: false,
      devicePixelRatio: window.devicePixelRatio || 1
    };
  }

  function recordFixedAndStickyElements() {
    const fixedEls = [];
    const stickyEls = [];
    const all = document.querySelectorAll('body *');
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    for (let i = 0; i < all.length; i++) {
      const el = all[i];
      if (!el || el.id === 'edgeink-ui-host' || el.id === 'edgeink-canvas-host') continue;
      if (el.closest && el.closest('#edgeink-ui-host, #edgeink-canvas-host')) continue;

      let cs;
      try {
        cs = getComputedStyle(el);
      } catch (_) {
        continue;
      }
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;

      if (cs.position === 'fixed') {
        const rect = el.getBoundingClientRect();
        // Skip full-viewport background wrappers or invisible nodes
        if (rect.width === 0 || rect.height === 0) continue;
        if (rect.width > vw * 0.92 && rect.height > vh * 0.85) continue;
        fixedEls.push({
          el,
          origVisibility: el.style.visibility,
          origVisibilityPriority: el.style.getPropertyPriority('visibility'),
          isTop: rect.top <= vh * 0.35
        });
      } else if (cs.position === 'sticky') {
        stickyEls.push({
          el,
          origPosition: el.style.position,
          origPositionPriority: el.style.getPropertyPriority('position')
        });
      }
    }
    return { fixedEls, stickyEls };
  }

  function prepareCapture({ mode = 'full', expandNotes = false, hooks = {} }) {
    if (captureState) {
      finishCapture(hooks);
    }

    const sc = findPrimaryScrollContainer();
    const origX = sc.isDocument
      ? (window.scrollX || document.documentElement.scrollLeft || 0)
      : (sc.el.scrollLeft || 0);
    const origY = sc.isDocument
      ? (window.scrollY || document.documentElement.scrollTop || 0)
      : (sc.el.scrollTop || 0);

    // 1. Hide floating UI & tooltips while keeping ALL annotations visible
    if (typeof hooks.beforeCapture === 'function') {
      hooks.beforeCapture({ mode, expandNotes });
    }

    // 2. Mark inner scroll container if needed so its scrollbar is hidden too
    if (!sc.isDocument && sc.el) {
      sc.el.setAttribute('data-edgeink-capture-scroller', '1');
    }

    // 3. Inject temporary CSS to hide scrollbars & enforce instant non-smooth scrolling
    const style = document.createElement('style');
    style.id = 'edgeink-capture-style';
    style.textContent = `
      html, body, [data-edgeink-capture-scroller="1"] {
        scroll-behavior: auto !important;
        scrollbar-width: none !important;
      }
      html::-webkit-scrollbar,
      body::-webkit-scrollbar,
      [data-edgeink-capture-scroller="1"]::-webkit-scrollbar {
        display: none !important;
        width: 0 !important;
        height: 0 !important;
      }
      *, *::before, *::after {
        transition-duration: 0s !important;
        transition-delay: 0s !important;
      }
    `;
    (document.head || document.documentElement).appendChild(style);

    // 4. Record fixed/sticky elements for full-page capture so navbars don't repeat on every tile
    const { fixedEls, stickyEls } = mode === 'full' ? recordFixedAndStickyElements() : { fixedEls: [], stickyEls: [] };
    if (mode === 'full') {
      for (const item of stickyEls) {
        item.el.style.setProperty('position', 'relative', 'important');
      }
    }

    const metrics = getDocMetrics(sc);
    captureState = {
      mode,
      scroller: sc,
      origX,
      origY,
      styleEl: style,
      fixedEls,
      stickyEls,
      hooks
    };

    return {
      ok: true,
      ...metrics,
      origX,
      origY,
      isScrollContainer: !sc.isDocument,
      cappedHeight: false
    };
  }

  async function scrollToY(y, isFirst) {
    if (!captureState) return { ok: false };

    const sc = captureState.scroller;
    // Keep fixed headers visible only on the very top tile (y = 0) so they appear once naturally
    for (const item of captureState.fixedEls) {
      if (isFirst || !sc.isDocument) {
        if (item.origVisibility) {
          item.el.style.setProperty('visibility', item.origVisibility, item.origVisibilityPriority);
        } else {
          item.el.style.removeProperty('visibility');
        }
      } else {
        item.el.style.setProperty('visibility', 'hidden', 'important');
      }
    }

    const targetTop = Math.max(0, Math.round(y));
    if (sc && !sc.isDocument && sc.el) {
      sc.el.scrollTop = targetTop;
      sc.el.scrollLeft = 0;
    } else {
      window.scrollTo({ left: 0, top: targetTop, behavior: 'instant' });
    }

    // Keep annotation overlay size & transform synced with the new scroll position
    if (typeof captureState.hooks.syncOverlay === 'function') {
      captureState.hooks.syncOverlay();
    }

    await raf2();

    // Sync once more after layout/paint settles
    if (typeof captureState.hooks.syncOverlay === 'function') {
      captureState.hooks.syncOverlay();
    }

    const m = getDocMetrics(sc);
    const actualY = sc && !sc.isDocument && sc.el
      ? (sc.el.scrollTop || 0)
      : (window.scrollY || document.documentElement.scrollTop || 0);

    return {
      ok: true,
      actualY,
      ...m
    };
  }

  function finishCapture(hooksFallback) {
    const st = captureState;
    captureState = null;

    if (st) {
      // Restore fixed elements
      for (const item of st.fixedEls) {
        if (item.origVisibility) {
          item.el.style.setProperty('visibility', item.origVisibility, item.origVisibilityPriority);
        } else {
          item.el.style.removeProperty('visibility');
        }
      }
      // Restore sticky elements
      for (const item of st.stickyEls) {
        if (item.origPosition) {
          item.el.style.setProperty('position', item.origPosition, item.origPositionPriority);
        } else {
          item.el.style.removeProperty('position');
        }
      }
      // Remove scroller marker
      if (st.scroller && !st.scroller.isDocument && st.scroller.el) {
        st.scroller.el.removeAttribute('data-edgeink-capture-scroller');
      }
      // Remove temp stylesheet
      if (st.styleEl && st.styleEl.parentNode) {
        st.styleEl.parentNode.removeChild(st.styleEl);
      }
      // Restore scroll position
      if (st.scroller && !st.scroller.isDocument && st.scroller.el) {
        st.scroller.el.scrollLeft = st.origX;
        st.scroller.el.scrollTop = st.origY;
      } else {
        window.scrollTo({ left: st.origX, top: st.origY, behavior: 'instant' });
      }

      if (typeof st.hooks.afterCapture === 'function') {
        st.hooks.afterCapture();
      }
    } else if (hooksFallback && typeof hooksFallback.afterCapture === 'function') {
      hooksFallback.afterCapture();
    }

    return { ok: true };
  }

  global.EdgeInkCaptureBridge = {
    findPrimaryScrollContainer,
    prepareCapture,
    scrollToY,
    finishCapture,
    getDocMetrics
  };
})(window);
