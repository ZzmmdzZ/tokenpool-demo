/* TokenPool v16.0 — Client Security Hygiene & Pending-Approval UX Module
 * Enforces:
 * 1. Zero master AvalAI API key in localStorage when running in Supabase Cloud Mode
 * 2. Pending-approval / locked account UX gate (matches server-side 403 ACCOUNT_PENDING_APPROVAL)
 * 3. Admin 1-Click User Approval/Rejection via Supabase RPC `admin_set_user_approval`
 * 4. Client-side security posture self-audit
 */
(function (root) {
  'use strict';

  function scrubMasterKeyInCloudMode(stateObj) {
    if (!stateObj || !stateObj.apiConfig) return false;
    const isCloudProxy = /supabase\.co\/functions\/v1\/ai-proxy/i.test(String(stateObj.apiConfig.baseUrl || ''));
    if (isCloudProxy && stateObj.apiConfig.apiKey && /^sk-/i.test(String(stateObj.apiConfig.apiKey).trim())) {
      // Never persist a master AvalAI key in browser storage when Supabase Edge Proxy is active
      stateObj.apiConfig.apiKey = '';
      return true;
    }
    return false;
  }

  function isUserPendingApproval(profile) {
    if (!profile) return false;
    return Boolean(profile.locked) || profile.approval_status === 'pending' || profile.approval_status === 'rejected';
  }

  function formatPendingNoticeFa(profile) {
    if (profile?.approval_status === 'rejected') {
      return 'دسترسی حساب شما توسط مدیر غیرفعال شده است. برای فعال‌سازی با مدیر استخر تماس بگیرید.';
    }
    return 'ثبت‌نام شما انجام شد و حساب در وضعیت «در انتظار تایید مدیر» (Pending) قرار دارد. بلافاصله پس از تایید مدیر، امکان ارسال پیام فعال می‌شود.';
  }

  async function adminApproveUserCloud(supabaseClient, targetUserId, approved, options = {}) {
    if (!supabaseClient) throw new Error('اتصال ابری Supabase برقرار نیست.');
    const { data, error } = await supabaseClient.rpc('admin_set_user_approval', {
      p_target_user_id: targetUserId,
      p_approved: Boolean(approved),
      p_budget_usd: options.budgetUsd ?? null,
      p_allowed_tiers: options.allowedTiers ?? null,
      p_max_thinking: options.maxThinking ?? null
    });
    if (error) throw new Error(error.message || 'خطا در تغییر وضعیت تایید کاربر');
    return data;
  }

  function auditClientSecurity(stateObj) {
    const findings = [];
    const baseUrl = String(stateObj?.apiConfig?.baseUrl || '');
    const apiKey = String(stateObj?.apiConfig?.apiKey || '');
    const isCloud = /supabase\.co\/functions\/v1\/ai-proxy/i.test(baseUrl);

    if (isCloud && /^sk-/i.test(apiKey)) {
      findings.push({ severity: 'HIGH', code: 'MASTER_KEY_IN_CLIENT', message: 'کلید اصلی API در مرورگر باقی مانده است.' });
    }
    if (!isCloud && stateObj?.apiConfig?.mode === 'live' && !/workers\.dev/i.test(baseUrl)) {
      findings.push({ severity: 'MEDIUM', code: 'DIRECT_BROWSER_API_CALL', message: 'اتصال مستقیم از مرورگر بدون پروکسی سوپابیس فعال است.' });
    }
    const tiers = stateObj?.tiers || {};
    for (const [t, m] of Object.entries(tiers)) {
      if (/claude/i.test(String(m))) {
        findings.push({ severity: 'HIGH', code: 'DISALLOWED_CLAUDE_MODEL', message: `مدل غیرمجاز در سطح ${t}: ${m}` });
      }
    }
    return {
      ok: findings.filter(f => f.severity === 'HIGH').length === 0,
      findings
    };
  }

  const api = {
    scrubMasterKeyInCloudMode,
    isUserPendingApproval,
    formatPendingNoticeFa,
    adminApproveUserCloud,
    auditClientSecurity
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.TokenPoolSecurity = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
