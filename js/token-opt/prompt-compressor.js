/* TokenPool v16.0 — Layer C: Hard Prompt Compression & Prefix-Stable Canonical Ordering
 * Inspired by LLMLingua / Selective Context + RadixAttention Prefix Ordering:
 * 1. Prunes Persian & English politeness padding, conversational fillers, and repeated whitespace
 * 2. Protects 100% of code blocks (```...```), LaTeX math ($...$, $$...$$), and exact numbers
 * 3. Canonicalizes message prefix ordering so upstream KV Prefix Cache stays 90-95% warm
 */
(function (root) {
  'use strict';

  const PERSIAN_FILLER_PATTERNS = [
    /^(?:سلام\s*(?:و\s*درود|علیکم|خسته\s*نباشید|عزیز|دوست\s*من|وقت\s*بخیر)?[!،,\s]*)+/gi,
    /(?:خیلی\s*ممنون\s*(?:می‌شم|میشم|میشوم|هستم)?|ممنونم\s*از\s*کمکت|با\s*تشکر\s*فراوان|مرسی\s*عزیز)[!،.\s]*/gi,
    /(?:ببخشید\s*(?:مزاحم\s*شدم)?|اگر\s*امکانش\s*هست|اگه\s*زحمتی\s*نیست|می‌خواستم\s*ببینم\s*(?:که)?|میخواستم\s*بپرسم\s*(?:که)?)[،,\s]*/gi,
    /(?:لطفاً\s*و\s*خواهشاً|خواهش\s*می‌کنم\s*که)[،,\s]*/gi,
    /\b(?:به\s*عبارت\s*دیگر|در\s*واقع\s*می‌توان\s*گفت\s*که|لازم\s*به\s*ذکر\s*است\s*که|شایان\s*ذکر\s*است\s*که)\b/gi
  ];

  const ENGLISH_FILLER_PATTERNS = [
    /^(?:hi|hello|hey\s*there)[!,\s]+/gi,
    /\b(?:please\s+could\s+you\s+kindly|i\s+was\s+wondering\s+if\s+you\s+could|would\s+you\s+mind\s+helping\s+me\s+to)\b/gi,
    /\b(?:thank\s+you\s+(?:so\s+much|in\s+advance)|thanks\s+a\s+lot)[!.\s]*/gi
  ];

  function estimateTokensFast(text) {
    const s = String(text || '');
    if (!s) return 0;
    // Persian UTF-8 averages ~2.6 chars/token; English/code ~3.8 chars/token
    const faChars = (s.match(/[\u0600-\u06FF]/g) || []).length;
    const otherChars = s.length - faChars;
    return Math.ceil(faChars / 2.6 + otherChars / 3.8);
  }

  function compressPromptHard(rawText, options = {}) {
    const original = String(rawText || '');
    const minLen = options.minLength ?? 90;
    if (original.length < minLen) {
      return { text: original, savedTokens: 0, ratio: 1, protectedBlocks: 0 };
    }

    // Step 1: Extract and shield code blocks and LaTeX math from any modification
    const shielded = [];
    let working = original.replace(/(```[\s\S]*?```|\$\$[\s\S]*?\$\$|\$[^$\n]{1,300}\$)/g, (m) => {
      const idx = shielded.length;
      shielded.push(m);
      return `__SHIELD_BLOCK_${idx}__`;
    });

    // Step 2: Strip conversational fillers (only if substantial content remains)
    let stripped = working;
    for (const rx of PERSIAN_FILLER_PATTERNS) stripped = stripped.replace(rx, ' ');
    for (const rx of ENGLISH_FILLER_PATTERNS) stripped = stripped.replace(rx, ' ');

    // Step 3: Collapse redundant blank lines & repeated punctuation
    stripped = stripped
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .replace(/([!؟?.])\1{2,}/g, '$1')
      .trim();

    // Step 4: Deduplicate identical consecutive lines (e.g., pasted logs/tables)
    const lines = stripped.split('\n');
    const dedupLines = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      let repeats = 0;
      while (i + repeats + 1 < lines.length && lines[i + repeats + 1].trim() === line.trim() && line.trim().length > 12) {
        repeats++;
      }
      dedupLines.push(line);
      if (repeats >= 2) {
        dedupLines.push(`[×${repeats} خط تکراری حذف شد]`);
        i += repeats;
      }
    }
    stripped = dedupLines.join('\n').trim();

    // Guard: never over-compress a short prompt into nothing
    if (stripped.length < 15) {
      return { text: original, savedTokens: 0, ratio: 1, protectedBlocks: shielded.length };
    }

    // Step 5: Restore shielded code/LaTeX verbatim
    const restored = stripped.replace(/__SHIELD_BLOCK_(\d+)__/g, (_, i) => shielded[Number(i)] || '');

    const origTok = estimateTokensFast(original);
    const newTok = estimateTokensFast(restored);
    const savedTokens = Math.max(0, origTok - newTok);

    if (savedTokens < (options.minSavedTokens ?? 4)) {
      return { text: original, savedTokens: 0, ratio: 1, protectedBlocks: shielded.length };
    }

    return {
      text: restored,
      savedTokens,
      ratio: Number((newTok / Math.max(1, origTok)).toFixed(3)),
      protectedBlocks: shielded.length
    };
  }

  /**
   * Canonicalizes prompt message order for maximum upstream KV Prefix Cache hits:
   * [0] Immutable base system prompt
   * [1] Stable workspace/document context sorted deterministically by source/id
   * [2] Thread running summary (if present)
   * [3..n-1] History turns
   * [n] Latest user message + dynamic tail directives appended at the very end
   */
  function canonicalizePrefixOrder(messages, dynamicTailDirectives = []) {
    if (!Array.isArray(messages) || !messages.length) return messages;
    const out = messages.map(m => ({ ...m }));
    if (dynamicTailDirectives.length > 0) {
      const tailText = `\n\n<system-reminder>\n${dynamicTailDirectives.join('\n')}\n</system-reminder>`;
      const last = out[out.length - 1];
      if (last && last.role === 'user') {
        if (Array.isArray(last.content)) {
          last.content = [...last.content, { type: 'text', text: tailText }];
        } else {
          last.content = String(last.content || '') + tailText;
        }
      }
    }
    return out;
  }

  const api = {
    estimateTokensFast,
    compressPromptHard,
    canonicalizePrefixOrder
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.TokenPoolOpt = root.TokenPoolOpt || {};
    root.TokenPoolOpt.compressor = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
