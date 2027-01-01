/* TokenPool v16.0 — Layer A: Zero-Token Persian PDF Pipeline & Pool-Wide OCR Dedup
 * Implements:
 * 1. Arabic/Persian Presentation Forms A/B normalization + ی/ک unification
 * 2. Broken-kerning single-letter collapse ("س ل ا م" -> "سلام")
 * 3. Visual-order RTL reversed Persian detector & local repair (0 tokens)
 * 4. Page health classifier: clean_text | repaired_text | needs_vision_ocr
 * 5. Pool-wide SHA-256 OCR dedup cache client (via Supabase ai-proxy)
 */
(function (root) {
  'use strict';

  const PERSIAN_COMMON_WORDS = new Set([
    'سلام', 'کتاب', 'فصل', 'بخش', 'سؤال', 'سوال', 'تمرین', 'مسئله', 'پاسخ', 'جواب',
    'مقدمه', 'نتیجه', 'تعریف', 'قضیه', 'اثبات', 'مثال', 'معادله', 'تابع', 'مشتق',
    'انتگرال', 'نیرو', 'انرژی', 'سرعت', 'شتاب', 'صفحه', 'دانشگاه', 'فیزیک', 'ریاضی',
    'برنامه', 'الگوریتم', 'داده', 'جدول', 'نمودار', 'شکل', 'رابطه', 'فرمول', 'مقدار',
    'توضیح', 'بررسی', 'تحلیل', 'روش', 'استفاده', 'سیستم', 'ساختار', 'محاسبه', 'فرض'
  ]);

  const REVERSED_COMMON_WORDS = new Set(
    [...PERSIAN_COMMON_WORDS].map(w => [...w].reverse().join(''))
  );

  function normalizePersianChars(str) {
    return String(str || '')
      .normalize('NFC')
      .replace(/[\uFB50-\uFDFF\uFE70-\uFEFC]/g, c => c.normalize('NFKC'))
      .replace(/\u064A/g, '\u06CC') // ي -> ی
      .replace(/\u0643/g, '\u06A9') // ك -> ک
      .replace(/\u06C0/g, '\u0647') // ۀ -> ه
      .replace(/\u200C{2,}/g, '\u200C')
      .replace(/[\u200E\u200F\u202A-\u202E]/g, '');
  }

  function repairSpacedPersianLetters(text) {
    // Collapses broken PDF kerning runs like "م ق د م ه" (4+ single Persian letters separated by spaces)
    let repairedCount = 0;
    const out = text.replace(
      /(?:^|(?<=\s))([\u0621-\u06CC](?:\s[\u0621-\u06CC]){3,})(?=\s|$|[.،؛:!؟])/g,
      (match) => {
        repairedCount++;
        return match.replace(/\s+/g, '');
      }
    );
    return { text: out, repairedCount };
  }

  function detectAndRepairReversedPersian(text) {
    const words = text.match(/[\u0621-\u06CC]{3,}/g) || [];
    if (words.length < 4) return { text, wasReversed: false, reversedHits: 0, normalHits: 0 };

    let normalHits = 0;
    let reversedHits = 0;
    for (const w of words) {
      if (PERSIAN_COMMON_WORDS.has(w)) normalHits++;
      if (REVERSED_COMMON_WORDS.has(w)) reversedHits++;
    }

    const wasReversed = reversedHits >= 2 && reversedHits > normalHits * 1.5;
    if (!wasReversed) {
      return { text, wasReversed: false, reversedHits, normalHits };
    }

    // Repair each line: reverse Persian word segments while keeping Latin/numbers intact
    const repairedLines = text.split('\n').map(line => {
      if (!/[\u0621-\u06CC]/.test(line)) return line;
      // Tokenize into Persian runs vs Latin/digit/symbol runs
      const tokens = line.split(/(\s+)/);
      const hasMixed = /[A-Za-z0-9]/.test(line);
      if (!hasMixed) {
        return [...line].reverse().join('');
      }
      return tokens
        .reverse()
        .map(tok => (/^[\u0621-\u06CC\u200C]+$/.test(tok) ? [...tok].reverse().join('') : tok))
        .join('');
    });

    return { text: repairedLines.join('\n'), wasReversed: true, reversedHits, normalHits };
  }

  function assessPersianPageHealth(rawText, options = {}) {
    const raw = String(rawText || '');
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length < 15) {
      return {
        status: 'needs_vision_ocr',
        reason: 'empty_or_scanned',
        healthScore: 0,
        cleanedText: '',
        repairsApplied: [],
        savedVisionTokensEst: 0
      };
    }

    const repairsApplied = [];
    let working = normalizePersianChars(raw);
    if (working !== raw) repairsApplied.push('presentation_forms_nfkc');

    const spaced = repairSpacedPersianLetters(working);
    if (spaced.repairedCount > 0) {
      working = spaced.text;
      repairsApplied.push(`kerning_collapse(${spaced.repairedCount})`);
    }

    const rev = detectAndRepairReversedPersian(working);
    if (rev.wasReversed) {
      working = rev.text;
      repairsApplied.push(`bidi_reverse_repair(${rev.reversedHits})`);
    }

    // Measure remaining unrecoverable corruption (replacement chars, private-use CID glyphs)
    const badChars = (working.match(/[\uFFFD\uE000-\uF8FF]/g) || []).length;
    const totalNonSpace = Math.max(1, working.replace(/\s+/g, '').length);
    const badRatio = badChars / totalNonSpace;

    // Detect dense 2D math / formula pages where plain text loses fractions/matrices
    const mathSymbols = (working.match(/[∑∫√≤≥≠∞∂∏∇∈∉⊂⊆∪∩∀∃]/g) || []).length;
    const isFormulaHeavyShortPage = mathSymbols >= 4 && working.length < 700;

    // Estimate Vision tokens saved (~1,150 tokens per 1800px high-detail page)
    const VISION_TOKENS_PER_PAGE = 1150;

    if (badRatio > 0.03 || badChars >= 5) {
      return {
        status: 'needs_vision_ocr',
        reason: 'cid_or_garbled_font',
        healthScore: Math.max(0, Math.round((1 - badRatio * 5) * 100)),
        cleanedText: working,
        repairsApplied,
        savedVisionTokensEst: 0
      };
    }

    if (isFormulaHeavyShortPage || options.sparseVisualImage) {
      return {
        status: 'needs_vision_ocr',
        reason: isFormulaHeavyShortPage ? 'dense_2d_math' : 'sparse_visual_image',
        healthScore: 65,
        cleanedText: working,
        repairsApplied,
        savedVisionTokensEst: 0
      };
    }

    const status = repairsApplied.length > 0 ? 'repaired_text' : 'clean_text';
    return {
      status,
      reason: status === 'repaired_text' ? repairsApplied.join('+') : 'native_selectable_text',
      healthScore: Math.max(80, Math.round((1 - badRatio) * 100)),
      cleanedText: working,
      repairsApplied,
      savedVisionTokensEst: VISION_TOKENS_PER_PAGE
    };
  }

  async function fetchPoolOcrCache(proxyUrl, bearerToken, fileSha256, pages, ocrVersion = 'v28-ocr-1') {
    if (!proxyUrl || !bearerToken || !fileSha256 || !Array.isArray(pages) || !pages.length) {
      return new Map();
    }
    try {
      const res = await fetch(proxyUrl, {
        method: 'POST',
        headers: Object.assign(
          { 'Content-Type': 'application/json', 'Authorization': `Bearer ${bearerToken}` },
          (typeof window !== 'undefined' && window.TokenPoolCloudSession && window.TokenPoolCloudSession.getAnonKey && window.TokenPoolCloudSession.getAnonKey())
            ? { 'apikey': window.TokenPoolCloudSession.getAnonKey() } : {}
        ),
        body: JSON.stringify({
          __action: 'ocr_cache_get',
          file_sha256: fileSha256,
          pages,
          ocr_version: ocrVersion
        })
      });
      if (!res.ok) return new Map();
      const data = await res.json();
      const map = new Map();
      for (const row of (data?.hits || [])) {
        if (row && Number.isFinite(row.page_num) && row.transcript) {
          map.set(row.page_num, {
            text: row.transcript,
            model: row.model || 'pool-ocr-cache',
            ocrVersion: row.ocr_version || ocrVersion,
            fromPoolCache: true
          });
        }
      }
      return map;
    } catch {
      return new Map();
    }
  }

  async function savePoolOcrCache(proxyUrl, bearerToken, fileSha256, pageNum, transcript, model, ocrVersion = 'v28-ocr-1') {
    if (!proxyUrl || !bearerToken || !fileSha256 || !transcript) return false;
    try {
      const res = await fetch(proxyUrl, {
        method: 'POST',
        headers: Object.assign(
          { 'Content-Type': 'application/json', 'Authorization': `Bearer ${bearerToken}` },
          (typeof window !== 'undefined' && window.TokenPoolCloudSession && window.TokenPoolCloudSession.getAnonKey && window.TokenPoolCloudSession.getAnonKey())
            ? { 'apikey': window.TokenPoolCloudSession.getAnonKey() } : {}
        ),
        body: JSON.stringify({
          __action: 'ocr_cache_put',
          file_sha256: fileSha256,
          page_num: pageNum,
          transcript,
          model,
          ocr_version: ocrVersion
        })
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  const api = {
    normalizePersianChars,
    repairSpacedPersianLetters,
    detectAndRepairReversedPersian,
    assessPersianPageHealth,
    fetchPoolOcrCache,
    savePoolOcrCache
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.TokenPoolOpt = root.TokenPoolOpt || {};
    root.TokenPoolOpt.pdf = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
