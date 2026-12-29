/* Zero-dependency pure-JS PDF 1.4 exporter for EdgeInk stitched screenshots */
(function (global) {
  'use strict';

  function base64ToBytes(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes;
  }

  function asciiBytes(str) {
    const out = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i++) {
      out[i] = str.charCodeAt(i) & 0xff;
    }
    return out;
  }

  function concatUint8(chunks) {
    let total = 0;
    for (const c of chunks) total += c.length;
    const out = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      out.set(c, offset);
      offset += c.length;
    }
    return out;
  }

  function canvasToJpegBytes(canvas, quality = 0.92) {
    const dataUrl = canvas.toDataURL('image/jpeg', quality);
    const b64 = dataUrl.split(',')[1];
    return base64ToBytes(b64);
  }

  /**
   * Builds a valid PDF Blob from an array of HTMLCanvasElement chunks.
   * Each chunk is placed onto a cleanly proportioned PDF page (respecting PDF 14,400pt max side).
   * If a chunk is very tall, it is sliced cleanly into crisp readable A4-proportioned pages
   * or seamless single tall pages when <= 6,000pt tall.
   */
  function buildPdfFromCanvases(canvases, opts = {}) {
    const mode = opts.mode || 'paged'; // 'paged' | 'continuous'
    const quality = opts.quality || 0.92;
    const pages = []; // { widthPx, heightPx, jpegBytes, ptW, ptH }

    for (const srcCanvas of canvases) {
      const cw = srcCanvas.width;
      const ch = srcCanvas.height;
      if (cw <= 0 || ch <= 0) continue;

      if (mode === 'continuous') {
        // Fit width to 612pt (8.5in) and slice only if taller than PDF 14000pt limit
        const ptW = 612;
        const scalePt = ptW / cw;
        const maxSlicePx = Math.floor(13500 / scalePt);

        let y = 0;
        while (y < ch) {
          const sh = Math.min(maxSlicePx, ch - y);
          const slice = document.createElement('canvas');
          slice.width = cw;
          slice.height = sh;
          const sctx = slice.getContext('2d');
          sctx.fillStyle = '#ffffff';
          sctx.fillRect(0, 0, cw, sh);
          sctx.drawImage(srcCanvas, 0, y, cw, sh, 0, 0, cw, sh);
          pages.push({
            widthPx: cw,
            heightPx: sh,
            ptW: Number(ptW.toFixed(2)),
            ptH: Number((sh * scalePt).toFixed(2)),
            jpegBytes: canvasToJpegBytes(slice, quality)
          });
          y += sh;
        }
      } else {
        // Clean US Letter-proportioned pages (612 x 792 pt)
        const ptW = 612;
        const ptH = 792;
        const sliceH = Math.round((cw * ptH) / ptW);
        let y = 0;
        while (y < ch) {
          const sh = Math.min(sliceH, ch - y);
          const slice = document.createElement('canvas');
          slice.width = cw;
          slice.height = sh;
          const sctx = slice.getContext('2d');
          sctx.fillStyle = '#ffffff';
          sctx.fillRect(0, 0, cw, sh);
          sctx.drawImage(srcCanvas, 0, y, cw, sh, 0, 0, cw, sh);
          const renderH = Number(((sh / sliceH) * ptH).toFixed(2));
          pages.push({
            widthPx: cw,
            heightPx: sh,
            ptW,
            ptH: Math.max(renderH, 20),
            jpegBytes: canvasToJpegBytes(slice, quality)
          });
          y += sh;
        }
      }
    }

    if (!pages.length) {
      throw new Error('No screenshot data available to export as PDF.');
    }

    // Object numbering:
    // 1: Catalog
    // 2: Pages
    // For each page i (0..N-1):
    //   imgObj = 3 + i*3
    //   cntObj = 4 + i*3
    //   pgObj  = 5 + i*3
    const chunks = [];
    const offsets = [0]; // 1-indexed
    let bytePos = 0;

    function pushBytes(u8) {
      chunks.push(u8);
      bytePos += u8.length;
    }

    function pushAscii(s) {
      pushBytes(asciiBytes(s));
    }

    function startObj(objNum) {
      offsets[objNum] = bytePos;
      pushAscii(`${objNum} 0 obj\n`);
    }

    pushAscii('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');

    const pageRefs = pages.map((_, i) => `${5 + i * 3} 0 R`).join(' ');

    startObj(1);
    pushAscii('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

    startObj(2);
    pushAscii(`<< /Type /Pages /Kids [ ${pageRefs} ] /Count ${pages.length} >>\nendobj\n`);

    pages.forEach((p, i) => {
      const imgObj = 3 + i * 3;
      const cntObj = 4 + i * 3;
      const pgObj = 5 + i * 3;

      // Image XObject (DCTDecode JPEG)
      startObj(imgObj);
      pushAscii(
        `<< /Type /XObject /Subtype /Image /Width ${p.widthPx} /Height ${p.heightPx} ` +
          `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpegBytes.length} >>\nstream\n`
      );
      pushBytes(p.jpegBytes);
      pushAscii('\nendstream\nendobj\n');

      // Content stream
      const streamBody = `q\n${p.ptW} 0 0 ${p.ptH} 0 0 cm\n/Im0 Do\nQ\n`;
      startObj(cntObj);
      pushAscii(`<< /Length ${streamBody.length} >>\nstream\n${streamBody}endstream\nendobj\n`);

      // Page object
      startObj(pgObj);
      pushAscii(
        `<< /Type /Page /Parent 2 0 R /MediaBox [ 0 0 ${p.ptW} ${p.ptH} ] ` +
          `/Resources << /XObject << /Im0 ${imgObj} 0 R >> >> /Contents ${cntObj} 0 R >>\nendobj\n`
      );
    });

    const totalObjs = 2 + pages.length * 3;
    const xrefStart = bytePos;
    pushAscii(`xref\n0 ${totalObjs + 1}\n`);
    pushAscii('0000000000 65535 f \n');
    for (let objNum = 1; objNum <= totalObjs; objNum++) {
      const off = String(offsets[objNum]).padStart(10, '0');
      pushAscii(`${off} 00000 n \n`);
    }

    pushAscii(
      `trailer\n<< /Size ${totalObjs + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`
    );

    return {
      blob: new Blob([concatUint8(chunks)], { type: 'application/pdf' }),
      pageCount: pages.length
    };
  }

  global.EdgeInkPDF = { buildPdfFromCanvases };
})(window);
