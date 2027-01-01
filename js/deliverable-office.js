/* TokenPool v18.0 — Real Office & PDF Engine (DOCX Read/Write + Binary PDF 1.4 Composer)
 * Uses JSZip (already loaded in index.html) for genuine OOXML .docx read/write
 * and pure-JS PDF 1.4 multi-page binary composition for 1-click Persian RTL PDFs.
 */
(function (root) {
  'use strict';

  function xmlEscape(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  function xmlUnescape(str) {
    return String(str == null ? '' : str)
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
      .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
      .replace(/&amp;/g, '&');
  }

  function isRtlText(text) {
    return /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/.test(String(text || ''));
  }

  // ============================================================================
  // 1. REAL .DOCX READER (OOXML via JSZip)
  // ============================================================================
  function extractTextFromWordXml(xml) {
    if (!xml || typeof xml !== 'string') return { text: '', paragraphCount: 0, tableCount: 0 };
    const cleanXml = xml.replace(/<w:tab\b[^>]*\/>/g, '\t').replace(/<w:br\b[^>]*\/>/g, '\n');
    let tableCount = 0;
    const blocks = [];

    // Extract tables first by replacing them with placeholders so order is preserved
    const tableMap = new Map();
    const withoutTables = cleanXml.replace(/<w:tbl\b[\s\S]*?<\/w:tbl>/g, (tblXml) => {
      const token = `__TP_TBL_${tableCount++}__`;
      const rows = [];
      const rowMatches = tblXml.match(/<w:tr\b[\s\S]*?<\/w:tr>/g) || [];
      for (const tr of rowMatches) {
        const cells = [];
        const cellMatches = tr.match(/<w:tc\b[\s\S]*?<\/w:tc>/g) || [];
        for (const tc of cellMatches) {
          const tParts = [];
          const tMatches = tc.match(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g) || [];
          for (const tm of tMatches) {
            const inner = tm.replace(/^<w:t(?:\s[^>]*)?>|<\/w:t>$/g, '');
            tParts.push(xmlUnescape(inner));
          }
          cells.push(tParts.join('').replace(/\s+/g, ' ').trim());
        }
        if (cells.some(Boolean)) rows.push('| ' + cells.join(' | ') + ' |');
      }
      if (rows.length > 1) {
        const cols = (rows[0].match(/\|/g) || []).length - 1;
        if (cols > 0) rows.splice(1, 0, '| ' + Array(cols).fill('---').join(' | ') + ' |');
      }
      tableMap.set(token, rows.join('\n'));
      return `<w:p><w:r><w:t>${token}</w:t></w:r></w:p>`;
    });

    let paragraphCount = 0;
    const pMatches = withoutTables.match(/<w:p\b[\s\S]*?<\/w:p>/g) || [];
    for (const pXml of pMatches) {
      const tParts = [];
      const tMatches = pXml.match(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g) || [];
      for (const tm of tMatches) {
        const inner = tm.replace(/^<w:t(?:\s[^>]*)?>|<\/w:t>$/g, '');
        tParts.push(xmlUnescape(inner));
      }
      const line = tParts.join('').trim();
      if (!line) continue;
      if (tableMap.has(line)) {
        const tblMd = tableMap.get(line);
        if (tblMd) blocks.push(tblMd);
        continue;
      }
      paragraphCount++;
      const styleMatch = pXml.match(/<w:pStyle\s+w:val="([^"]+)"/i);
      const st = styleMatch ? styleMatch[1] : '';
      if (/^Heading1|^Title/i.test(st)) blocks.push('# ' + line);
      else if (/^Heading2/i.test(st)) blocks.push('## ' + line);
      else if (/^Heading3/i.test(st)) blocks.push('### ' + line);
      else blocks.push(line);
    }

    const text = blocks.join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
    return { text, paragraphCount, tableCount };
  }

  async function parseDocxArrayBuffer(arrayBuffer, fileName, JSZipCtor) {
    const JSZipLib = JSZipCtor || (typeof window !== 'undefined' ? window.JSZip : null);
    if (!JSZipLib) throw new Error('کتابخانه JSZip برای خواندن فایل Word بارگذاری نشده است.');
    const zip = await JSZipLib.loadAsync(arrayBuffer);
    const docEntry = zip.file('word/document.xml');
    if (!docEntry) throw new Error(`فایل «${fileName || 'document.docx'}» ساختار معتبر Word (.docx) ندارد.`);

    const parts = [];
    const headerNames = Object.keys(zip.files).filter(k => /^word\/header\d*\.xml$/i.test(k)).sort();
    for (const h of headerNames) {
      const hXml = await zip.file(h).async('string');
      const hRes = extractTextFromWordXml(hXml);
      if (hRes.text) parts.push(hRes.text);
    }

    const mainXml = await docEntry.async('string');
    const mainRes = extractTextFromWordXml(mainXml);
    if (mainRes.text) parts.push(mainRes.text);

    const footerNames = Object.keys(zip.files).filter(k => /^word\/footer\d*\.xml$/i.test(k)).sort();
    for (const f of footerNames) {
      const fXml = await zip.file(f).async('string');
      const fRes = extractTextFromWordXml(fXml);
      if (fRes.text) parts.push(fRes.text);
    }

    const fullText = parts.join('\n\n').trim();
    const wordCount = fullText ? fullText.split(/\s+/).filter(Boolean).length : 0;
    return {
      text: fullText,
      paragraphCount: mainRes.paragraphCount,
      tableCount: mainRes.tableCount,
      wordCount
    };
  }

  // ============================================================================
  // 2. REAL .DOCX WRITER (Genuine RTL Persian OOXML via JSZip)
  // ============================================================================
  function buildInlineRunsXml(text, forceRtl, baseSizeHalfPt) {
    const sz = baseSizeHalfPt || 24; // 12pt
    const tokens = [];
    // Parse **bold** and `code` inline
    const re = /(\*\*[^*]+\*\*|`[^`]+`)/g;
    let lastIdx = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      if (m.index > lastIdx) tokens.push({ kind: 'plain', val: text.slice(lastIdx, m.index) });
      const raw = m[0];
      if (raw.startsWith('**')) tokens.push({ kind: 'bold', val: raw.slice(2, -2) });
      else tokens.push({ kind: 'code', val: raw.slice(1, -1) });
      lastIdx = m.index + raw.length;
    }
    if (lastIdx < text.length) tokens.push({ kind: 'plain', val: text.slice(lastIdx) });
    if (!tokens.length) tokens.push({ kind: 'plain', val: '' });

    return tokens.map(tok => {
      const rtlTag = (forceRtl && tok.kind !== 'code') ? '<w:rtl/>' : '';
      const boldTag = tok.kind === 'bold' ? '<w:b/><w:bCs/>' : '';
      const fontXml = tok.kind === 'code'
        ? '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/>'
        : '<w:rFonts w:ascii="Tahoma" w:hAnsi="Tahoma" w:cs="Tahoma"/>';
      const shdXml = tok.kind === 'code' ? '<w:shd w:val="clear" w:color="auto" w:fill="F1F5F9"/>' : '';
      return `<w:r><w:rPr>${fontXml}${boldTag}${rtlTag}<w:sz w:val="${sz}"/><w:szCs w:val="${sz}"/>${shdXml}</w:rPr><w:t xml:space="preserve">${xmlEscape(tok.val)}</w:t></w:r>`;
    }).join('');
  }

  function buildDocxParagraphXml(text, opts = {}) {
    const rtl = opts.rtl !== undefined ? opts.rtl : isRtlText(text);
    const bidi = rtl ? '<w:bidi/>' : '';
    const jc = opts.align || (rtl ? 'right' : 'left');
    const spacingBefore = opts.spaceBefore != null ? opts.spaceBefore : 60;
    const spacingAfter = opts.spaceAfter != null ? opts.spaceAfter : 140;
    const shd = opts.shading ? `<w:shd w:val="clear" w:color="auto" w:fill="${opts.shading}"/>` : '';
    const pBdr = opts.borderBottom
      ? `<w:pBdr><w:bottom w:val="single" w:sz="8" w:space="4" w:color="${opts.borderBottom}"/></w:pBdr>`
      : '';
    const styleXml = opts.style ? `<w:pStyle w:val="${opts.style}"/>` : '';
    const runs = opts.rawRuns || buildInlineRunsXml(text, rtl, opts.sizeHalfPt || 24);
    return `<w:p><w:pPr>${styleXml}${bidi}<w:jc w:val="${jc}"/><w:spacing w:before="${spacingBefore}" w:after="${spacingAfter}" w:line="320" w:lineRule="auto"/>${shd}${pBdr}</w:pPr>${runs}</w:p>`;
  }

  function buildDocxTableXml(tableLines) {
    const parsedRows = tableLines
      .map(l => l.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim()))
      .filter(cells => cells.length && !cells.every(c => /^:?-{2,}:?$/.test(c)));
    if (!parsedRows.length) return '';
    const rtl = isRtlText(parsedRows[0].join(' '));
    const tblPr = `<w:tblPr>${rtl ? '<w:bidiVisual/>' : ''}<w:tblW w:w="9000" w:type="dxa"/><w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/><w:left w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/><w:right w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="E2E8F0"/><w:insideV w:val="single" w:sz="4" w:space="0" w:color="E2E8F0"/></w:tblBorders></w:tblPr>`;
    const rowsXml = parsedRows.map((cells, rIdx) => {
      const isHeader = rIdx === 0;
      const cellsXml = cells.map(cell => {
        const shd = isHeader ? '<w:shd w:val="clear" w:color="auto" w:fill="F1F5F9"/>' : '';
        const p = buildDocxParagraphXml(isHeader ? `**${cell}**` : cell, { rtl, sizeHalfPt: 21, spaceBefore: 40, spaceAfter: 40 });
        return `<w:tc><w:tcPr>${shd}<w:tcMar><w:top w:w="80" w:type="dxa"/><w:bottom w:w="80" w:type="dxa"/><w:left w:w="120" w:type="dxa"/><w:right w:w="120" w:type="dxa"/></w:tcMar></w:tcPr>${p}</w:tc>`;
      }).join('');
      return `<w:tr>${cellsXml}</w:tr>`;
    }).join('');
    return `<w:tbl>${tblPr}${rowsXml}</w:tbl>`;
  }

  function markdownToDocxBodyXml(title, markdown) {
    const cleanMd = String(markdown || '')
      .replace(/```deliverable-pack[\s\S]*?```/gi, '')
      .replace(/<!--\s*EXPORT_DOC\s*-->/gi, '')
      .replace(/\r\n/g, '\n')
      .trim();
    const docRtl = isRtlText((title || '') + ' ' + cleanMd);
    const bodyParts = [];

    if (title) {
      bodyParts.push(buildDocxParagraphXml(`**${title}**`, {
        rtl: docRtl, sizeHalfPt: 34, spaceBefore: 0, spaceAfter: 200, borderBottom: 'D97757'
      }));
    }

    const lines = cleanMd.split('\n');
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();
      if (!trimmed) { i++; continue; }

      // Fenced code block
      if (trimmed.startsWith('```')) {
        const codeLines = [];
        i++;
        while (i < lines.length && !lines[i].trim().startsWith('```')) {
          codeLines.push(lines[i]);
          i++;
        }
        i++; // skip closing fence
        const codeText = codeLines.join('\n');
        const runs = codeLines.map((cl, idx) =>
          `<w:r><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:sz w:val="19"/><w:szCs w:val="19"/></w:rPr><w:t xml:space="preserve">${xmlEscape(cl)}</w:t>${idx < codeLines.length - 1 ? '<w:br/>' : ''}</w:r>`
        ).join('');
        bodyParts.push(buildDocxParagraphXml(codeText, { rtl: false, align: 'left', shading: 'F8FAFC', rawRuns: runs, spaceBefore: 80, spaceAfter: 120 }));
        continue;
      }

      // Markdown table
      if (trimmed.startsWith('|') && trimmed.endsWith('|')) {
        const tblLines = [];
        while (i < lines.length && lines[i].trim().startsWith('|') && lines[i].trim().endsWith('|')) {
          tblLines.push(lines[i]);
          i++;
        }
        const tblXml = buildDocxTableXml(tblLines);
        if (tblXml) bodyParts.push(tblXml);
        continue;
      }

      // Headings
      const hMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
      if (hMatch) {
        const lvl = hMatch[1].length;
        const hText = hMatch[2].trim();
        const sz = lvl === 1 ? 30 : lvl === 2 ? 26 : 24;
        bodyParts.push(buildDocxParagraphXml(`**${hText}**`, {
          rtl: isRtlText(hText) || docRtl,
          sizeHalfPt: sz,
          spaceBefore: 180,
          spaceAfter: 100,
          borderBottom: lvl <= 2 ? 'E2E8F0' : ''
        }));
        i++;
        continue;
      }

      // Bullet or numbered list
      const listMatch = trimmed.match(/^([-*•]|\d+[.)])\s+(.+)$/);
      if (listMatch) {
        const bullet = listMatch[1].match(/\d/) ? listMatch[1] : '•';
        const itemText = `${bullet} ${listMatch[2]}`;
        bodyParts.push(buildDocxParagraphXml(itemText, {
          rtl: isRtlText(itemText) || docRtl,
          sizeHalfPt: 23,
          spaceBefore: 40,
          spaceAfter: 80
        }));
        i++;
        continue;
      }

      // Regular paragraph
      bodyParts.push(buildDocxParagraphXml(trimmed, {
        rtl: isRtlText(trimmed) || docRtl,
        sizeHalfPt: 23
      }));
      i++;
    }

    return bodyParts.join('');
  }

  async function buildDocxUint8FromMarkdown(title, markdown, JSZipCtor) {
    const JSZipLib = JSZipCtor || (typeof window !== 'undefined' ? window.JSZip : null);
    if (!JSZipLib) throw new Error('کتابخانه JSZip برای ساخت فایل Word بارگذاری نشده است.');

    const zip = new JSZipLib();
    const bodyXml = markdownToDocxBodyXml(title, markdown);

    zip.file('[Content_Types].xml',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
      '</Types>'
    );

    zip.file('_rels/.rels',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
      '</Relationships>'
    );

    zip.file('word/_rels/document.xml.rels',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
      '</Relationships>'
    );

    zip.file('word/styles.xml',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Tahoma" w:hAnsi="Tahoma" w:cs="Tahoma"/><w:sz w:val="23"/><w:szCs w:val="23"/></w:rPr></w:rPrDefault></w:docDefaults>' +
      '</w:styles>'
    );

    zip.file('word/document.xml',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      '<w:body>' +
      bodyXml +
      '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"/><w:bidi/></w:sectPr>' +
      '</w:body></w:document>'
    );

    return await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 } });
  }

  // ============================================================================
  // 3. PURE-JS BINARY PDF 1.4 MULTI-PAGE COMPOSER (Flawless Persian RTL + KaTeX)
  // ============================================================================
  function buildPdfBytesFromJpegPages(pages) {
    // pages: [{ jpegBytes: Uint8Array, widthPx: number, heightPx: number }]
    if (!Array.isArray(pages) || !pages.length) throw new Error('صفحه‌ای برای ساخت PDF وجود ندارد.');
    const enc = new TextEncoder();
    const chunks = [];
    const offsets = [0]; // object 0
    let byteLen = 0;

    function pushStr(s) {
      const b = enc.encode(s);
      chunks.push(b);
      byteLen += b.length;
    }
    function pushBytes(b) {
      chunks.push(b);
      byteLen += b.length;
    }
    function beginObj(num) {
      offsets[num] = byteLen;
      pushStr(`${num} 0 obj\n`);
    }

    pushStr('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');

    // Object 1: Catalog, Object 2: Pages
    const totalPages = pages.length;
    const pageObjNums = [];
    for (let i = 0; i < totalPages; i++) pageObjNums.push(3 + i * 3);

    beginObj(1);
    pushStr('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

    beginObj(2);
    pushStr(`<< /Type /Pages /Count ${totalPages} /Kids [${pageObjNums.map(n => `${n} 0 R`).join(' ')}] >>\nendobj\n`);

    // A4 points: 595.28 x 841.89
    const pageW = 595.28;
    const pageH = 841.89;
    const margin = 28;
    const maxDrawW = pageW - margin * 2;
    const maxDrawH = pageH - margin * 2;

    for (let i = 0; i < totalPages; i++) {
      const p = pages[i];
      const pageObj = 3 + i * 3;
      const imgObj = pageObj + 1;
      const contentObj = pageObj + 2;

      const aspect = (p.widthPx || 1240) / Math.max(1, p.heightPx || 1754);
      let drawW = maxDrawW;
      let drawH = drawW / aspect;
      if (drawH > maxDrawH) {
        drawH = maxDrawH;
        drawW = drawH * aspect;
      }
      const x = ((pageW - drawW) / 2).toFixed(2);
      const y = (pageH - margin - drawH).toFixed(2);
      const contentStream = `q\n${drawW.toFixed(2)} 0 0 ${drawH.toFixed(2)} ${x} ${y} cm\n/Im${i} Do\nQ\n`;
      const contentBytes = enc.encode(contentStream);

      beginObj(pageObj);
      pushStr(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Resources << /XObject << /Im${i} ${imgObj} 0 R >> >> /Contents ${contentObj} 0 R >>\nendobj\n`);

      beginObj(imgObj);
      pushStr(`<< /Type /XObject /Subtype /Image /Width ${p.widthPx} /Height ${p.heightPx} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpegBytes.length} >>\nstream\n`);
      pushBytes(p.jpegBytes);
      pushStr('\nendstream\nendobj\n');

      beginObj(contentObj);
      pushStr(`<< /Length ${contentBytes.length} >>\nstream\n`);
      pushBytes(contentBytes);
      pushStr('endstream\nendobj\n');
    }

    const xrefPos = byteLen;
    const totalObjs = 3 + totalPages * 3;
    pushStr(`xref\n0 ${totalObjs}\n0000000000 65535 f \n`);
    for (let obj = 1; obj < totalObjs; obj++) {
      pushStr(String(offsets[obj]).padStart(10, '0') + ' 00000 n \n');
    }
    pushStr(`trailer\n<< /Size ${totalObjs} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`);

    const out = new Uint8Array(byteLen);
    let pos = 0;
    for (const c of chunks) {
      out.set(c, pos);
      pos += c.length;
    }
    return out;
  }

  function dataUrlToUint8(dataUrl) {
    const b64 = String(dataUrl || '').split(',')[1] || '';
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  async function renderHtmlToPdfUint8(innerHtml, title) {
    if (typeof document === 'undefined' || typeof window === 'undefined' || typeof window.html2canvas !== 'function') {
      return null;
    }
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;left:-99999px;top:0;width:794px;background:#ffffff;color:#111827;direction:rtl;text-align:right;font-family:Vazirmatn,Tahoma,sans-serif;line-height:1.85;font-size:13.5px;padding:34px 36px;box-sizing:border-box;z-index:-1;';
    host.innerHTML =
      `<style>
        .tp-pdf-root h1,.tp-pdf-root h2,.tp-pdf-root h3{color:#0f172a;font-weight:700;margin:14px 0 8px;}
        .tp-pdf-root h1{font-size:19px;border-bottom:2px solid #d97757;padding-bottom:8px;margin-top:0;}
        .tp-pdf-root h2{font-size:16px;border-bottom:1px solid #e2e8f0;padding-bottom:4px;}
        .tp-pdf-root h3{font-size:14.5px;}
        .tp-pdf-root p{margin:6px 0 10px;}
        .tp-pdf-root table{border-collapse:collapse;width:100%;margin:10px 0;font-size:12.5px;}
        .tp-pdf-root th,.tp-pdf-root td{border:1px solid #cbd5e1;padding:6px 8px;text-align:right;color:#111827;}
        .tp-pdf-root th{background:#f1f5f9;font-weight:700;}
        .tp-pdf-root pre,.tp-pdf-root code{font-family:Consolas,monospace;direction:ltr;text-align:left;background:#f8fafc;color:#0f172a;border-radius:6px;}
        .tp-pdf-root pre{padding:8px 10px;border:1px solid #e2e8f0;white-space:pre-wrap;word-break:break-word;font-size:11.5px;}
        .tp-pdf-root .math-display{background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:12px 14px;margin:10px 0;direction:ltr;text-align:center;line-height:1.25!important;}
        .tp-pdf-root .katex{direction:ltr!important;unicode-bidi:isolate!important;line-height:1.2!important;font-size:1.05em!important;}
        .tp-pdf-root .katex *{direction:ltr!important;line-height:1.2!important;}
        .tp-pdf-root .katex .frac-line{border-bottom:none!important;background-color:#111827!important;height:1.15px!important;min-height:1.15px!important;display:inline-block!important;position:relative!important;top:0.18em!important;}
        .tp-pdf-root .katex .fbox,.tp-pdf-root .katex .enclosing{border:1px solid #334155!important;padding:3px 7px!important;display:inline-block!important;box-sizing:border-box!important;}
        .tp-pdf-root .katex .sqrt > .root{margin-left:0.15em!important;}
        .tp-pdf-root .callout-card{border-right:3.5px solid #d97757;background:#fff7ed;color:#1e293b;padding:8px 12px;border-radius:6px;margin:8px 0;}
        .tp-pdf-root img{max-width:100%;height:auto;border-radius:6px;margin:8px auto;display:block;}
        .tp-pdf-root .block-reply-btn,.tp-pdf-root .code-copy-btn,.tp-pdf-root .math-copy-btn,.tp-pdf-root [data-copy-table],.tp-pdf-root .followup-chip,.tp-pdf-root .quiz-card,.tp-pdf-root .deliverable-pack-card{display:none!important;}
      </style>
      <div class="tp-pdf-root">
        <div style="display:flex;justify-content:space-between;align-items:baseline;border-bottom:2px solid #d97757;padding-bottom:8px;margin-bottom:16px;">
          <div style="font-size:17px;font-weight:800;color:#0f172a;">${xmlEscape(title || 'خروجی علمی - استخر توکن')}</div>
          <div style="font-size:11px;color:#64748b;">استخر توکن سازمانی</div>
        </div>
        ${innerHtml}
      </div>`;
    document.body.appendChild(host);
    try {
      if (document.fonts && document.fonts.ready) await document.fonts.ready;
      const fullCanvas = await window.html2canvas(host, {
        scale: 1.85,
        useCORS: true,
        backgroundColor: '#ffffff',
        logging: false,
        windowWidth: 794
      });

      // Collect atomic block boundaries in canvas coordinates so page breaks never slice text or equations in half
      const rootRect = host.getBoundingClientRect();
      const scaleY = fullCanvas.height / Math.max(1, host.scrollHeight || rootRect.height || 1);
      const blockBounds = [];
      const atomicEls = host.querySelectorAll('.tp-pdf-root > *, .tp-pdf-root p, .tp-pdf-root h1, .tp-pdf-root h2, .tp-pdf-root h3, .tp-pdf-root .math-display, .tp-pdf-root table, .tp-pdf-root pre, .tp-pdf-root figure, .tp-pdf-root li, .tp-pdf-root .callout-card');
      atomicEls.forEach(el => {
        const r = el.getBoundingClientRect();
        if (r.height > 4 && r.height < 900) {
          blockBounds.push({
            top: Math.max(0, Math.floor((r.top - rootRect.top) * scaleY)),
            bottom: Math.min(fullCanvas.height, Math.ceil((r.bottom - rootRect.top) * scaleY))
          });
        }
      });

      const pageCanvasW = fullCanvas.width;
      const pageCanvasH = Math.round(pageCanvasW * (841.89 / 595.28));
      const pages = [];
      let y = 0;
      let guard = 0;
      while (y < fullCanvas.height && guard++ < 60) {
        let endY = Math.min(fullCanvas.height, y + pageCanvasH);
        if (endY < fullCanvas.height) {
          let bestCut = endY;
          for (const b of blockBounds) {
            if (b.top > y + 120 && b.top < bestCut && b.bottom > endY) {
              bestCut = Math.max(y + 120, b.top - 8);
            }
          }
          endY = bestCut;
        }
        const sliceH = Math.max(1, endY - y);
        const pageCanvas = document.createElement('canvas');
        pageCanvas.width = pageCanvasW;
        pageCanvas.height = sliceH;
        const ctx = pageCanvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, pageCanvasW, sliceH);
        ctx.drawImage(fullCanvas, 0, y, pageCanvasW, sliceH, 0, 0, pageCanvasW, sliceH);
        pages.push({ canvas: pageCanvas, widthPx: pageCanvasW, heightPx: sliceH });
        y = endY;
      }
      const totalP = pages.length;
      const finalPages = pages.map((pg, idx) => {
        const footerH = 38;
        const outC = document.createElement('canvas');
        outC.width = pg.widthPx;
        outC.height = pg.heightPx + footerH;
        const octx = outC.getContext('2d');
        octx.fillStyle = '#ffffff';
        octx.fillRect(0, 0, outC.width, outC.height);
        octx.drawImage(pg.canvas, 0, 0);
        octx.strokeStyle = '#e2e8f0';
        octx.lineWidth = 1;
        octx.beginPath();
        octx.moveTo(40, pg.heightPx + 8);
        octx.lineTo(outC.width - 40, pg.heightPx + 8);
        octx.stroke();
        octx.fillStyle = '#64748b';
        octx.font = '600 18px Vazirmatn, Tahoma, sans-serif';
        octx.textAlign = 'center';
        octx.fillText(`صفحه ${idx + 1} از ${totalP}`, outC.width / 2, pg.heightPx + 29);
        return {
          jpegBytes: dataUrlToUint8(outC.toDataURL('image/jpeg', 0.90)),
          widthPx: outC.width,
          heightPx: outC.height
        };
      });
      return buildPdfBytesFromJpegPages(finalPages);
    } finally {
      host.remove();
    }
  }

  const api = {
    extractTextFromWordXml,
    parseDocxArrayBuffer,
    buildDocxUint8FromMarkdown,
    buildPdfBytesFromJpegPages,
    renderHtmlToPdfUint8
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.TokenPoolOffice = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
