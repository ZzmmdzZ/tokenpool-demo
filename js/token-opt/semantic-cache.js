/* TokenPool v16.0 — Layer B: Two-Tier Pool-Wide Semantic Response Cache
 * Inspired by GPTCache, MeanCache, and CRetS (Verified + Dynamic tiers):
 * - Persian/English normalization + stopword removal + lightweight Persian suffix stemming
 * - Hybrid Word Unigram + Character 3-gram Sparse TF Vector + Cosine Similarity
 * - Strict PII Guard (never caches IBAN, card, national ID, or mobile numbers)
 * - L1 local cache (<2ms) + L2 Supabase Pool-Wide shared cache via ai-proxy
 */
(function (root) {
  'use strict';

  const PERSIAN_STOPWORDS = new Set([
    'سلام', 'لطفا', 'لطفاً', 'میشه', 'می‌شه', 'میتونی', 'می‌تونی', 'بگو', 'بگید',
    'توضیح', 'بده', 'بدید', 'کن', 'کنید', 'این', 'آن', 'اون', 'که', 'را', 'رو',
    'به', 'از', 'در', 'با', 'برای', 'تا', 'بر', 'یا', 'و', 'هم', 'یک', 'یه',
    'است', 'هست', 'هستش', 'بود', 'شد', 'می', 'های', 'ها', 'ترین', 'تر', 'چیه',
    'چیست', 'کدام', 'چگونه', 'چطور', 'برام', 'برایم', 'من', 'ما', 'شما', 'فقط',
    'please', 'can', 'you', 'explain', 'tell', 'me', 'what', 'is', 'the', 'a', 'an', 'of', 'to', 'in', 'for'
  ]);

  const FA_DIGITS = { '۰':'0','۱':'1','۲':'2','۳':'3','۴':'4','۵':'5','۶':'6','۷':'7','۸':'8','۹':'9','٠':'0','١':'1','٢':'2','٣':'3','٤':'4','٥':'5','٦':'6','٧':'7','٨':'8','٩':'9' };

  function containsSensitivePII(str) {
    const t = String(str || '');
    return /\bIR\d{24}\b/i.test(t)
      || /\b(?:\d{4}[-\s]?){3}\d{4}\b/.test(t)
      || /(?:کد\s*ملی|national\s*id)\s*[:\-]?\s*[0-9۰-۹]{10}\b/i.test(t)
      || /(?:\+98|0098|0)9[0-9۰-۹]{9}\b/.test(t)
      || /\[(?:IBAN|CARD|NATIONAL_ID|MOBILE)_REDACTED\]/.test(t);
  }

  function normalizeQuestion(raw) {
    let s = String(raw || '')
      .normalize('NFC')
      .replace(/[\uFB50-\uFDFF\uFE70-\uFEFC]/g, c => c.normalize('NFKC'))
      .replace(/\u064A/g, '\u06CC')
      .replace(/\u0643/g, '\u06A9')
      .replace(/[۰-۹٠-٩]/g, ch => FA_DIGITS[ch] || ch)
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s+\-*/^=().]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return s;
  }

  function stemToken(tok) {
    if (tok.length <= 3) return tok;
    // Lightweight Persian plural/suffix stripping
    return tok
      .replace(/(?:های|ها|ان|ات|اش|ام|اتان|شان)$/, '')
      .replace(/(?:ing|ed|es|s)$/, '');
  }

  function buildSparseVector(rawText) {
    const norm = normalizeQuestion(rawText);
    const words = norm
      .split(/\s+/)
      .filter(w => w.length >= 2 && !PERSIAN_STOPWORDS.has(w))
      .map(stemToken)
      .filter(w => w.length >= 2);

    const vec = {};
    // 1. Word unigrams (weight 2.0)
    for (const w of words) {
      const k = 'w:' + w;
      vec[k] = (vec[k] || 0) + 2.6;
    }
    // 2. Word bigrams (weight 2.5 — captures exact concepts like "قانون دوم")
    for (let i = 0; i < words.length - 1; i++) {
      const k = 'b:' + words[i] + '_' + words[i + 1];
      vec[k] = (vec[k] || 0) + 1.1;
    }
    // 3. Character 3-grams (weight 0.6 — handles typos & Persian spacing variations)
    const compact = words.join(' ');
    for (let i = 0; i <= compact.length - 3; i++) {
      const tri = compact.slice(i, i + 3);
      if (tri.trim().length < 2) continue;
      const k = 'c:' + tri;
      vec[k] = (vec[k] || 0) + 0.6;
    }

    // L2-normalize so cosine similarity is a fast dot product
    let normSq = 0;
    for (const k in vec) normSq += vec[k] * vec[k];
    const mag = Math.sqrt(normSq) || 1;
    const out = {};
    for (const k in vec) {
      out[k] = Number((vec[k] / mag).toFixed(4));
    }
    return { norm, vec: out, meaningfulTokens: words.length };
  }

  function cosineSimilarity(vecA, vecB) {
    if (!vecA || !vecB) return 0;
    let dot = 0;
    const keysA = Object.keys(vecA);
    const keysB = Object.keys(vecB);
    const [small, large] = keysA.length <= keysB.length ? [vecA, vecB] : [vecB, vecA];
    for (const k in small) {
      if (k in large) dot += small[k] * large[k];
    }
    return Math.min(1, Math.max(0, dot));
  }

  function fastHash(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16).padStart(8, '0');
  }

  class TwoTierSemanticCache {
    constructor(options = {}) {
      this.verifiedThreshold = options.verifiedThreshold ?? 0.72;
      this.dynamicThreshold = options.dynamicThreshold ?? 0.76;
      this.maxLocalEntries = options.maxLocalEntries ?? 250;
      this.entries = []; // { id, cacheTier, normHash, scopeKey, questionNorm, sparseVec, answerText, model, tier, hitCount, createdAt }
    }

    isEligibleQuestion(question, context = {}) {
      if (!question || String(question).trim().length < 10) return false;
      if (context.forceUpgrade || context.reviewMode || context.hasReplyQuote || context.hasAttachments) return false;
      if (containsSensitivePII(question)) return false;
      // Do not semantically cache time-sensitive or personal-state prompts
      if (/(?:امروز|الان|ساعت چند|قیمت لحظه‌ای|موجودی من|چت قبلی)/i.test(question)) return false;
      return true;
    }

    lookupLocal(question, scopeKey = 'global') {
      const { norm, vec, meaningfulTokens } = buildSparseVector(question);
      if (meaningfulTokens < 2) return null;
      const normHash = fastHash(norm);

      let best = null;
      let bestScore = 0;
      for (const entry of this.entries) {
        if (entry.scopeKey !== scopeKey) continue;
        if (entry.normHash === normHash) {
          entry.hitCount = (entry.hitCount || 0) + 1;
          return { hit: entry, similarity: 1.0, matchType: 'exact', cacheTier: entry.cacheTier };
        }
        const sim = cosineSimilarity(vec, entry.sparseVec);
        const threshold = entry.cacheTier === 'verified' ? this.verifiedThreshold : this.dynamicThreshold;
        if (sim >= threshold && sim > bestScore) {
          bestScore = sim;
          best = entry;
        }
      }
      if (best) {
        best.hitCount = (best.hitCount || 0) + 1;
        return {
          hit: best,
          similarity: Number(bestScore.toFixed(3)),
          matchType: 'semantic',
          cacheTier: best.cacheTier
        };
      }
      return null;
    }

    storeLocal({ question, answerText, model, tier = 2, scopeKey = 'global', cacheTier = 'dynamic', savedTokensEst = 0 }) {
      if (!question || !answerText) return false;
      if (containsSensitivePII(question) || containsSensitivePII(answerText)) return false;
      const { norm, vec, meaningfulTokens } = buildSparseVector(question);
      if (meaningfulTokens < 2) return false;
      const normHash = fastHash(norm);

      const existing = this.entries.find(e => e.normHash === normHash && e.scopeKey === scopeKey);
      if (existing) {
        existing.answerText = answerText;
        existing.model = model;
        existing.tier = tier;
        existing.cacheTier = cacheTier === 'verified' ? 'verified' : existing.cacheTier;
        existing.updatedAt = Date.now();
        return true;
      }

      this.entries.push({
        id: 'sc_' + normHash + '_' + Date.now(),
        cacheTier,
        normHash,
        scopeKey,
        questionNorm: norm,
        sparseVec: vec,
        answerText,
        model,
        tier,
        savedTokensEst,
        hitCount: 0,
        createdAt: Date.now()
      });

      // Evict oldest dynamic entries if over capacity (keep verified entries protected)
      if (this.entries.length > this.maxLocalEntries) {
        const dynIdx = this.entries.findIndex(e => e.cacheTier !== 'verified');
        if (dynIdx >= 0) this.entries.splice(dynIdx, 1);
      }
      return true;
    }

    async lookupPool(question, scopeKey, proxyUrl, bearerToken) {
      // 1. Check L1 local cache first (<2ms)
      const localHit = this.lookupLocal(question, scopeKey);
      if (localHit) return { ...localHit, source: 'l1_local' };

      // 2. Check L2 Supabase pool-wide cache
      if (!proxyUrl || !bearerToken) return null;
      const { norm, vec, meaningfulTokens } = buildSparseVector(question);
      if (meaningfulTokens < 2) return null;
      const normHash = fastHash(norm);

      try {
        const res = await fetch(proxyUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${bearerToken}`
          },
          body: JSON.stringify({
            __action: 'semantic_cache_get',
            scope_key: scopeKey,
            norm_hash: normHash
          })
        });
        if (!res.ok) return null;
        const data = await res.json();
        if (data?.exact) {
          const r = data.exact;
          this.storeLocal({
            question: r.question_norm,
            answerText: r.answer_text,
            model: r.model,
            tier: r.tier,
            scopeKey,
            cacheTier: r.cache_tier
          });
          return {
            hit: { answerText: r.answer_text, model: r.model, tier: r.tier, cacheTier: r.cache_tier },
            similarity: 1.0,
            matchType: 'exact',
            cacheTier: r.cache_tier,
            source: 'l2_pool'
          };
        }
        let best = null;
        let bestSim = 0;
        for (const row of (data?.candidates || [])) {
          const sim = cosineSimilarity(vec, row.sparse_vec || {});
          const threshold = row.cache_tier === 'verified' ? this.verifiedThreshold : this.dynamicThreshold;
          if (sim >= threshold && sim > bestSim) {
            bestSim = sim;
            best = row;
          }
        }
        if (best) {
          return {
            hit: { answerText: best.answer_text, model: best.model, tier: best.tier, cacheTier: best.cache_tier },
            similarity: Number(bestSim.toFixed(3)),
            matchType: 'semantic',
            cacheTier: best.cache_tier,
            source: 'l2_pool'
          };
        }
      } catch {
        return null;
      }
      return null;
    }

    async storePool({ question, answerText, model, tier, scopeKey = 'global', savedTokensEst = 0, proxyUrl, bearerToken }) {
      const storedLocal = this.storeLocal({ question, answerText, model, tier, scopeKey, savedTokensEst });
      if (!storedLocal || !proxyUrl || !bearerToken) return storedLocal;
      const { norm, vec } = buildSparseVector(question);
      try {
        await fetch(proxyUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${bearerToken}`
          },
          body: JSON.stringify({
            __action: 'semantic_cache_put',
            scope_key: scopeKey,
            norm_hash: fastHash(norm),
            question_norm: norm,
            sparse_vec: vec,
            answer_text: answerText,
            model,
            tier,
            saved_tokens_est: savedTokensEst
          })
        });
      } catch {
        // non-fatal
      }
      return true;
    }
  }

  const api = {
    containsSensitivePII,
    normalizeQuestion,
    buildSparseVector,
    cosineSimilarity,
    TwoTierSemanticCache,
    sharedInstance: new TwoTierSemanticCache()
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.TokenPoolOpt = root.TokenPoolOpt || {};
    root.TokenPoolOpt.semanticCache = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
