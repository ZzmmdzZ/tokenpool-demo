/* TokenPool v16.0 — Layer D: FrugalGPT Model Cascade & Zero-Cost Quality Evaluator
 * Implements:
 * 1. Decides whether a Tier 3 (or Tier 2) request is eligible for FrugalGPT Cascade (try cheaper tier first)
 * 2. Zero-token deterministic confidence & quality scorer (`evaluateReplyConfidence`):
 *    - Checks finish_reason, unbalanced code/LaTeX delimiters, refusal/hedging, intent match
 * 3. Triggers automatic escalation to the higher tier ONLY when score < threshold (0.78)
 */
(function (root) {
  'use strict';

  function shouldTryCascade({ tier, isProjectTask, forceUpgrade, reviewMode, hasMediaFile, selVal, cascadeEnabled }) {
    if (!cascadeEnabled) return { tryCascade: false, probeTier: tier };
    if (selVal !== 'auto' || forceUpgrade || reviewMode || isProjectTask || hasMediaFile) {
      return { tryCascade: false, probeTier: tier };
    }
    // Cascade Tier 3 -> probe Tier 2 first (2.7x cheaper); Cascade Tier 2 -> probe Tier 1 for short non-proof queries
    if (tier === 3) {
      return { tryCascade: true, probeTier: 2, fallbackTier: 3 };
    }
    return { tryCascade: false, probeTier: tier };
  }

  function evaluateReplyConfidence({ prompt, reply, finishReason = 'stop' }) {
    const p = String(prompt || '');
    const r = String(reply || '').trim();
    const issues = [];
    let score = 1.0;

    if (!r || r.length < 20) {
      return { score: 0.0, pass: false, issues: ['empty_or_too_short'] };
    }
    if (finishReason && finishReason !== 'stop') {
      score -= 0.45;
      issues.push('truncated_finish_reason:' + finishReason);
    }

    // Check unbalanced code fences
    const fenceCount = (r.match(/```/g) || []).length;
    if (fenceCount % 2 !== 0) {
      score -= 0.35;
      issues.push('unclosed_code_fence');
    }

    // Check unbalanced display LaTeX $$
    const displayMathCount = (r.match(/\$\$/g) || []).length;
    if (displayMathCount % 2 !== 0) {
      score -= 0.25;
      issues.push('unclosed_latex_block');
    }

    // Check explicit uncertainty / refusal markers
    if (/(?:متاسفانه نمی‌توانم|مطمئن نیستم که این پاسخ درست باشد|I cannot solve this|I am not sure)/i.test(r)) {
      score -= 0.35;
      issues.push('model_uncertainty');
    }

    // Intent alignment: code requested -> should contain code block or inline code
    const asksCode = /(?:کد|پایتون|برنامه بنویس|تابع بنویس|دیباگ|python|javascript|c\+\+|sql)/i.test(p);
    if (asksCode && !/```|`[^`]{4,}`/.test(r)) {
      score -= 0.30;
      issues.push('missing_requested_code');
    }

    // Intent alignment: math/calculation requested -> should contain digits or math
    const asksMath = /(?:محاسبه|انتگرال|مشتق|معادله|حل کن|اثبات|مقدار|احتمال|ماتریس)/i.test(p);
    if (asksMath && !/[0-9۰-۹$=\\]/.test(r)) {
      score -= 0.30;
      issues.push('missing_math_content');
    }

    // Language alignment: Persian prompt -> should not reply 100% in English unless translation requested
    const faPromptChars = (p.match(/[\u0600-\u06FF]/g) || []).length;
    const asksEnglish = /(?:ترجمه به انگلیسی|به انگلیسی|in english|translate to english)/i.test(p);
    if (faPromptChars > 15 && !asksEnglish) {
      const faReplyChars = (r.match(/[\u0600-\u06FF]/g) || []).length;
      if (faReplyChars < 10) {
        score -= 0.35;
        issues.push('wrong_output_language');
      }
    }

    const finalScore = Math.max(0, Math.min(1, Number(score.toFixed(3))));
    return {
      score: finalScore,
      pass: finalScore >= 0.78,
      issues
    };
  }

  const api = {
    shouldTryCascade,
    evaluateReplyConfidence
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.TokenPoolOpt = root.TokenPoolOpt || {};
    root.TokenPoolOpt.cascade = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
