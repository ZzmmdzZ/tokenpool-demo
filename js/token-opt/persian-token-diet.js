/* TokenPool v19.0 — Persian Token Diet & 3-Zone Prompt Caching Optimizer
 * Directly tackles the 2-3x Persian BPE token penalty & maximizes server/provider prefix cache hits (80-90% savings):
 * 1. Normalizes wasteful Persian Unicode noise (tatweel, redundant diacritics, double ZWNJ, Arabic kaf/yeh, extra whitespace)
 *    while preserving 100% of fenced code blocks & LaTeX ($...$, $$...$$).
 * 2. Formats context wrappers with ultra-compact ASCII tags ([Q1], [P3], [S1]) instead of verbose Persian labels.
 * 3. Structures prompts into 3 strict cache zones:
 *    - Zone 1: Byte-stable frozen English system prompt (identical across ALL users & turns -> max prefix cache hit!)
 *    - Zone 2: Byte-stable shared document/box prefix (shared across follow-ups & classmates!)
 *    - Zone 3: Dynamic user turn + tail directives
 * 4. Computes deterministic `prompt_cache_key` for OpenAI/AvalAI/Gemini prefix caching.
 */
(function (root) {
  'use strict';

  // Protect code blocks and LaTeX from any text normalization
  function normalizePersianTokenDiet(rawText) {
    const input = String(rawText || '');
    if (!input) return { text: '', savedChars: 0, savedTokensEst: 0 };

    const protectedBlocks = [];
    const masked = input.replace(/(```[\s\S]*?```|\$\$[\s\S]*?\$\$|\$[^$\n]{1,300}\$)/g, (m) => {
      const key = `__TP_PROT_${protectedBlocks.length}__`;
      protectedBlocks.push(m);
      return key;
    });

    let cleaned = masked
      // Remove Arabic tatweel/kashida (ـ) which wastes 1 token per char
      .replace(/\u0640+/g, '')
      // Remove redundant Arabic diacritics (harakat) outside math/code
      .replace(/[\u064B-\u065F\u0670]/g, '')
      // Unify Arabic yeh/kaf/teh-marbuta variants to canonical Persian
      .replace(/\u064A/g, '\u06CC')
      .replace(/\u0643/g, '\u06A9')
      // Collapse multiple ZWNJ or space+ZWNJ into single ZWNJ
      .replace(/\u200C{2,}/g, '\u200C')
      .replace(/[ \t]+\u200C/g, '\u200C')
      .replace(/\u200C[ \t]+/g, '\u200C')
      // Collapse excessive blank lines & trailing spaces
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .replace(/[ \t]{2,}/g, ' ')
      .trim();

    for (let i = 0; i < protectedBlocks.length; i++) {
      cleaned = cleaned.replace(`__TP_PROT_${i}__`, () => protectedBlocks[i]);
    }

    const savedChars = Math.max(0, input.length - cleaned.length);
    const savedTokensEst = Math.round(savedChars / 1.8);
    return { text: cleaned, savedChars, savedTokensEst };
  }

  // Ultra-compact ASCII box framing (saves ~60% framing tokens vs verbose Persian labels)
  function formatBoxesCompactForPrompt(boxes) {
    if (!Array.isArray(boxes) || !boxes.length) return '';
    return boxes.map((b, idx) => {
      const id = b.boxId || `B${idx + 1}`;
      const pTag = b.page ? ` P${b.page}` : '';
      const diet = normalizePersianTokenDiet(b.text || '');
      return `[${id}${pTag}]\n${diet.text}`;
    }).join('\n---\n');
  }

  // Fast deterministic FNV-1a 64-bit-like hex hash for `prompt_cache_key` (sync, 0ms)
  function computeStableCacheKey(zone1System, zone2DocFingerprint, modelId) {
    const raw = `tp19|${String(modelId || 'auto')}|${String(zone1System || '').slice(0, 256)}|${String(zone2DocFingerprint || 'nodoc')}`;
    let h1 = 0x811c9dc5, h2 = 0x01000193;
    for (let i = 0; i < raw.length; i++) {
      const c = raw.charCodeAt(i);
      h1 ^= c; h1 = Math.imul(h1, 0x01000193);
      h2 ^= (c + i); h2 = Math.imul(h2, 0x85ebca6b);
    }
    return 'tp19_' + (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
  }

  // Assemble 3-Zone cache-optimal messages array:
  // Zone 1: Frozen static English system prompt (NEVER mutated per turn!)
  // Zone 2: Frozen document/box evidence message (byte-identical across follow-up turns!)
  // Zone 3: Conversation history + current user message + dynamic tail directives
  function buildThreeZoneCachedMessages({ frozenSystemPrompt, sharedDocBlock, historyMessages, tailDirectives, modelId, docFingerprint }) {
    const messages = [];
    const z1 = String(frozenSystemPrompt || '').trim();
    messages.push({ role: 'system', content: z1 });

    if (sharedDocBlock && String(sharedDocBlock).trim()) {
      messages.push({
        role: 'system',
        content: `EVIDENCE_BOXES (read-only):\n${String(sharedDocBlock).trim()}`
      });
    }

    const hist = Array.isArray(historyMessages) ? historyMessages.map(m => ({ ...m })) : [];
    for (const m of hist) messages.push(m);

    if (Array.isArray(tailDirectives) && tailDirectives.length) {
      const tailText = `\n\n<sys-note>\n${tailDirectives.join('\n')}\n</sys-note>`;
      const last = messages[messages.length - 1];
      if (last && last.role === 'user') {
        if (Array.isArray(last.content)) {
          last.content = [...last.content, { type: 'text', text: tailText }];
        } else {
          last.content = String(last.content || '') + tailText;
        }
      }
    }

    const promptCacheKey = computeStableCacheKey(z1, docFingerprint || (sharedDocBlock ? sharedDocBlock.slice(0, 128) : 'chat'), modelId);
    return { messages, promptCacheKey };
  }

  const api = {
    normalizePersianTokenDiet,
    formatBoxesCompactForPrompt,
    computeStableCacheKey,
    buildThreeZoneCachedMessages
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.TokenPoolOpt = root.TokenPoolOpt || {};
    root.TokenPoolOpt.persianDiet = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
