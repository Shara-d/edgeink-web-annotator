/* EdgeInk Exact-Format Annotations Exporter (Zero-dependency PDF 1.4 + Formatted HTML Report) */
(function (global) {
  'use strict';

  if (global.__EDGEINK_ANNOTATIONS_PDF_LOADED__) return;
  global.__EDGEINK_ANNOTATIONS_PDF_LOADED__ = true;

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function hexToRgb(hex) {
    const clean = String(hex || '#ffeb3b').replace('#', '');
    const full = clean.length === 3
      ? clean.split('').map((c) => c + c).join('')
      : clean.padEnd(6, '0').slice(0, 6);
    const num = parseInt(full, 16);
    return {
      r: (num >> 16) & 255,
      g: (num >> 8) & 255,
      b: num & 255
    };
  }

  function rgba(hex, alpha) {
    const { r, g, b } = hexToRgb(hex);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  function isLightColor(hex) {
    const { r, g, b } = hexToRgb(hex);
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.72;
  }

  function roundRectPath(ctx, x, y, w, h, r) {
    const rad = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.arcTo(x + w, y, x + w, y + h, rad);
    ctx.arcTo(x + w, y + h, x, y + h, rad);
    ctx.arcTo(x, y + h, x, y, rad);
    ctx.arcTo(x, y, x + w, y, rad);
    ctx.closePath();
  }

  function wrapTextLines(ctx, text, maxWidth) {
    const paragraphs = String(text || '').split(/\r?\n/);
    const lines = [];
    for (const para of paragraphs) {
      if (!para) {
        lines.push('');
        continue;
      }
      const words = para.split(/\s+/);
      let line = '';
      for (const word of words) {
        const test = line ? `${line} ${word}` : word;
        if (ctx.measureText(test).width <= maxWidth) {
          line = test;
        } else {
          if (line) lines.push(line);
          // Handle single super-long token
          if (ctx.measureText(word).width > maxWidth) {
            let chunk = '';
            for (const ch of word) {
              if (ctx.measureText(chunk + ch).width > maxWidth && chunk) {
                lines.push(chunk);
                chunk = ch;
              } else {
                chunk += ch;
              }
            }
            line = chunk;
          } else {
            line = word;
          }
        }
      }
      if (line) lines.push(line);
    }
    return lines.length ? lines : [''];
  }

  function getDrawingBounds(item) {
    if (item.type === 'pen' || item.type === 'marker') {
      const pts = item.points || [];
      if (!pts.length) return { minX: 0, minY: 0, maxX: 100, maxY: 40 };
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const [x, y] of pts) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
      const pad = Math.max(10, (item.width || 4) + 6);
      return { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad };
    }
    const pad = Math.max(14, (item.width || 3) * 3 + 8);
    return {
      minX: Math.min(item.x1, item.x2) - pad,
      minY: Math.min(item.y1, item.y2) - pad,
      maxX: Math.max(item.x1, item.x2) + pad,
      maxY: Math.max(item.y1, item.y2) + pad
    };
  }

  function drawItemToCanvas(ctx, item, boxX, boxY, boxW, boxH) {
    const b = getDrawingBounds(item);
    const srcW = Math.max(1, b.maxX - b.minX);
    const srcH = Math.max(1, b.maxY - b.minY);
    const pad = 12;
    const scale = Math.min((boxW - pad * 2) / srcW, (boxH - pad * 2) / srcH, 1.8);
    const offsetX = boxX + (boxW - srcW * scale) / 2 - b.minX * scale;
    const offsetY = boxY + (boxH - srcH * scale) / 2 - b.minY * scale;

    ctx.save();
    ctx.translate(offsetX, offsetY);
    ctx.scale(scale, scale);

    if (item.type === 'pen' || item.type === 'marker') {
      const pts = item.points || [];
      if (pts.length > 0) {
        ctx.beginPath();
        ctx.moveTo(pts[0][0], pts[0][1]);
        if (pts.length === 1) {
          ctx.lineTo(pts[0][0] + 0.2, pts[0][1]);
        } else if (pts.length === 2) {
          ctx.lineTo(pts[1][0], pts[1][1]);
        } else {
          for (let i = 1; i < pts.length - 1; i++) {
            const mx = (pts[i][0] + pts[i + 1][0]) / 2;
            const my = (pts[i][1] + pts[i + 1][1]) / 2;
            ctx.quadraticCurveTo(pts[i][0], pts[i][1], mx, my);
          }
          const last = pts[pts.length - 1];
          ctx.lineTo(last[0], last[1]);
        }
        ctx.strokeStyle = item.color || '#ef4444';
        ctx.lineWidth = Math.max(1, item.width || 3);
        ctx.lineCap = item.type === 'marker' ? 'square' : 'round';
        ctx.lineJoin = 'round';
        ctx.globalAlpha = item.type === 'marker' ? (item.opacity ?? 0.45) : 1;
        ctx.stroke();
      }
    } else if (item.type === 'shape') {
      const stroke = item.color || '#2563eb';
      const sw = Math.max(1, item.width || 3);
      const hasFill = item.fill && item.fill !== 'none';
      ctx.strokeStyle = stroke;
      ctx.lineWidth = sw;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      if (hasFill) ctx.fillStyle = item.fill;

      if (item.shape === 'line') {
        ctx.beginPath();
        ctx.moveTo(item.x1, item.y1);
        ctx.lineTo(item.x2, item.y2);
        ctx.stroke();
      } else if (item.shape === 'arrow') {
        ctx.beginPath();
        ctx.moveTo(item.x1, item.y1);
        ctx.lineTo(item.x2, item.y2);
        ctx.stroke();
        const angle = Math.atan2(item.y2 - item.y1, item.x2 - item.x1);
        const headLen = Math.max(12, sw * 4.2);
        ctx.beginPath();
        ctx.moveTo(item.x2 - headLen * Math.cos(angle - Math.PI / 6), item.y2 - headLen * Math.sin(angle - Math.PI / 6));
        ctx.lineTo(item.x2, item.y2);
        ctx.lineTo(item.x2 - headLen * Math.cos(angle + Math.PI / 6), item.y2 - headLen * Math.sin(angle + Math.PI / 6));
        ctx.stroke();
      } else if (item.shape === 'rect') {
        const x = Math.min(item.x1, item.x2);
        const y = Math.min(item.y1, item.y2);
        const w = Math.abs(item.x2 - item.x1);
        const h = Math.abs(item.y2 - item.y1);
        roundRectPath(ctx, x, y, w, h, 4);
        if (hasFill) ctx.fill();
        ctx.stroke();
      } else if (item.shape === 'ellipse') {
        const cx = (item.x1 + item.x2) / 2;
        const cy = (item.y1 + item.y2) / 2;
        const rx = Math.max(1, Math.abs(item.x2 - item.x1) / 2);
        const ry = Math.max(1, Math.abs(item.y2 - item.y1) / 2);
        ctx.beginPath();
        ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
        if (hasFill) ctx.fill();
        ctx.stroke();
      }
    }

    ctx.restore();
  }

  // ---- Pure-JS PDF 1.4 packager ----
  function base64ToBytes(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  function asciiBytes(str) {
    const out = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
    return out;
  }

  function concatUint8(chunks) {
    let total = 0;
    for (const c of chunks) total += c.length;
    const out = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) {
      out.set(c, off);
      off += c.length;
    }
    return out;
  }

  function packCanvasesToPdfBlob(canvases, quality = 0.92) {
    const ptW = 612;
    const ptH = 792;
    const chunks = [];
    const offsets = [0];
    let bytePos = 0;

    const pushBytes = (u8) => { chunks.push(u8); bytePos += u8.length; };
    const pushAscii = (s) => pushBytes(asciiBytes(s));
    const startObj = (n) => { offsets[n] = bytePos; pushAscii(`${n} 0 obj\n`); };

    pushAscii('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
    const pageRefs = canvases.map((_, i) => `${5 + i * 3} 0 R`).join(' ');

    startObj(1);
    pushAscii('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
    startObj(2);
    pushAscii(`<< /Type /Pages /Kids [ ${pageRefs} ] /Count ${canvases.length} >>\nendobj\n`);

    canvases.forEach((canvas, i) => {
      const imgObj = 3 + i * 3;
      const cntObj = 4 + i * 3;
      const pgObj = 5 + i * 3;
      const dataUrl = canvas.toDataURL('image/jpeg', quality);
      const jpegBytes = base64ToBytes(dataUrl.split(',')[1]);

      startObj(imgObj);
      pushAscii(
        `<< /Type /XObject /Subtype /Image /Width ${canvas.width} /Height ${canvas.height} ` +
          `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.length} >>\nstream\n`
      );
      pushBytes(jpegBytes);
      pushAscii('\nendstream\nendobj\n');

      const body = `q\n${ptW} 0 0 ${ptH} 0 0 cm\n/Im0 Do\nQ\n`;
      startObj(cntObj);
      pushAscii(`<< /Length ${body.length} >>\nstream\n${body}endstream\nendobj\n`);

      startObj(pgObj);
      pushAscii(
        `<< /Type /Page /Parent 2 0 R /MediaBox [ 0 0 ${ptW} ${ptH} ] ` +
          `/Resources << /XObject << /Im0 ${imgObj} 0 R >> >> /Contents ${cntObj} 0 R >>\nendobj\n`
      );
    });

    const totalObjs = 2 + canvases.length * 3;
    const xrefStart = bytePos;
    pushAscii(`xref\n0 ${totalObjs + 1}\n0000000000 65535 f \n`);
    for (let n = 1; n <= totalObjs; n++) {
      pushAscii(`${String(offsets[n]).padStart(10, '0')} 00000 n \n`);
    }
    pushAscii(`trailer\n<< /Size ${totalObjs + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`);

    return new Blob([concatUint8(chunks)], { type: 'application/pdf' });
  }

  /**
   * Builds a multi-page PDF preserving exact highlight colors, underline/strike styling,
   * sticky note card colors, text box font sizes/bold/colors/backgrounds, and vector drawings.
   */
  function buildAnnotatedPdfBlob({ title, url, items }) {
    const PAGE_W = 1224; // 2x US Letter (612 x 792 pt) for sharp Retina-quality text
    const PAGE_H = 1584;
    const MARGIN_X = 72;
    const MARGIN_TOP = 64;
    const MARGIN_BOTTOM = 72;
    const CONTENT_W = PAGE_W - MARGIN_X * 2;
    const FONT_STACK = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';

    const pages = [];
    let curCanvas = null;
    let ctx = null;
    let y = MARGIN_TOP;

    function newPage() {
      const c = document.createElement('canvas');
      c.width = PAGE_W;
      c.height = PAGE_H;
      const g = c.getContext('2d');
      g.fillStyle = '#ffffff';
      g.fillRect(0, 0, PAGE_W, PAGE_H);
      pages.push(c);
      curCanvas = c;
      ctx = g;
      y = MARGIN_TOP;
    }

    function ensureSpace(h) {
      if (!ctx || y + h > PAGE_H - MARGIN_BOTTOM) {
        newPage();
      }
    }

    newPage();

    // Header band
    ctx.fillStyle = '#0f172a';
    roundRectPath(ctx, MARGIN_X, y, CONTENT_W, 134, 14);
    ctx.fill();

    ctx.fillStyle = '#60a5fa';
    ctx.font = `700 18px ${FONT_STACK}`;
    ctx.fillText('EDGEINK ANNOTATIONS REPORT', MARGIN_X + 28, y + 36);

    ctx.fillStyle = '#ffffff';
    ctx.font = `700 28px ${FONT_STACK}`;
    const titleLines = wrapTextLines(ctx, title || 'Annotated Webpage', CONTENT_W - 56);
    ctx.fillText(titleLines[0].slice(0, 70), MARGIN_X + 28, y + 74);

    ctx.fillStyle = '#cbd5e1';
    ctx.font = `400 16px ${FONT_STACK}`;
    const urlDisplay = String(url || '').slice(0, 95);
    ctx.fillText(urlDisplay, MARGIN_X + 28, y + 104);

    y += 154;

    // Summary stats bar
    const counts = { markup: 0, note: 0, text: 0, draw: 0 };
    for (const it of items) {
      if (['highlight', 'underline', 'strikethrough'].includes(it.type)) counts.markup++;
      else if (it.type === 'note') counts.note++;
      else if (it.type === 'text') counts.text++;
      else if (['pen', 'marker', 'shape'].includes(it.type)) counts.draw++;
    }
    ctx.fillStyle = '#f1f5f9';
    roundRectPath(ctx, MARGIN_X, y, CONTENT_W, 44, 9);
    ctx.fill();
    ctx.fillStyle = '#334155';
    ctx.font = `600 16px ${FONT_STACK}`;
    const metaStr = `Exported ${new Date().toLocaleString()}   ·   ${items.length} total   (${counts.markup} text markups, ${counts.note} notes, ${counts.text} text boxes, ${counts.draw} drawings/shapes)`;
    ctx.fillText(metaStr, MARGIN_X + 18, y + 28);
    y += 66;

    // Render every item in document order with its exact visual formatting
    let noteCounter = 0;
    for (const item of items) {
      if (item.type === 'highlight' || item.type === 'underline' || item.type === 'strikethrough') {
        const textFontSize = 21;
        const lineH = 31;
        const innerW = CONTENT_W - 48;
        ctx.font = `400 ${textFontSize}px ${FONT_STACK}`;
        const qLines = wrapTextLines(ctx, item.exact || '', innerW);

        let cLines = [];
        if (item.comment && item.comment.trim()) {
          ctx.font = `italic 18px ${FONT_STACK}`;
          cLines = wrapTextLines(ctx, item.comment.trim(), innerW);
        }

        const headerH = 26;
        const quoteH = qLines.length * lineH + 10;
        const commentH = cLines.length ? (18 + cLines.length * 25) : 0;
        const cardH = 20 + headerH + quoteH + commentH + 16;

        ensureSpace(cardH + 14);

        const col = item.color || '#ffeb3b';
        // Outer card
        ctx.fillStyle = '#f8fafc';
        ctx.strokeStyle = '#e2e8f0';
        ctx.lineWidth = 1.5;
        roundRectPath(ctx, MARGIN_X, y, CONTENT_W, cardH, 10);
        ctx.fill();
        ctx.stroke();

        // Left exact color accent bar
        ctx.fillStyle = col;
        roundRectPath(ctx, MARGIN_X, y, 8, cardH, 4);
        ctx.fill();

        // Type label pill
        const labelText = item.type === 'highlight' ? 'HIGHLIGHT' : item.type === 'underline' ? 'UNDERLINE' : 'STRIKETHROUGH';
        ctx.font = `700 13px ${FONT_STACK}`;
        const badgeW = ctx.measureText(labelText).width + 18;
        ctx.fillStyle = rgba(col, 0.35);
        roundRectPath(ctx, MARGIN_X + 24, y + 14, badgeW, 24, 6);
        ctx.fill();
        ctx.fillStyle = '#0f172a';
        ctx.fillText(labelText, MARGIN_X + 33, y + 31);

        // Color hex label
        ctx.fillStyle = '#64748b';
        ctx.font = `500 13px ui-monospace, SFMono-Regular, Menlo, monospace`;
        ctx.fillText(col.toUpperCase(), MARGIN_X + 34 + badgeW, y + 31);

        // Quoted text with exact highlight / underline / strikethrough format
        let ty = y + 48 + textFontSize;
        ctx.font = `400 ${textFontSize}px ${FONT_STACK}`;
        for (const ln of qLines) {
          const w = ctx.measureText(ln).width;
          if (item.type === 'highlight') {
            ctx.fillStyle = rgba(col, 0.55);
            roundRectPath(ctx, MARGIN_X + 22, ty - textFontSize + 1, Math.min(innerW + 8, w + 8), textFontSize + 8, 4);
            ctx.fill();
          }
          ctx.fillStyle = '#0f172a';
          ctx.fillText(ln, MARGIN_X + 26, ty);
          if (item.type === 'underline') {
            ctx.strokeStyle = col;
            ctx.lineWidth = 3.5;
            ctx.beginPath();
            ctx.moveTo(MARGIN_X + 26, ty + 4);
            ctx.lineTo(MARGIN_X + 26 + w, ty + 4);
            ctx.stroke();
          } else if (item.type === 'strikethrough') {
            ctx.strokeStyle = col;
            ctx.lineWidth = 3;
            ctx.beginPath();
            ctx.moveTo(MARGIN_X + 26, ty - 7);
            ctx.lineTo(MARGIN_X + 26 + w, ty - 7);
            ctx.stroke();
          }
          ty += lineH;
        }

        // Optional comment
        if (cLines.length) {
          const divY = ty - 14;
          ctx.strokeStyle = '#cbd5e1';
          ctx.setLineDash([5, 5]);
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(MARGIN_X + 26, divY);
          ctx.lineTo(MARGIN_X + CONTENT_W - 22, divY);
          ctx.stroke();
          ctx.setLineDash([]);

          ctx.font = `italic 18px ${FONT_STACK}`;
          ctx.fillStyle = '#334155';
          let cy = divY + 26;
          for (const ln of cLines) {
            ctx.fillText(ln, MARGIN_X + 26, cy);
            cy += 25;
          }
        }

        y += cardH + 14;
      } else if (item.type === 'note') {
        noteCounter += 1;
        const innerW = CONTENT_W - 52;
        ctx.font = `400 20px ${FONT_STACK}`;
        const lines = wrapTextLines(ctx, item.text || '(empty note)', innerW);
        const cardH = 56 + lines.length * 29 + 20;
        ensureSpace(cardH + 14);

        const col = item.color || '#fef08a';
        ctx.fillStyle = col;
        ctx.strokeStyle = 'rgba(15, 23, 42, 0.2)';
        ctx.lineWidth = 1.5;
        roundRectPath(ctx, MARGIN_X, y, CONTENT_W, cardH, 10);
        ctx.fill();
        ctx.stroke();

        // Header strip
        ctx.fillStyle = 'rgba(15, 23, 42, 0.08)';
        roundRectPath(ctx, MARGIN_X, y, CONTENT_W, 38, 10);
        ctx.fill();
        ctx.fillStyle = '#0f172a';
        ctx.font = `700 15px ${FONT_STACK}`;
        ctx.fillText(`STICKY NOTE #${noteCounter}`, MARGIN_X + 22, y + 25);

        ctx.font = `400 20px ${FONT_STACK}`;
        ctx.fillStyle = '#0f172a';
        let ty = y + 66;
        for (const ln of lines) {
          ctx.fillText(ln, MARGIN_X + 24, ty);
          ty += 29;
        }
        y += cardH + 14;
      } else if (item.type === 'text') {
        const innerW = CONTENT_W - 52;
        const fs = Math.max(15, Math.min(34, Math.round((item.fontSize || 15) * 1.35)));
        const weight = item.bold ? '700' : '400';
        const lineH = Math.round(fs * 1.4);
        ctx.font = `${weight} ${fs}px ${FONT_STACK}`;
        const lines = wrapTextLines(ctx, item.text || '(empty text box)', innerW);
        const cardH = 48 + lines.length * lineH + 18;
        ensureSpace(cardH + 14);

        const isCard = item.bg === 'card';
        const textColor = item.color || '#0f172a';
        const bg = isCard
          ? (isLightColor(textColor) ? '#1e293b' : '#ffffff')
          : '#f8fafc';

        ctx.fillStyle = bg;
        ctx.strokeStyle = isCard ? 'rgba(15,23,42,0.22)' : '#cbd5e1';
        ctx.lineWidth = isCard ? 2 : 1.5;
        roundRectPath(ctx, MARGIN_X, y, CONTENT_W, cardH, 10);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = isLightColor(bg) ? '#64748b' : '#cbd5e1';
        ctx.font = `700 13px ${FONT_STACK}`;
        ctx.fillText(
          `TEXT BOX  ·  ${item.fontSize || 15}px${item.bold ? ' Bold' : ''}  ·  ${String(textColor).toUpperCase()}`,
          MARGIN_X + 22,
          y + 26
        );

        ctx.font = `${weight} ${fs}px ${FONT_STACK}`;
        ctx.fillStyle = textColor;
        let ty = y + 48 + fs * 0.78;
        for (const ln of lines) {
          ctx.fillText(ln, MARGIN_X + 24, ty);
          ty += lineH;
        }
        y += cardH + 14;
      } else if (item.type === 'pen' || item.type === 'marker' || item.type === 'shape') {
        const previewH = 156;
        const cardH = 44 + previewH + 16;
        ensureSpace(cardH + 14);

        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = '#cbd5e1';
        ctx.lineWidth = 1.5;
        roundRectPath(ctx, MARGIN_X, y, CONTENT_W, cardH, 10);
        ctx.fill();
        ctx.stroke();

        const titleLabel = item.type === 'shape'
          ? `SHAPE (${String(item.shape || 'shape').toUpperCase()})`
          : item.type === 'marker'
          ? 'HIGHLIGHTER MARKER STROKE'
          : 'FREEHAND INK STROKE';

        ctx.fillStyle = '#334155';
        ctx.font = `700 13px ${FONT_STACK}`;
        ctx.fillText(
          `${titleLabel}  ·  ${String(item.color || '').toUpperCase()}  ·  ${item.width || 3}px`,
          MARGIN_X + 22,
          y + 26
        );

        // Preview frame
        ctx.fillStyle = '#f8fafc';
        ctx.strokeStyle = '#e2e8f0';
        roundRectPath(ctx, MARGIN_X + 20, y + 38, CONTENT_W - 40, previewH, 8);
        ctx.fill();
        ctx.stroke();

        drawItemToCanvas(ctx, item, MARGIN_X + 20, y + 38, CONTENT_W - 40, previewH);
        y += cardH + 14;
      }
    }

    // Add page numbers footer
    const total = pages.length;
    pages.forEach((canvas, idx) => {
      const g = canvas.getContext('2d');
      g.fillStyle = '#94a3b8';
      g.font = `500 15px ${FONT_STACK}`;
      const label = `EdgeInk  ·  Page ${idx + 1} of ${total}`;
      const w = g.measureText(label).width;
      g.fillText(label, (PAGE_W - w) / 2, PAGE_H - 28);
    });

    const blob = packCanvasesToPdfBlob(pages, 0.92);
    return { blob, pageCount: total };
  }

  /**
   * Builds a standalone offline HTML report preserving exact colors, highlights,
   * underlines, strikethroughs, text box fonts/sizes/bold, sticky note cards & inline SVG drawings.
   */
  function buildSvgSnippet(item) {
    const b = getDrawingBounds(item);
    const w = Math.max(40, Math.ceil(b.maxX - b.minX));
    const h = Math.max(30, Math.ceil(b.maxY - b.minY));
    const vb = `${b.minX.toFixed(1)} ${b.minY.toFixed(1)} ${w} ${h}`;
    let inner = '';

    if (item.type === 'pen' || item.type === 'marker') {
      const pts = item.points || [];
      if (pts.length) {
        let d = `M ${pts[0][0]} ${pts[0][1]}`;
        for (let i = 1; i < pts.length; i++) d += ` L ${pts[i][0]} ${pts[i][1]}`;
        const op = item.type === 'marker' ? (item.opacity ?? 0.45) : 1;
        const cap = item.type === 'marker' ? 'square' : 'round';
        inner = `<path d="${d}" fill="none" stroke="${escapeHtml(item.color)}" stroke-width="${item.width || 3}" stroke-linecap="${cap}" stroke-linejoin="round" opacity="${op}"/>`;
      }
    } else if (item.type === 'shape') {
      const fill = item.fill && item.fill !== 'none' ? escapeHtml(item.fill) : 'none';
      const sw = item.width || 3;
      const stroke = escapeHtml(item.color || '#2563eb');
      if (item.shape === 'line') {
        inner = `<line x1="${item.x1}" y1="${item.y1}" x2="${item.x2}" y2="${item.y2}" stroke="${stroke}" stroke-width="${sw}" stroke-linecap="round"/>`;
      } else if (item.shape === 'arrow') {
        const ang = Math.atan2(item.y2 - item.y1, item.x2 - item.x1);
        const hl = Math.max(12, sw * 4.2);
        const hx1 = (item.x2 - hl * Math.cos(ang - Math.PI / 6)).toFixed(1);
        const hy1 = (item.y2 - hl * Math.sin(ang - Math.PI / 6)).toFixed(1);
        const hx2 = (item.x2 - hl * Math.cos(ang + Math.PI / 6)).toFixed(1);
        const hy2 = (item.y2 - hl * Math.sin(ang + Math.PI / 6)).toFixed(1);
        inner = `<line x1="${item.x1}" y1="${item.y1}" x2="${item.x2}" y2="${item.y2}" stroke="${stroke}" stroke-width="${sw}" stroke-linecap="round"/>` +
                `<path d="M ${hx1} ${hy1} L ${item.x2} ${item.y2} L ${hx2} ${hy2}" fill="none" stroke="${stroke}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"/>`;
      } else if (item.shape === 'rect') {
        inner = `<rect x="${Math.min(item.x1, item.x2)}" y="${Math.min(item.y1, item.y2)}" width="${Math.abs(item.x2 - item.x1)}" height="${Math.abs(item.y2 - item.y1)}" rx="4" stroke="${stroke}" stroke-width="${sw}" fill="${fill}"/>`;
      } else if (item.shape === 'ellipse') {
        inner = `<ellipse cx="${(item.x1 + item.x2) / 2}" cy="${(item.y1 + item.y2) / 2}" rx="${Math.abs(item.x2 - item.x1) / 2}" ry="${Math.abs(item.y2 - item.y1) / 2}" stroke="${stroke}" stroke-width="${sw}" fill="${fill}"/>`;
      }
    }

    return `<svg viewBox="${vb}" style="max-width:100%;max-height:180px;display:block;margin:0 auto;">${inner}</svg>`;
  }

  function buildAnnotatedHtmlReport({ title, url, items }) {
    let noteCounter = 0;
    const cards = items.map((item) => {
      if (item.type === 'highlight' || item.type === 'underline' || item.type === 'strikethrough') {
        const col = escapeHtml(item.color || '#ffeb3b');
        const label = item.type === 'highlight' ? 'Highlight' : item.type === 'underline' ? 'Underline' : 'Strikethrough';
        const spanStyle = item.type === 'highlight'
          ? `background:${rgba(item.color || '#ffeb3b', 0.55)};padding:1px 4px;border-radius:3px;`
          : item.type === 'underline'
          ? `text-decoration:underline;text-decoration-color:${col};text-decoration-thickness:2.5px;text-underline-offset:2px;`
          : `text-decoration:line-through;text-decoration-color:${col};text-decoration-thickness:2.2px;`;
        return `
          <article class="card" style="border-left:5px solid ${col};">
            <div class="meta"><span class="pill" style="background:${rgba(item.color || '#ffeb3b', 0.3)};">${label}</span> <code>${col.toUpperCase()}</code></div>
            <div class="quote"><span style="${spanStyle}">${escapeHtml(item.exact)}</span></div>
            ${item.comment && item.comment.trim() ? `<div class="comment">${escapeHtml(item.comment)}</div>` : ''}
          </article>`;
      }
      if (item.type === 'note') {
        noteCounter++;
        const col = escapeHtml(item.color || '#fef08a');
        return `
          <article class="card note" style="background:${col};border-color:rgba(15,23,42,0.18);">
            <div class="meta"><strong>Sticky Note #${noteCounter}</strong> <code>${col.toUpperCase()}</code></div>
            <div class="body">${escapeHtml(item.text || '(empty)').replace(/\n/g, '<br/>')}</div>
          </article>`;
      }
      if (item.type === 'text') {
        const col = escapeHtml(item.color || '#0f172a');
        const bg = item.bg === 'card' ? (isLightColor(item.color || '#0f172a') ? '#1e293b' : '#ffffff') : '#f8fafc';
        return `
          <article class="card" style="background:${bg};">
            <div class="meta" style="color:${isLightColor(bg) ? '#64748b' : '#cbd5e1'};">Text Box · ${item.fontSize || 15}px${item.bold ? ' Bold' : ''} · <code>${col.toUpperCase()}</code></div>
            <div class="body" style="color:${col};font-size:${item.fontSize || 15}px;font-weight:${item.bold ? 700 : 400};">${escapeHtml(item.text || '(empty)').replace(/\n/g, '<br/>')}</div>
          </article>`;
      }
      if (item.type === 'pen' || item.type === 'marker' || item.type === 'shape') {
        const lbl = item.type === 'shape' ? `Shape (${escapeHtml(item.shape)})` : item.type === 'marker' ? 'Marker Stroke' : 'Ink Stroke';
        return `
          <article class="card">
            <div class="meta">${lbl} · <code>${escapeHtml(item.color || '').toUpperCase()}</code> · ${item.width || 3}px</div>
            <div class="svg-box">${buildSvgSnippet(item)}</div>
          </article>`;
      }
      return '';
    }).join('\n');

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title || 'Annotated Page')} — EdgeInk Report</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; padding: 28px; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #f1f5f9; color: #0f172a; }
    .wrap { max-width: 820px; margin: 0 auto; }
    header { background: #0f172a; color: #fff; border-radius: 14px; padding: 22px 26px; margin-bottom: 18px; }
    .eyebrow { font-size: 11px; font-weight: 700; letter-spacing: 0.08em; color: #60a5fa; text-transform: uppercase; }
    h1 { margin: 6px 0 6px; font-size: 22px; line-height: 1.3; }
    header a { color: #93c5fd; font-size: 13px; word-break: break-all; }
    .summary { font-size: 12.5px; color: #475569; background: #e2e8f0; border-radius: 9px; padding: 9px 14px; margin-bottom: 18px; }
    .card { background: #fff; border: 1px solid #cbd5e1; border-radius: 11px; padding: 14px 18px; margin-bottom: 12px; page-break-inside: avoid; }
    .meta { font-size: 11.5px; color: #64748b; margin-bottom: 8px; display: flex; align-items: center; gap: 8px; }
    .pill { font-size: 10.5px; font-weight: 700; text-transform: uppercase; padding: 2px 8px; border-radius: 999px; color: #0f172a; }
    .quote { font-size: 15px; line-height: 1.6; }
    .comment { margin-top: 10px; padding-top: 8px; border-top: 1px dashed #cbd5e1; font-style: italic; font-size: 13.5px; color: #334155; }
    .body { line-height: 1.5; }
    .svg-box { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 12px; margin-top: 4px; }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; }
    @media print { body { background: #fff; padding: 0; } .card { break-inside: avoid; } }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div class="eyebrow">EdgeInk Annotations Report</div>
      <h1>${escapeHtml(title || 'Annotated Webpage')}</h1>
      <a href="${escapeHtml(url)}">${escapeHtml(url)}</a>
    </header>
    <div class="summary">Exported ${escapeHtml(new Date().toLocaleString())} · ${items.length} annotation${items.length === 1 ? '' : 's'} with exact colors, styles, and drawings</div>
    ${cards}
  </div>
</body>
</html>`;
  }

  /**
   * Builds a single combined PDF for multiple saved pages (e.g. an entire folder or branch),
   * including a summary header and every page's exact-format highlights, notes, text boxes & drawings.
   */
  function buildCombinedFolderPdfBlob({ folderName, pages }) {
    const validPages = (pages || []).filter((p) => p && Array.isArray(p.items) && p.items.length > 0);
    if (!validPages.length) {
      throw new Error('No annotated items found in this folder.');
    }

    const PAGE_W = 1224;
    const PAGE_H = 1584;
    const MARGIN_X = 72;
    const MARGIN_TOP = 64;
    const MARGIN_BOTTOM = 72;
    const CONTENT_W = PAGE_W - MARGIN_X * 2;
    const FONT_STACK = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';

    const canvases = [];
    let ctx = null;
    let y = MARGIN_TOP;

    function newPage() {
      const c = document.createElement('canvas');
      c.width = PAGE_W;
      c.height = PAGE_H;
      const g = c.getContext('2d');
      g.fillStyle = '#ffffff';
      g.fillRect(0, 0, PAGE_W, PAGE_H);
      canvases.push(c);
      ctx = g;
      y = MARGIN_TOP;
    }

    function ensureSpace(h) {
      if (!ctx || y + h > PAGE_H - MARGIN_BOTTOM) newPage();
    }

    // Cover / Table of Contents page
    newPage();
    ctx.fillStyle = '#0f172a';
    roundRectPath(ctx, MARGIN_X, y, CONTENT_W, 148, 14);
    ctx.fill();

    ctx.fillStyle = '#60a5fa';
    ctx.font = `700 18px ${FONT_STACK}`;
    ctx.fillText('EDGEINK FOLDER COLLECTION PDF', MARGIN_X + 28, y + 40);

    ctx.fillStyle = '#ffffff';
    ctx.font = `700 32px ${FONT_STACK}`;
    ctx.fillText(String(folderName || 'Saved Collection').slice(0, 52), MARGIN_X + 28, y + 84);

    const totalItems = validPages.reduce((acc, p) => acc + p.items.length, 0);
    ctx.fillStyle = '#cbd5e1';
    ctx.font = `500 17px ${FONT_STACK}`;
    ctx.fillText(
      `${validPages.length} saved page${validPages.length === 1 ? '' : 's'}   ·   ${totalItems} annotation${totalItems === 1 ? '' : 's'}   ·   ${new Date().toLocaleString()}`,
      MARGIN_X + 28,
      y + 120
    );
    y += 176;

    ctx.fillStyle = '#334155';
    ctx.font = `700 18px ${FONT_STACK}`;
    ctx.fillText('INCLUDED PAGES', MARGIN_X, y);
    y += 18;
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(MARGIN_X, y);
    ctx.lineTo(MARGIN_X + CONTENT_W, y);
    ctx.stroke();
    y += 24;

    validPages.forEach((p, idx) => {
      ensureSpace(64);
      const displayName = (p.customName && p.customName.trim()) || p.title || p.url;
      ctx.fillStyle = '#f8fafc';
      roundRectPath(ctx, MARGIN_X, y, CONTENT_W, 54, 9);
      ctx.fill();
      if (p.badgeColor) {
        ctx.fillStyle = p.badgeColor;
        roundRectPath(ctx, MARGIN_X, y, 7, 54, 3);
        ctx.fill();
      }
      ctx.fillStyle = '#0f172a';
      ctx.font = `600 18px ${FONT_STACK}`;
      ctx.fillText(`${idx + 1}. ${displayName.slice(0, 72)}`, MARGIN_X + 20, y + 26);
      ctx.fillStyle = '#64748b';
      ctx.font = `400 14px ${FONT_STACK}`;
      ctx.fillText(`${p.items.length} annotation${p.items.length === 1 ? '' : 's'}  ·  ${String(p.url || '').slice(0, 82)}`, MARGIN_X + 20, y + 45);
      y += 64;
    });

    // Render each page's annotations with exact visual formatting
    validPages.forEach((p, pIdx) => {
      newPage();
      const displayName = (p.customName && p.customName.trim()) || p.title || p.url;

      ctx.fillStyle = '#1e293b';
      roundRectPath(ctx, MARGIN_X, y, CONTENT_W, 96, 12);
      ctx.fill();
      if (p.badgeColor) {
        ctx.fillStyle = p.badgeColor;
        roundRectPath(ctx, MARGIN_X, y, 10, 96, 5);
        ctx.fill();
      }
      ctx.fillStyle = '#93c5fd';
      ctx.font = `700 14px ${FONT_STACK}`;
      ctx.fillText(`PAGE ${pIdx + 1} OF ${validPages.length}`, MARGIN_X + 26, y + 28);
      ctx.fillStyle = '#ffffff';
      ctx.font = `700 23px ${FONT_STACK}`;
      ctx.fillText(displayName.slice(0, 70), MARGIN_X + 26, y + 58);
      ctx.fillStyle = '#cbd5e1';
      ctx.font = `400 14px ${FONT_STACK}`;
      ctx.fillText(String(p.url || '').slice(0, 98), MARGIN_X + 26, y + 80);
      y += 118;

      let noteCounter = 0;
      for (const item of p.items) {
        if (item.type === 'highlight' || item.type === 'underline' || item.type === 'strikethrough') {
          const textFontSize = 20;
          const lineH = 29;
          const innerW = CONTENT_W - 48;
          ctx.font = `400 ${textFontSize}px ${FONT_STACK}`;
          const qLines = wrapTextLines(ctx, item.exact || '', innerW);
          let cLines = [];
          if (item.comment && item.comment.trim()) {
            ctx.font = `italic 17px ${FONT_STACK}`;
            cLines = wrapTextLines(ctx, item.comment.trim(), innerW);
          }
          const cardH = 20 + 24 + qLines.length * lineH + 10 + (cLines.length ? 16 + cLines.length * 24 : 0) + 14;
          ensureSpace(cardH + 12);

          const col = item.color || '#ffeb3b';
          ctx.fillStyle = '#f8fafc';
          ctx.strokeStyle = '#e2e8f0';
          ctx.lineWidth = 1.5;
          roundRectPath(ctx, MARGIN_X, y, CONTENT_W, cardH, 10);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = col;
          roundRectPath(ctx, MARGIN_X, y, 8, cardH, 4);
          ctx.fill();

          const lbl = item.type === 'highlight' ? 'HIGHLIGHT' : item.type === 'underline' ? 'UNDERLINE' : 'STRIKETHROUGH';
          ctx.font = `700 12px ${FONT_STACK}`;
          const bw = ctx.measureText(lbl).width + 16;
          ctx.fillStyle = rgba(col, 0.35);
          roundRectPath(ctx, MARGIN_X + 22, y + 12, bw, 22, 5);
          ctx.fill();
          ctx.fillStyle = '#0f172a';
          ctx.fillText(lbl, MARGIN_X + 30, y + 27);

          let ty = y + 44 + textFontSize;
          ctx.font = `400 ${textFontSize}px ${FONT_STACK}`;
          for (const ln of qLines) {
            const w = ctx.measureText(ln).width;
            if (item.type === 'highlight') {
              ctx.fillStyle = rgba(col, 0.55);
              roundRectPath(ctx, MARGIN_X + 20, ty - textFontSize + 1, Math.min(innerW + 8, w + 8), textFontSize + 7, 4);
              ctx.fill();
            }
            ctx.fillStyle = '#0f172a';
            ctx.fillText(ln, MARGIN_X + 24, ty);
            if (item.type === 'underline') {
              ctx.strokeStyle = col;
              ctx.lineWidth = 3.2;
              ctx.beginPath();
              ctx.moveTo(MARGIN_X + 24, ty + 4);
              ctx.lineTo(MARGIN_X + 24 + w, ty + 4);
              ctx.stroke();
            } else if (item.type === 'strikethrough') {
              ctx.strokeStyle = col;
              ctx.lineWidth = 2.8;
              ctx.beginPath();
              ctx.moveTo(MARGIN_X + 24, ty - 7);
              ctx.lineTo(MARGIN_X + 24 + w, ty - 7);
              ctx.stroke();
            }
            ty += lineH;
          }
          if (cLines.length) {
            const divY = ty - 12;
            ctx.strokeStyle = '#cbd5e1';
            ctx.setLineDash([5, 5]);
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.moveTo(MARGIN_X + 24, divY);
            ctx.lineTo(MARGIN_X + CONTENT_W - 22, divY);
            ctx.stroke();
            ctx.setLineDash([]);
            ctx.font = `italic 17px ${FONT_STACK}`;
            ctx.fillStyle = '#334155';
            let cy = divY + 24;
            for (const ln of cLines) {
              ctx.fillText(ln, MARGIN_X + 24, cy);
              cy += 24;
            }
          }
          y += cardH + 12;
        } else if (item.type === 'note') {
          noteCounter++;
          const innerW = CONTENT_W - 52;
          ctx.font = `400 19px ${FONT_STACK}`;
          const lines = wrapTextLines(ctx, item.text || '(empty note)', innerW);
          const cardH = 52 + lines.length * 27 + 16;
          ensureSpace(cardH + 12);
          ctx.fillStyle = item.color || '#fef08a';
          ctx.strokeStyle = 'rgba(15,23,42,0.2)';
          ctx.lineWidth = 1.5;
          roundRectPath(ctx, MARGIN_X, y, CONTENT_W, cardH, 10);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = 'rgba(15,23,42,0.08)';
          roundRectPath(ctx, MARGIN_X, y, CONTENT_W, 34, 10);
          ctx.fill();
          ctx.fillStyle = '#0f172a';
          ctx.font = `700 14px ${FONT_STACK}`;
          ctx.fillText(`STICKY NOTE #${noteCounter}`, MARGIN_X + 20, y + 22);
          ctx.font = `400 19px ${FONT_STACK}`;
          let ty = y + 60;
          for (const ln of lines) {
            ctx.fillText(ln, MARGIN_X + 22, ty);
            ty += 27;
          }
          y += cardH + 12;
        } else if (item.type === 'text') {
          const innerW = CONTENT_W - 52;
          const fs = Math.max(15, Math.min(32, Math.round((item.fontSize || 15) * 1.3)));
          const weight = item.bold ? '700' : '400';
          const lineH = Math.round(fs * 1.38);
          ctx.font = `${weight} ${fs}px ${FONT_STACK}`;
          const lines = wrapTextLines(ctx, item.text || '(empty text box)', innerW);
          const cardH = 44 + lines.length * lineH + 16;
          ensureSpace(cardH + 12);
          const textColor = item.color || '#0f172a';
          const bg = item.bg === 'card' ? (isLightColor(textColor) ? '#1e293b' : '#ffffff') : '#f8fafc';
          ctx.fillStyle = bg;
          ctx.strokeStyle = '#cbd5e1';
          ctx.lineWidth = 1.5;
          roundRectPath(ctx, MARGIN_X, y, CONTENT_W, cardH, 10);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = isLightColor(bg) ? '#64748b' : '#cbd5e1';
          ctx.font = `700 12px ${FONT_STACK}`;
          ctx.fillText(`TEXT BOX  ·  ${item.fontSize || 15}px${item.bold ? ' Bold' : ''}`, MARGIN_X + 20, y + 24);
          ctx.font = `${weight} ${fs}px ${FONT_STACK}`;
          ctx.fillStyle = textColor;
          let ty = y + 44 + fs * 0.78;
          for (const ln of lines) {
            ctx.fillText(ln, MARGIN_X + 22, ty);
            ty += lineH;
          }
          y += cardH + 12;
        } else if (item.type === 'pen' || item.type === 'marker' || item.type === 'shape') {
          const previewH = 140;
          const cardH = 40 + previewH + 14;
          ensureSpace(cardH + 12);
          ctx.fillStyle = '#ffffff';
          ctx.strokeStyle = '#cbd5e1';
          ctx.lineWidth = 1.5;
          roundRectPath(ctx, MARGIN_X, y, CONTENT_W, cardH, 10);
          ctx.fill();
          ctx.stroke();
          const label = item.type === 'shape' ? `SHAPE (${String(item.shape || '').toUpperCase()})` : item.type === 'marker' ? 'MARKER STROKE' : 'INK STROKE';
          ctx.fillStyle = '#334155';
          ctx.font = `700 12px ${FONT_STACK}`;
          ctx.fillText(`${label}  ·  ${String(item.color || '').toUpperCase()}  ·  ${item.width || 3}px`, MARGIN_X + 20, y + 24);
          ctx.fillStyle = '#f8fafc';
          ctx.strokeStyle = '#e2e8f0';
          roundRectPath(ctx, MARGIN_X + 18, y + 34, CONTENT_W - 36, previewH, 8);
          ctx.fill();
          ctx.stroke();
          drawItemToCanvas(ctx, item, MARGIN_X + 18, y + 34, CONTENT_W - 36, previewH);
          y += cardH + 12;
        }
      }
    });

    const total = canvases.length;
    canvases.forEach((canvas, idx) => {
      const g = canvas.getContext('2d');
      g.fillStyle = '#94a3b8';
      g.font = `500 15px ${FONT_STACK}`;
      const label = `EdgeInk Library  ·  Page ${idx + 1} of ${total}`;
      const w = g.measureText(label).width;
      g.fillText(label, (PAGE_W - w) / 2, PAGE_H - 28);
    });

    return { blob: packCanvasesToPdfBlob(canvases, 0.92), pageCount: total };
  }

  global.EdgeInkAnnotationsPDF = {
    buildAnnotatedPdfBlob,
    buildCombinedFolderPdfBlob,
    buildAnnotatedHtmlReport
  };
})(window);
