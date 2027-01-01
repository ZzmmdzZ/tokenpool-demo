/**
 * TokenPool v16.4 — Unified Server-First Production Auth (Supabase Auth + Profiles + ai-proxy)
 * Replaces pilot/demo local access codes and top-left floating cloud button with one clean,
 * direct Email + Password login/signup screen connected straight to Supabase & ai-proxy.
 */
(function (global) {
  'use strict';

  function getPublicConfig() {
    const pub = global.TOKENPOOL_SUPABASE_PUBLIC || {};
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem('tp_supabase_config') || '{}') || {}; } catch (_) {}
    const qp = new URLSearchParams(global.location ? global.location.search : '');
    const url = String(qp.get('sb_url') || pub.url || saved.url || 'https://awglubmizyxavicpzfbn.supabase.co').trim().replace(/\/+$/, '');
    const publishableKey = String(qp.get('sb_key') || pub.publishableKey || saved.publishableKey || '').trim();
    if (qp.get('sb_key') && publishableKey) {
      try { localStorage.setItem('tp_supabase_config', JSON.stringify({ url, publishableKey })); } catch (_) {}
    }
    return {
      url,
      publishableKey,
      edgeProxyUrl: url ? (url + '/functions/v1/ai-proxy') : ''
    };
  }

  let sbClient = null;
  let currentSession = null;
  let currentProfile = null;
  let authMode = 'signin';

  function ensureClient() {
    const cfg = getPublicConfig();
    if (!cfg.url || !cfg.publishableKey || !global.supabase) return null;
    if (!sbClient) {
      sbClient = global.supabase.createClient(cfg.url, cfg.publishableKey);
    }
    return sbClient;
  }

  function showMsg(text, isErr) {
    const el = document.getElementById('prodAuthMsg');
    if (!el) return;
    if (!text) {
      el.classList.add('hidden');
      el.textContent = '';
      return;
    }
    el.textContent = text;
    el.className = 'text-xs rounded-xl px-3.5 py-2.5 border leading-relaxed ' + (isErr
      ? 'bg-rose-500/12 border-rose-500/30 text-rose-200'
      : 'bg-emerald-500/12 border-emerald-500/30 text-emerald-200');
    el.classList.remove('hidden');
  }

  function setMode(mode) {
    authMode = mode === 'signup' ? 'signup' : 'signin';
    const tabIn = document.getElementById('prodTabSignIn');
    const tabUp = document.getElementById('prodTabSignUp');
    const nameWrap = document.getElementById('prodAuthNameWrap');
    const submitLbl = document.getElementById('prodAuthSubmitLabel');
    if (tabIn && tabUp) {
      const inCls = 'flex-1 py-2 rounded-xl text-xs font-semibold transition ';
      tabIn.className = inCls + (authMode === 'signin' ? 'bg-white/12 text-[#faf9f5]' : 'text-[#8a887f] hover:text-white');
      tabUp.className = inCls + (authMode === 'signup' ? 'bg-white/12 text-[#faf9f5]' : 'text-[#8a887f] hover:text-white');
    }
    if (nameWrap) nameWrap.classList.toggle('hidden', authMode !== 'signup');
    if (submitLbl) submitLbl.textContent = authMode === 'signup' ? 'ساخت حساب کاربری' : 'ورود به محیط گفتگو';
    showMsg('', false);
  }

  function toggleSetupBox() {
    const cfg = getPublicConfig();
    const box = document.getElementById('prodServerSetupBox');
    const keyInp = document.getElementById('prodServerKeyInput');
    if (!box) return;
    const missing = !cfg.publishableKey;
    box.classList.toggle('hidden', !missing);
    if (keyInp && cfg.publishableKey) keyInp.value = cfg.publishableKey;
  }

  function showPendingScreen(profile) {
    const formCard = document.getElementById('prodAuthCard');
    const pendingCard = document.getElementById('prodPendingCard');
    const emailEl = document.getElementById('prodPendingEmail');
    if (formCard) formCard.classList.add('hidden');
    if (pendingCard) pendingCard.classList.remove('hidden');
    if (emailEl) emailEl.textContent = (profile && profile.email) || (currentSession && currentSession.user && currentSession.user.email) || '';
    if (typeof global.__tpSwitchView === 'function') global.__tpSwitchView('landing');
  }

  function showAuthScreen() {
    const formCard = document.getElementById('prodAuthCard');
    const pendingCard = document.getElementById('prodPendingCard');
    if (pendingCard) pendingCard.classList.add('hidden');
    if (formCard) formCard.classList.remove('hidden');
    toggleSetupBox();
  }

  async function hydrateAndEnterApp(session, silent) {
    currentSession = session;
    const cfg = getPublicConfig();
    global.TokenPoolCloudSession = {
      getAccessToken: () => (currentSession && currentSession.access_token) ? currentSession.access_token : '',
      getProxyUrl: () => cfg.edgeProxyUrl,
      getAnonKey: () => cfg.publishableKey
    };

    if (!session || !session.user) {
      currentProfile = null;
      showAuthScreen();
      return false;
    }

    const client = ensureClient();
    if (!client) return false;

    const { data: prof, error } = await client
      .from('profiles')
      .select('id, email, full_name, role, budget_usd, spent_usd, allowed_tiers, max_thinking, locked, approval_status')
      .eq('id', session.user.id)
      .maybeSingle();

    if (error || !prof) {
      if (!silent) showMsg('پروفایل کاربری شما در سرور پیدا نشد. لطفاً دوباره تلاش کنید.', true);
      return false;
    }

    currentProfile = prof;

    // Enforce pending-approval / locked gate strictly on the main screen
    if (prof.locked || prof.approval_status !== 'approved') {
      showPendingScreen(prof);
      return false;
    }

    // Hydrate into app-core state cleanly and open Chat directly
    if (typeof global.__tpEnterCloudSession === 'function') {
      global.__tpEnterCloudSession(prof, session.access_token, cfg);
    }
    return true;
  }

  async function signOutCloud() {
    const client = ensureClient();
    try { if (client) await client.auth.signOut(); } catch (_) {}
    currentSession = null;
    currentProfile = null;
    showAuthScreen();
    if (typeof global.__tpSwitchView === 'function') global.__tpSwitchView('landing');
  }

  function bindProductionAuth() {
    const tabIn = document.getElementById('prodTabSignIn');
    const tabUp = document.getElementById('prodTabSignUp');
    const form = document.getElementById('prodAuthForm');
    const saveKeyBtn = document.getElementById('prodSaveServerKeyBtn');
    const recheckBtn = document.getElementById('prodPendingRecheckBtn');
    const pendingSignOutBtn = document.getElementById('prodPendingSignOutBtn');

    if (tabIn) tabIn.addEventListener('click', () => setMode('signin'));
    if (tabUp) tabUp.addEventListener('click', () => setMode('signup'));

    if (saveKeyBtn) {
      saveKeyBtn.addEventListener('click', () => {
        const keyInp = document.getElementById('prodServerKeyInput');
        const key = (keyInp && keyInp.value || '').trim();
        if (!key) {
          showMsg('لطفاً کلید عمومی Publishable Key را وارد کنید.', true);
          return;
        }
        const cfg = getPublicConfig();
        localStorage.setItem('tp_supabase_config', JSON.stringify({ url: cfg.url, publishableKey: key }));
        sbClient = null;
        toggleSetupBox();
        showMsg('اتصال سرور ذخیره شد؛ اکنون می‌توانید وارد شوید.', false);
      });
    }

    if (form) {
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const client = ensureClient();
        if (!client) {
          toggleSetupBox();
          showMsg('کلید عمومی سرور هنوز تنظیم نشده است (یک‌بار در کادر بالا وارد کنید).', true);
          return;
        }
        const email = (document.getElementById('prodAuthEmail')?.value || '').trim();
        const password = (document.getElementById('prodAuthPassword')?.value || '').trim();
        const fullName = (document.getElementById('prodAuthName')?.value || '').trim();
        const submitBtn = document.getElementById('prodAuthSubmitBtn');
        if (!email || !password) {
          showMsg('ایمیل و رمز عبور را وارد کنید.', true);
          return;
        }
        if (submitBtn) submitBtn.disabled = true;
        try {
          showMsg(authMode === 'signup' ? 'در حال ساخت حساب...' : 'در حال ورود...', false);
          if (authMode === 'signup') {
            const { data, error } = await client.auth.signUp({
              email,
              password,
              options: { data: { full_name: fullName || email.split('@')[0] } }
            });
            if (error) throw error;
            if (data && data.session) {
              await hydrateAndEnterApp(data.session, false);
            } else {
              showMsg('حساب ساخته شد. اکنون وارد شوید.', false);
              setMode('signin');
            }
          } else {
            const { data, error } = await client.auth.signInWithPassword({ email, password });
            if (error) throw error;
            await hydrateAndEnterApp(data.session, false);
          }
        } catch (err) {
          const msg = String(err && err.message || err);
          if (/invalid login credentials/i.test(msg)) {
            showMsg('ایمیل یا رمز عبور اشتباه است.', true);
          } else if (/already registered/i.test(msg)) {
            showMsg('این ایمیل قبلاً ثبت‌نام شده است؛ از تب ورود وارد شوید.', true);
          } else {
            showMsg(msg, true);
          }
        } finally {
          if (submitBtn) submitBtn.disabled = false;
        }
      });
    }

    if (recheckBtn) {
      recheckBtn.addEventListener('click', async () => {
        if (currentSession) {
          const ok = await hydrateAndEnterApp(currentSession, false);
          if (!ok) showMsg('حساب شما هنوز توسط مدیر تایید نشده است.', true);
        }
      });
    }

    if (pendingSignOutBtn) {
      pendingSignOutBtn.addEventListener('click', () => signOutCloud());
    }

    // Auto-restore live Supabase session on page load
    toggleSetupBox();
    setMode('signin');
    const client = ensureClient();
    if (client) {
      client.auth.getSession().then(({ data }) => {
        if (data && data.session) {
          hydrateAndEnterApp(data.session, true);
        }
      }).catch(() => {});
      client.auth.onAuthStateChange((_ev, sess) => {
        currentSession = sess || null;
        if (sess && sess.access_token && typeof global.__tpRefreshCloudToken === 'function') {
          global.__tpRefreshCloudToken(sess.access_token);
        }
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bindProductionAuth);
  } else {
    bindProductionAuth();
  }

  global.TokenPoolProdAuth = {
    version: '16.4',
    getPublicConfig,
    signOutCloud,
    getCurrentProfile: () => currentProfile
  };
})(typeof window !== 'undefined' ? window : globalThis);
