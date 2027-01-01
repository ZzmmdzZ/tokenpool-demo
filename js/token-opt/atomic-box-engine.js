/* TokenPool v19.0 — Atomic Box Engine (Student-First Input/Output Boxing + Lazy 200p Book Vision + Image Slicing)
 * 1. Splits uploaded exam/homework PDFs/DOCX into discrete Question/Section Boxes ([Q1], [Q2], ..., [Q20])
 *    so targeting Q3 sends ONLY Q3 (~85-95% fewer input tokens).
 * 2. Splits multi-question AI solutions into discrete Output Boxes so "Ask about this question" targets ONLY that box,
 *    while PDF/DOCX export stitches all boxes seamlessly into one cohesive academic document.
 * 3. Lazy Book Mode for large PDFs (> 15 pages, e.g., 200-page textbooks): 0 upfront Vision calls;
 *    builds local chapter/page index and triggers Vision ONLY on-demand for the exact requested page(s).
 * 4. Whitespace-aware horizontal image slicer for tall multi-question exam screenshots.
 */
(function (root) {
  'use strict';

  const PERSIAN_DIGITS = { '۰':'0','۱':'1','۲':'2','۳':'3','۴':'4','۵':'5','۶':'6','۷':'7','۸':'8','۹':'9','٠':'0','١':'1','٢':'2','٣':'3','٤':'4','٥':'5','٦':'6','٧':'7','٨':'8','٩':'9' };

  function toAsciiDigits(str) {
    return String(str || '').replace(/[۰-۹٠-٩]/g, ch => PERSIAN_DIGITS[ch] || ch);
  }

  function estTokens(text) {
    const s = String(text || '');
    if (!s) return 0;
    const persianChars = (s.match(/[\u0600-\u06FF]/g) || []).length;
    const otherChars = s.length - persianChars;
    return Math.ceil(persianChars / 1.9 + otherChars / 3.8);
  }

  // ============================================================================
  // 1. ATOMIC INPUT BOXING (Question / Exercise / Section Segmentation)
  // ============================================================================
  function splitDocumentIntoAtomicBoxes(rawText, sourceName) {
    const text = String(rawText || '').replace(/\r\n/g, '\n').trim();
    if (!text) return { boxes: [], mode: 'empty', totalChars: 0, totalTokensEst: 0 };

    const lines = text.split('\n');
    const boxes = [];
    let currentPage = 1;
    let current = null;

    // Matches: سؤال ۱ / سوال 2 / تمرین ۳ / مسئله ۴ / Question 5 / Problem 6 / Q7 / ۱) / 1.
    const qHeaderRe = /^(?:#{1,3}\s*)?(?:\*\*)?(?:س[وؤ]ال|تمرین|مس[ئا]له|پرسش|question|problem|exercise|q)\s*([۰-۹٠-٩0-9]{1,3})\s*[:.)\-–—]?(?:\*\*)?\s*(.*)$/i;
    const secHeaderRe = /^(?:#{1,3}\s*)?(?:\*\*)?(?:فصل|بخش|درس|مبحث|chapter|section|unit)\s*([۰-۹٠-٩0-9]{1,3})\s*[:.)\-–—]?(?:\*\*)?\s*(.*)$/i;
    const pageTagRe = /^\[(?:صفحه|P|page)\s*([۰-۹٠-٩0-9]+)\]/i;

    function flush() {
      if (!current) return;
      const body = current.lines.join('\n').trim();
      if (body.length > 0) {
        boxes.push({
          boxId: current.boxId,
          kind: current.kind,
          num: current.num,
          label: current.label,
          source: sourceName || 'file',
          page: current.page,
          pageEnd: currentPage,
          text: body,
          charCount: body.length,
          tokenEst: estTokens(body)
        });
      }
      current = null;
    }

    for (const rawLine of lines) {
      const line = rawLine.trim();
      const pm = line.match(pageTagRe);
      if (pm) {
        currentPage = Number(toAsciiDigits(pm[1])) || currentPage;
        if (current) current.lines.push(rawLine);
        continue;
      }

      const qm = line.match(qHeaderRe);
      if (qm) {
        flush();
        const num = Number(toAsciiDigits(qm[1])) || (boxes.length + 1);
        current = {
          boxId: `Q${num}`,
          kind: 'question',
          num,
          label: `سؤال ${num}`,
          page: currentPage,
          lines: [rawLine]
        };
        continue;
      }

      const sm = line.match(secHeaderRe);
      if (sm && (!current || current.kind !== 'question')) {
        flush();
        const num = Number(toAsciiDigits(sm[1])) || (boxes.length + 1);
        const subtitle = (sm[2] || '').trim().slice(0, 40);
        current = {
          boxId: `S${num}`,
          kind: 'section',
          num,
          label: subtitle ? `فصل ${num}: ${subtitle}` : `فصل ${num}`,
          page: currentPage,
          lines: [rawLine]
        };
        continue;
      }

      if (!current) {
        current = {
          boxId: 'INTRO',
          kind: 'intro',
          num: 0,
          label: 'مقدمه / کلیات',
          page: currentPage,
          lines: []
        };
      }
      current.lines.push(rawLine);
    }
    flush();

    // Deduplicate boxIds cleanly if repeated (e.g., two Q1s across sections)
    const seen = new Map();
    for (const b of boxes) {
      const c = seen.get(b.boxId) || 0;
      seen.set(b.boxId, c + 1);
      if (c > 0) b.boxId = `${b.boxId}_${c + 1}`;
    }

    const qCount = boxes.filter(b => b.kind === 'question').length;
    const sCount = boxes.filter(b => b.kind === 'section').length;
    const mode = qCount >= 2 ? 'questions' : (sCount >= 2 ? 'sections' : 'single');
    const totalChars = boxes.reduce((s, b) => s + b.charCount, 0);
    const totalTokensEst = boxes.reduce((s, b) => s + b.tokenEst, 0);
    return { boxes, mode, questionCount: qCount, sectionCount: sCount, totalChars, totalTokensEst };
  }

  // Select ONLY the exact boxes matching a user's query (e.g. "سؤال ۳ رو حل کن" -> ONLY Q3!)
  function selectTargetBoxes(boxes, query) {
    if (!Array.isArray(boxes) || !boxes.length) return { selected: [], isTargeted: false, savedPct: 0 };
    const q = toAsciiDigits(String(query || ''));

    // Check explicit question numbers: "سوال 3", "سوالات 2 و 4", "Q5", "تمرین 1 تا 3"
    const wantedNums = new Set();
    const rangeRe = /(?:س[وؤ]ال(?:ات)?|تمرین(?:ات|های)?|مس[ئا]له|question|problem|q)\s*(\d{1,3})\s*(?:تا|الی|-|to)\s*(\d{1,3})/gi;
    let m;
    while ((m = rangeRe.exec(q)) !== null) {
      const a = Number(m[1]), b = Number(m[2]);
      for (let k = Math.min(a, b); k <= Math.max(a, b) && k <= a + 30; k++) wantedNums.add(k);
    }
    const listRe = /(?:س[وؤ]ال(?:ات)?|تمرین(?:ات|های)?|مس[ئا]له|question|problem|q)\s*([0-9]+(?:\s*(?:و|,|،)\s*[0-9]+)*)/gi;
    while ((m = listRe.exec(q)) !== null) {
      const nums = m[1].match(/\d+/g) || [];
      nums.forEach(n => wantedNums.add(Number(n)));
    }
    // Check explicit boxId tag like [Q3] or #Q3
    const tagRe = /\[?Q(\d{1,3})\]?/gi;
    while ((m = tagRe.exec(q)) !== null) wantedNums.add(Number(m[1]));

    if (wantedNums.size > 0) {
      const matched = boxes.filter(b => b.kind === 'question' && wantedNums.has(b.num));
      if (matched.length > 0) {
        const fullTok = boxes.reduce((s, b) => s + (b.tokenEst || 0), 0) || 1;
        const selTok = matched.reduce((s, b) => s + (b.tokenEst || 0), 0);
        const savedPct = Math.max(0, Math.round((1 - selTok / fullTok) * 100));
        return { selected: matched, isTargeted: true, wantedNums: [...wantedNums], savedPct };
      }
    }

    // Check explicit page range for textbooks: "صفحه 47 تا 49"
    const wantedPages = new Set();
    const pRangeRe = /(?:صفحه|صفحات|page|p\.?)\s*(\d{1,4})\s*(?:تا|الی|-|to)\s*(\d{1,4})/gi;
    while ((m = pRangeRe.exec(q)) !== null) {
      const a = Number(m[1]), b = Number(m[2]);
      for (let k = Math.min(a, b); k <= Math.max(a, b) && k <= a + 20; k++) wantedPages.add(k);
    }
    const pSingleRe = /(?:صفحه|صفحات|page|p\.?)\s*(\d{1,4})/gi;
    while ((m = pSingleRe.exec(q)) !== null) wantedPages.add(Number(m[1]));

    if (wantedPages.size > 0) {
      const matched = boxes.filter(b => {
        for (const p of wantedPages) {
          if (p >= b.page && p <= (b.pageEnd || b.page)) return true;
        }
        return false;
      });
      if (matched.length > 0) {
        const fullTok = boxes.reduce((s, b) => s + (b.tokenEst || 0), 0) || 1;
        const selTok = matched.reduce((s, b) => s + (b.tokenEst || 0), 0);
        const savedPct = Math.max(0, Math.round((1 - selTok / fullTok) * 100));
        return { selected: matched, isTargeted: true, wantedPages: [...wantedPages], savedPct };
      }
    }

    return { selected: boxes, isTargeted: false, savedPct: 0 };
  }

  // ============================================================================
  // 2. LAZY ON-DEMAND VISION PLANNER FOR LARGE BOOKS (e.g. 200-Page Textbooks)
  // ============================================================================
  function planLazyBookVision({ pageCount, scannedPageNums, userMaxUpfront = 12, query = '' }) {
    const isLargeBook = pageCount > 15;
    const scanned = Array.isArray(scannedPageNums) ? [...new Set(scannedPageNums)].sort((a, b) => a - b) : [];

    // For large textbooks (> 15 pages), Vision is strictly LAZY / ON-DEMAND (0 upfront!)
    if (isLargeBook && !String(query || '').trim()) {
      return {
        isLargeBook: true,
        upfrontVisionPages: [],
        deferredVisionPages: scanned,
        reason: `حالت کتاب حجیم (${pageCount} صفحه): پردازش Vision به صورت تنبل و فقط برای صفحات درخواستی شما انجام می‌شود (۰ توکن پیش‌مصرف).`
      };
    }

    if (isLargeBook && query) {
      const q = toAsciiDigits(query);
      const reqPages = new Set();
      let m;
      const pRangeRe = /(?:صفحه|صفحات|page|p\.?)\s*(\d{1,4})\s*(?:تا|الی|-|to)\s*(\d{1,4})/gi;
      while ((m = pRangeRe.exec(q)) !== null) {
        const a = Number(m[1]), b = Number(m[2]);
        for (let k = Math.min(a, b); k <= Math.max(a, b) && k <= a + 8; k++) reqPages.add(k);
      }
      const pSingleRe = /(?:صفحه|صفحات|page|p\.?)\s*(\d{1,4})/gi;
      while ((m = pSingleRe.exec(q)) !== null) reqPages.add(Number(m[1]));

      const targetScanned = scanned.filter(p => reqPages.has(p)).slice(0, 6);
      return {
        isLargeBook: true,
        upfrontVisionPages: targetScanned,
        deferredVisionPages: scanned.filter(p => !targetScanned.includes(p)),
        reason: targetScanned.length
          ? `فقط ${targetScanned.length} صفحه اسکن‌شده درخواستی (${targetScanned.join('، ')}) به Vision ارسال شد.`
          : 'پاسخ از متن بومی کتاب استخراج شد (۰ تماس Vision).'
      };
    }

    const cap = Math.max(0, Math.min(20, Number(userMaxUpfront) || 12));
    return {
      isLargeBook: false,
      upfrontVisionPages: scanned.slice(0, cap),
      deferredVisionPages: scanned.slice(cap),
      reason: `حالت جزوه/برگه (${pageCount} صفحه): حداکثر ${cap} صفحه نیازمند Vision پردازش می‌شود.`
    };
  }

  // ============================================================================
  // 3. OUTPUT SOLUTION BOXING (Box-by-Box Storage + Seamless Unified Export)
  // ============================================================================
  function splitOutputIntoSolutionBoxes(markdown) {
    const md = String(markdown || '').replace(/\r\n/g, '\n').trim();
    if (!md) return [];
    const res = splitDocumentIntoAtomicBoxes(md, 'solution');
    if (res.boxes.length >= 2) return res.boxes;

    // Fallback: split by H2/H3 headings if not numbered questions
    const hParts = md.split(/(?=^#{2,3}\s+)/m).map(s => s.trim()).filter(Boolean);
    if (hParts.length >= 2) {
      return hParts.map((part, idx) => {
        const firstLine = part.split('\n')[0].replace(/^#{1,3}\s*/, '').trim();
        return {
          boxId: `B${idx + 1}`,
          kind: 'section',
          num: idx + 1,
          label: firstLine.slice(0, 48) || `بخش ${idx + 1}`,
          text: part,
          charCount: part.length,
          tokenEst: estTokens(part)
        };
      });
    }
    return [{
      boxId: 'B1',
      kind: 'single',
      num: 1,
      label: 'پاسخ کامل',
      text: md,
      charCount: md.length,
      tokenEst: estTokens(md)
    }];
  }

  function stitchBoxesForExport(boxes, opts = {}) {
    if (!Array.isArray(boxes) || !boxes.length) return '';
    const sep = opts.separator || '\n\n';
    return boxes.map(b => String(b.text || '').trim()).filter(Boolean).join(sep);
  }

  // ============================================================================
  // 4. IMAGE WHITESPACE SLICER (Browser Canvas — splits tall exam images into boxes)
  // ============================================================================
  function sliceTallImageCanvas(canvas, maxSlices = 6) {
    if (!canvas || !canvas.getContext || canvas.height < 1100) return [];
    const ctx = canvas.getContext('2d');
    const w = canvas.width, h = canvas.height;
    const imgData = ctx.getImageData(0, 0, w, h).data;

    // Scan every 4th row to find horizontal white bands (blank space between questions)
    const rowIsBlank = [];
    for (let y = 0; y < h; y += 4) {
      let darkPixels = 0;
      for (let x = 0; x < w; x += 6) {
        const idx = (y * w + x) * 4;
        const lum = 0.299 * imgData[idx] + 0.587 * imgData[idx + 1] + 0.114 * imgData[idx + 2];
        if (lum < 230) darkPixels++;
      }
      rowIsBlank.push({ y, blank: darkPixels < Math.max(3, (w / 6) * 0.008) });
    }

    // Find wide blank bands (>= 28px tall) as natural cut points
    const cuts = [0];
    let blankStart = -1;
    for (const r of rowIsBlank) {
      if (r.blank) {
        if (blankStart < 0) blankStart = r.y;
      } else if (blankStart >= 0) {
        const bandH = r.y - blankStart;
        const mid = Math.round((blankStart + r.y) / 2);
        if (bandH >= 28 && mid - cuts[cuts.length - 1] >= 260 && h - mid >= 220) {
          cuts.push(mid);
        }
        blankStart = -1;
      }
    }
    cuts.push(h);

    if (cuts.length <= 2 || cuts.length - 1 > maxSlices + 4) return [];
    const slices = [];
    for (let i = 0; i < Math.min(cuts.length - 1, maxSlices); i++) {
      const y0 = cuts[i], y1 = (i === maxSlices - 1) ? h : cuts[i + 1];
      const sh = y1 - y0;
      if (sh < 80) continue;
      const c = document.createElement('canvas');
      c.width = w; c.height = sh;
      c.getContext('2d').drawImage(canvas, 0, y0, w, sh, 0, 0, w, sh);
      slices.push({
        boxId: `IMG_${i + 1}`,
        label: `بخش تصویری ${i + 1}`,
        yStart: y0,
        yEnd: y1,
        dataUrl: c.toDataURL('image/jpeg', 0.84)
      });
    }
    return slices;
  }

  const api = {
    splitDocumentIntoAtomicBoxes,
    selectTargetBoxes,
    planLazyBookVision,
    splitOutputIntoSolutionBoxes,
    stitchBoxesForExport,
    sliceTallImageCanvas,
    estTokens
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.TokenPoolOpt = root.TokenPoolOpt || {};
    root.TokenPoolOpt.atomicBoxes = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
