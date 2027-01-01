/* TokenPool v16.0 — Layer E: Chain of Draft (CoD) & TALE Dynamic Output Token Budgeting
 * Cuts expensive output & reasoning tokens by 40-70% without sacrificing accuracy:
 * 1. Chain of Draft directive: concise step-by-step mathematical/logical draft notes instead of verbose prose
 * 2. TALE complexity classifier: dynamically caps max_tokens to match actual task complexity
 */
(function (root) {
  'use strict';

  function classifyTaskComplexity(prompt, context = {}) {
    const p = String(prompt || '').trim();
    if (context.isProjectTask || context.needsDeliverablePack || context.needsDocExport || /(?:\bpdf\b|پی[\s‌]*دی[\s‌]*اف|فایل\s+(?:ورد|word|pdf)|دانلود\s+کنم|خروجی\s+(?:فایل|pdf|ورد))/i.test(p)) {
      return 'deliverable';
    }
    if (context.hasReplyQuote) {
      return 'focused_quote';
    }
    const wantsDetailed = /(?:مفصل|کامل و تشریحی|جزئیات کامل|گزارش کامل|مقاله|همه مراحل با توضیح کامل)/i.test(p);
    if (wantsDetailed) return 'detailed';

    const isSimple = p.length < 95 && !/(?:اثبات|کد|پایتون|الگوریتم|انتگرال|معادله|حل کن|مشتق|ماتریس|توضیح بده|تحلیل)/i.test(p);
    if (isSimple) return 'simple';

    const isComplex = p.length > 350 || /(?:اثبات|معماری|بهینه‌سازی|مقایسه جامع|چند مرحله|دیباگ)/i.test(p);
    return isComplex ? 'complex' : 'moderate';
  }

  function buildChainOfDraftDirective(prompt, context = {}) {
    if (context.chainOfDraftEnabled === false) return '';
    const complexity = classifyTaskComplexity(prompt, context);
    if (complexity === 'deliverable' || complexity === 'detailed') return '';

    if (complexity === 'focused_quote') {
      return 'Chain-of-Draft rule: Explain ONLY the quoted step in 2-5 crisp lines (equations + key reason). Never repeat the full solution.';
    }
    if (complexity === 'simple') {
      return 'Chain-of-Draft rule: Give the direct answer immediately in 1-4 concise lines without filler or repetition.';
    }
    return 'Chain-of-Draft rule: Think and present each derivation/reasoning step as ultra-concise draft notes (max 6-10 words + exact equation/code per step), skip filler prose, then state the verified final result clearly.';
  }

  function computeTaleTokenBudget({ prompt, requestedMax = 4096, tier = 2, mayThink = false, context = {} }) {
    const complexity = classifyTaskComplexity(prompt, context);
    const baseBudgets = {
      simple: 1536,
      focused_quote: 1800,
      moderate: 3072,
      complex: 4096,
      detailed: 5120,
      deliverable: 8192
    };
    let budget = baseBudgets[complexity] || 1200;

    // Survival mode tightens non-deliverable output budget by 35%
    if (context.survivalActive && complexity !== 'deliverable') {
      budget = Math.max(300, Math.round(budget * 0.65));
    }

    // Respect user's explicit lower max_tokens cap
    if (Number.isFinite(requestedMax) && requestedMax > 0) {
      budget = Math.min(budget, requestedMax);
    }

    // Thinking headroom so reasoning_content never starves the visible answer
    const thinkingHeadroom = mayThink ? (tier >= 4 ? 2048 : 1024) : 0;
    const tierHardCap = complexity === 'deliverable' ? 12288 : (tier >= 4 ? 12288 : 8192);
    const finalMaxTokens = Math.min(tierHardCap, budget + thinkingHeadroom);

    return {
      complexity,
      baseBudget: budget,
      thinkingHeadroom,
      maxTokens: finalMaxTokens
    };
  }

  const api = {
    classifyTaskComplexity,
    buildChainOfDraftDirective,
    computeTaleTokenBudget
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.TokenPoolOpt = root.TokenPoolOpt || {};
    root.TokenPoolOpt.outputOpt = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
