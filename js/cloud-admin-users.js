/**
 * TokenPool v16.3 — Cloud Admin User Management (Supabase Auth + Profiles via ai-proxy)
 * Lets the Admin create, approve, lock, set Toman budgets, and reset passwords for real
 * server-backed users directly from the Admin Panel without opening Supabase Dashboard.
 */
(function (global) {
  'use strict';

  const TOMAN_PER_USD = 301200;

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatTomanNum(usd) {
    const t = Math.round(Math.max(0, Number(usd) || 0) * TOMAN_PER_USD);
    return t.toLocaleString('fa-IR') + ' تومان';
  }

  function getSessionBridge() {
    return global.TokenPoolCloudSession || null;
  }

  async function callAdminAction(payload) {
    const bridge = getSessionBridge();
    const token = bridge && typeof bridge.getAccessToken === 'function' ? bridge.getAccessToken() : '';
    const proxyUrl = bridge && typeof bridge.getProxyUrl === 'function' ? bridge.getProxyUrl() : '';
    const anonKey = bridge && typeof bridge.getAnonKey === 'function' ? bridge.getAnonKey() : '';
    if (!token || !proxyUrl) {
      throw new Error('ابتدا از دکمه «ورود ابری Supabase» با حساب مدیر وارد شوید.');
    }
    const headers = {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + token
    };
    if (anonKey) headers['apikey'] = anonKey;
    const res = await fetch(proxyUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || ('خطای سرور (' + res.status + ')'));
    }
    return data;
  }

  function setStatus(msg, isErr) {
    const el = document.getElementById('cloudUsersStatusMsg');
    if (!el) return;
    if (!msg) {
      el.classList.add('hidden');
      el.textContent = '';
      return;
    }
    el.textContent = msg;
    el.className = 'text-xs rounded-xl px-3 py-2 border ' + (isErr
      ? 'bg-rose-500/12 border-rose-500/30 text-rose-200'
      : 'bg-emerald-500/12 border-emerald-500/30 text-emerald-200');
    el.classList.remove('hidden');
  }

  function generateRandomPassword() {
    const chars = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let out = 'Tp@';
    for (let i = 0; i < 7; i++) {
      out += chars[Math.floor(Math.random() * chars.length)];
    }
    return out;
  }

  let cachedUsers = [];

  function renderUsersTable(users) {
    const tbody = document.getElementById('cloudUsersTableBody');
    const countEl = document.getElementById('cloudUsersCountBadge');
    if (countEl) countEl.textContent = String(users.length);
    if (!tbody) return;

    if (!users.length) {
      tbody.innerHTML = '<tr><td colspan="5" class="py-6 text-center text-xs text-[#8a887f]">هنوز کاربری در سرور ثبت نشده یا با حساب مدیر ابری وارد نشده‌اید.</td></tr>';
      return;
    }

    tbody.innerHTML = users.map((u) => {
      const isPending = u.approval_status === 'pending';
      const isLocked = Boolean(u.locked) || u.approval_status !== 'approved';
      const isAdmin = u.role === 'admin';
      const statusBadge = isPending
        ? '<span class="px-2 py-0.5 rounded-full text-[10.5px] font-semibold bg-amber-500/15 text-amber-200 border border-amber-500/30">در انتظار تایید</span>'
        : isLocked
          ? '<span class="px-2 py-0.5 rounded-full text-[10.5px] font-semibold bg-rose-500/15 text-rose-200 border border-rose-500/30">قفل‌شده</span>'
          : '<span class="px-2 py-0.5 rounded-full text-[10.5px] font-semibold bg-emerald-500/15 text-emerald-200 border border-emerald-500/30">فعال</span>';

      const roleBadge = isAdmin
        ? '<span class="mr-1 px-1.5 py-0.5 rounded text-[9.5px] bg-[#d97757]/20 text-[#f3ae96] border border-[#d97757]/35">مدیر</span>'
        : '';

      const tiers = Array.isArray(u.allowed_tiers) ? u.allowed_tiers.join('،') : '۱،۲،۳،۴';

      return `
        <tr class="border-b border-white/5 hover:bg-white/[0.02]">
          <td class="py-2.5 px-3">
            <div class="text-xs font-semibold text-[#faf9f5]">${esc(u.full_name || 'بدون نام')}${roleBadge}</div>
            <div class="text-[11px] font-mono-num text-[#8a887f]" dir="ltr">${esc(u.email || '')}</div>
          </td>
          <td class="py-2.5 px-3">${statusBadge}</td>
          <td class="py-2.5 px-3 text-xs text-[#d6d3c8]">
            <div>${formatTomanNum(u.spent_usd)} / <span class="text-[#faf9f5] font-semibold">${formatTomanNum(u.budget_usd)}</span></div>
            <div class="text-[10px] text-[#8a887f]">سطوح: ${esc(tiers)}</div>
          </td>
          <td class="py-2.5 px-3">
            <div class="flex flex-wrap items-center gap-1.5">
              ${!isAdmin ? `
                <button type="button" data-cloud-toggle-approve="${esc(u.id)}" data-next-approve="${isLocked ? '1' : '0'}" class="px-2.5 py-1 rounded-lg text-[11px] font-semibold transition ${isLocked ? 'bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 border border-emerald-500/35' : 'bg-rose-500/15 hover:bg-rose-500/25 text-rose-200 border border-rose-500/30'}">
                  ${isLocked ? 'تایید و فعال‌سازی' : 'قفل کردن'}
                </button>
              ` : ''}
              <button type="button" data-cloud-edit-budget="${esc(u.id)}" class="px-2 py-1 rounded-lg text-[11px] bg-white/5 hover:bg-white/10 text-[#d6d3c8] border border-white/10 transition">
                بودجه
              </button>
              <button type="button" data-cloud-reset-pass="${esc(u.id)}" class="px-2 py-1 rounded-lg text-[11px] bg-white/5 hover:bg-white/10 text-[#d6d3c8] border border-white/10 transition">
                تغییر رمز
              </button>
            </div>
          </td>
        </tr>
      `;
    }).join('');
  }

  async function refreshUsers(silent) {
    const bridge = getSessionBridge();
    const token = bridge && typeof bridge.getAccessToken === 'function' ? bridge.getAccessToken() : '';
    if (!token) {
      if (!silent) setStatus('برای مدیریت کاربران سرور، ابتدا از دکمه «ورود ابری Supabase» با حساب مدیر وارد شوید.', true);
      renderUsersTable([]);
      return;
    }
    try {
      if (!silent) setStatus('در حال دریافت لیست کاربران از سرور...', false);
      const data = await callAdminAction({ __action: 'admin_list_users' });
      cachedUsers = Array.isArray(data.users) ? data.users : [];
      renderUsersTable(cachedUsers);
      if (!silent) setStatus('', false);
    } catch (err) {
      setStatus(err.message || String(err), true);
    }
  }

  function showInviteCard(email, password, fullName) {
    const box = document.getElementById('cloudInviteCopyBox');
    const pre = document.getElementById('cloudInviteCopyText');
    if (!box || !pre) return;
    const siteUrl = (global.location && global.location.origin && global.location.origin.startsWith('http'))
      ? (global.location.origin + global.location.pathname)
      : 'https://zzmmdzz.github.io/tokenpool-demo/';
    const msg = `سلام ${fullName || ''} 👋\nحساب کاربری شما آماده و فعال است:\n🌐 لینک سایت: ${siteUrl}\n📧 ایمیل: ${email}\n🔑 رمز عبور: ${password}\n(در صفحه اول روی «ورود ابری Supabase» بزنید و وارد شوید.)`;
    pre.textContent = msg;
    box.classList.remove('hidden');
  }

  function bindEvents() {
    const genPassBtn = document.getElementById('cloudNewUserGenPassBtn');
    if (genPassBtn) {
      genPassBtn.addEventListener('click', () => {
        const inp = document.getElementById('cloudNewUserPass');
        if (inp) inp.value = generateRandomPassword();
      });
    }

    const refreshBtn = document.getElementById('cloudRefreshUsersBtn');
    if (refreshBtn) {
      refreshBtn.addEventListener('click', () => refreshUsers(false));
    }

    const copyInviteBtn = document.getElementById('cloudCopyInviteBtn');
    if (copyInviteBtn) {
      copyInviteBtn.addEventListener('click', async () => {
        const pre = document.getElementById('cloudInviteCopyText');
        if (!pre) return;
        try {
          await navigator.clipboard.writeText(pre.textContent || '');
          setStatus('مشخصات ورود کپی شد؛ می‌توانید برای دوستتان بفرستید.', false);
        } catch (_) {
          setStatus('متن را به‌صورت دستی کپی کنید.', true);
        }
      });
    }

    const form = document.getElementById('cloudCreateUserForm');
    if (form) {
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const nameEl = document.getElementById('cloudNewUserName');
        const emailEl = document.getElementById('cloudNewUserEmail');
        const passEl = document.getElementById('cloudNewUserPass');
        const budgetEl = document.getElementById('cloudNewUserBudgetToman');
        const tiersEl = document.getElementById('cloudNewUserTiers');
        const btn = document.getElementById('cloudCreateUserSubmitBtn');

        const full_name = (nameEl?.value || '').trim();
        const email = (emailEl?.value || '').trim();
        const password = (passEl?.value || '').trim();
        const budgetToman = Math.max(10000, Number(String(budgetEl?.value || '300000').replace(/[^\d.]/g, '')) || 300000);
        const budget_usd = Number((budgetToman / TOMAN_PER_USD).toFixed(6));
        const tiersRaw = tiersEl?.value || '1,2,3,4';
        const allowed_tiers = tiersRaw.split(',').map(Number).filter(n => n >= 1 && n <= 5);

        if (!email || !email.includes('@')) {
          setStatus('یک ایمیل معتبر (یا فرضی مثل ali@pool.ir) وارد کنید.', true);
          return;
        }
        if (password.length < 6) {
          setStatus('رمز عبور باید حداقل ۶ کاراکتر باشد.', true);
          return;
        }

        if (btn) btn.disabled = true;
        try {
          setStatus('در حال ساخت و فعال‌سازی حساب در سرور Supabase...', false);
          await callAdminAction({
            __action: 'admin_create_user',
            full_name: full_name || email.split('@')[0],
            email,
            password,
            budget_usd,
            allowed_tiers: allowed_tiers.length ? allowed_tiers : [1, 2, 3, 4]
          });
          setStatus(`حساب «${full_name || email}» ساخته و فوری فعال شد.`, false);
          showInviteCard(email, password, full_name);
          if (nameEl) nameEl.value = '';
          if (emailEl) emailEl.value = '';
          if (passEl) passEl.value = generateRandomPassword();
          await refreshUsers(true);
        } catch (err) {
          setStatus(err.message || String(err), true);
        } finally {
          if (btn) btn.disabled = false;
        }
      });
    }

    const tbody = document.getElementById('cloudUsersTableBody');
    if (tbody) {
      tbody.addEventListener('click', async (e) => {
        const approveBtn = e.target.closest('button[data-cloud-toggle-approve]');
        if (approveBtn) {
          const uid = approveBtn.dataset.cloudToggleApprove;
          const approved = approveBtn.dataset.nextApprove === '1';
          try {
            setStatus('در حال به‌روزرسانی وضعیت حساب...', false);
            await callAdminAction({
              __action: 'admin_update_user',
              target_user_id: uid,
              locked: !approved,
              approval_status: approved ? 'approved' : 'rejected'
            });
            setStatus(approved ? 'حساب کاربر تایید و فعال شد.' : 'حساب کاربر قفل شد.', false);
            await refreshUsers(true);
          } catch (err) {
            setStatus(err.message || String(err), true);
          }
          return;
        }

        const budgetBtn = e.target.closest('button[data-cloud-edit-budget]');
        if (budgetBtn) {
          const uid = budgetBtn.dataset.cloudEditBudget;
          const cur = cachedUsers.find(x => x.id === uid);
          const curToman = cur ? Math.round(Number(cur.budget_usd || 0) * TOMAN_PER_USD) : 300000;
          const inp = global.prompt(`سقف بودجه جدید برای «${cur?.full_name || cur?.email || ''}» به تومان:`, String(curToman));
          if (!inp) return;
          const nextToman = Number(String(inp).replace(/[^\d.]/g, ''));
          if (!Number.isFinite(nextToman) || nextToman < 10000) {
            setStatus('مبلغ بودجه نامعتبر است (حداقل ۱۰٬۰۰۰ تومان).', true);
            return;
          }
          try {
            await callAdminAction({
              __action: 'admin_update_user',
              target_user_id: uid,
              budget_usd: Number((nextToman / TOMAN_PER_USD).toFixed(6))
            });
            setStatus('بودجه کاربر در سرور به‌روزرسانی شد.', false);
            await refreshUsers(true);
          } catch (err) {
            setStatus(err.message || String(err), true);
          }
          return;
        }

        const passBtn = e.target.closest('button[data-cloud-reset-pass]');
        if (passBtn) {
          const uid = passBtn.dataset.cloudResetPass;
          const cur = cachedUsers.find(x => x.id === uid);
          const nextPass = global.prompt(`رمز عبور جدید برای «${cur?.email || ''}» (حداقل ۶ کاراکتر):`, generateRandomPassword());
          if (!nextPass || nextPass.trim().length < 6) return;
          try {
            await callAdminAction({
              __action: 'admin_update_user',
              target_user_id: uid,
              new_password: nextPass.trim()
            });
            setStatus('رمز عبور کاربر با موفقیت تغییر کرد.', false);
            showInviteCard(cur?.email || '', nextPass.trim(), cur?.full_name || '');
          } catch (err) {
            setStatus(err.message || String(err), true);
          }
        }
      });
    }

    // Pre-fill a convenient random password on load
    const passInp = document.getElementById('cloudNewUserPass');
    if (passInp && !passInp.value) passInp.value = generateRandomPassword();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bindEvents);
  } else {
    bindEvents();
  }

  global.TokenPoolCloudUsers = {
    version: '16.3',
    refresh: refreshUsers,
    generateRandomPassword
  };
})(typeof window !== 'undefined' ? window : globalThis);
