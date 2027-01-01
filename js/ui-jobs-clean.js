/**
 * TokenPool v16.2 — Steve Jobs Clean UX, Admin Debug Mode & OS/GitHub File Explorer
 *
 * Principles:
 * 1. Default User View (tp-clean-mode): Radical simplicity like Claude / Gemini / ChatGPT.
 *    No per-message tokens, Toman cost, model IDs, Supabase/API status badges, or RAG jargon.
 * 2. Admin Technical Toggle (tp-admin-debug): Strictly for Admins to inspect telemetry,
 *    model routing, token counts, and debug controls when testing.
 * 3. OS / GitHub-Style File Explorer: Real user folders, drag-and-drop & move-to-folder,
 *    file-type visual icons (PDF, Excel, Note, Image), and Original File Viewer modal
 *    (shows the ACTUAL uploaded file — internal RAG summaries stay hidden from users).
 */
(function (global) {
  'use strict';

  const originalFileMap = new Map(); // key: id or fingerprint -> { url, file, mime, kind, name, size, rawText, sheets, dataUrl }

  function registerOriginalFile(keys, meta) {
    if (!meta) return;
    const list = Array.isArray(keys) ? keys : [keys];
    for (const k of list) {
      if (k) originalFileMap.set(String(k), meta);
    }
  }

  function lookupOriginalFile(fileObj) {
    if (!fileObj) return null;
    if (fileObj.id && originalFileMap.has(String(fileObj.id))) return originalFileMap.get(String(fileObj.id));
    if (fileObj.fingerprint && originalFileMap.has(String(fileObj.fingerprint))) return originalFileMap.get(String(fileObj.fingerprint));
    return null;
  }

  function getFileExtension(name) {
    const m = String(name || '').toLowerCase().match(/\.([a-z0-9]{1,8})$/);
    return m ? m[1] : '';
  }

  function classifyFileVisual(fileObj) {
    const ext = getFileExtension(fileObj && fileObj.name);
    const kind = (fileObj && fileObj.kind) || '';
    if (kind === 'pdf' || ext === 'pdf') {
      return { type: 'pdf', label: 'PDF', icon: 'file-text', colorClass: 'text-rose-400', bgClass: 'bg-rose-500/12 border-rose-500/25' };
    }
    if (kind === 'excel' || /^(xlsx|xls|csv)$/.test(ext)) {
      return { type: 'excel', label: 'اکسل', icon: 'file-spreadsheet', colorClass: 'text-emerald-400', bgClass: 'bg-emerald-500/12 border-emerald-500/25' };
    }
    if (kind === 'image' || /^(png|jpe?g|webp|gif|svg)$/.test(ext)) {
      return { type: 'image', label: 'تصویر', icon: 'image', colorClass: 'text-violet-400', bgClass: 'bg-violet-500/12 border-violet-500/25' };
    }
    if (/^(txt|md|rtf|note|doc|docx)$/.test(ext)) {
      return { type: 'note', label: 'یادداشت', icon: 'sticky-note', colorClass: 'text-amber-300', bgClass: 'bg-amber-500/12 border-amber-500/25' };
    }
    return { type: 'code', label: ext ? ext.toUpperCase() : 'فایل', icon: 'file-code', colorClass: 'text-sky-400', bgClass: 'bg-sky-500/12 border-sky-500/25' };
  }

  function formatCompactSize(bytes) {
    const b = Number(bytes || 0);
    if (!b || b <= 0) return '';
    if (b < 1024) return b + ' B';
    if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
    return (b / (1024 * 1024)).toFixed(1) + ' MB';
  }

  function escapeHtmlSafe(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  const CLEAN_TIER_LABELS = {
    1: 'سریع',
    2: 'متعادل',
    3: 'تحلیلی',
    4: 'تخصصی',
    5: 'پیشرفته'
  };

  function getCleanTierLabel(tierNum) {
    return CLEAN_TIER_LABELS[Number(tierNum)] || ('سطح ' + tierNum);
  }

  function applyCleanModeClasses(isAdmin, adminDebugEnabled, currentView) {
    const debugActive = Boolean(isAdmin && adminDebugEnabled);
    document.body.classList.toggle('tp-admin-debug', debugActive);
    document.body.classList.toggle('tp-clean-mode', !debugActive);
    document.body.classList.toggle('tp-view-chat', currentView === 'chat');
    document.body.classList.toggle('tp-view-admin', currentView === 'admin');
    document.body.classList.toggle('tp-view-home', currentView !== 'chat' && currentView !== 'admin');

    const chatToggle = document.getElementById('adminDebugToggleBtn');
    if (chatToggle) {
      chatToggle.classList.toggle('hidden', !isAdmin);
      chatToggle.setAttribute('aria-pressed', debugActive ? 'true' : 'false');
      chatToggle.classList.toggle('tp-debug-active', debugActive);
      const lbl = chatToggle.querySelector('[data-debug-label]');
      if (lbl) lbl.textContent = debugActive ? 'حالت فنی: روشن' : 'حالت فنی';
    }
    const adminPanelToggle = document.getElementById('adminPanelDebugToggle');
    if (adminPanelToggle) {
      adminPanelToggle.checked = Boolean(adminDebugEnabled);
    }
    return debugActive;
  }

  async function renderOriginalFileViewer(fileObj, options) {
    if (fileObj && fileObj.storagePath && !lookupOriginalFile(fileObj) && global.TokenPoolCloudSync && typeof global.TokenPoolCloudSync.getSignedFileUrl === 'function') {
      const signed = await global.TokenPoolCloudSync.getSignedFileUrl(fileObj.storagePath, 600);
      if (signed) {
        registerOriginalFile([fileObj.id, fileObj.fingerprint], {
          url: signed,
          dataUrl: fileObj.kind === 'image' ? signed : '',
          mime: fileObj.mime || '',
          kind: fileObj.kind || '',
          name: fileObj.name || '',
          size: fileObj.size || 0
        });
      }
    }
    const modal = document.getElementById('originalFileViewerModal');
    const titleEl = document.getElementById('origViewerTitle');
    const metaEl = document.getElementById('origViewerMeta');
    const bodyEl = document.getElementById('origViewerBody');
    const dlBtn = document.getElementById('origViewerDownloadBtn');
    const adminChunkBtn = document.getElementById('origViewerAdminChunksBtn');
    if (!modal || !bodyEl) return;

    const vis = classifyFileVisual(fileObj);
    const orig = lookupOriginalFile(fileObj);
    const isAdminDebug = Boolean(options && options.isAdminDebug);

    if (titleEl) titleEl.textContent = fileObj.name || 'فایل';
    if (metaEl) {
      const parts = [vis.label];
      if (fileObj.pageCount) parts.push(fileObj.pageCount + ' صفحه');
      const sz = formatCompactSize(fileObj.size || (orig && orig.size));
      if (sz) parts.push(sz);
      metaEl.textContent = parts.join(' · ');
    }

    if (dlBtn) {
      if (orig && (orig.url || orig.dataUrl)) {
        dlBtn.href = orig.url || orig.dataUrl;
        dlBtn.download = fileObj.name || 'file';
        dlBtn.classList.remove('hidden');
      } else if (orig && typeof orig.rawText === 'string') {
        const blob = new Blob([orig.rawText], { type: 'text/plain;charset=utf-8' });
        dlBtn.href = URL.createObjectURL(blob);
        dlBtn.download = fileObj.name || 'note.txt';
        dlBtn.classList.remove('hidden');
      } else {
        dlBtn.classList.add('hidden');
      }
    }

    if (adminChunkBtn) {
      adminChunkBtn.classList.toggle('hidden', !isAdminDebug);
      adminChunkBtn.onclick = () => {
        if (options && typeof options.onOpenAdminChunks === 'function') {
          closeOriginalFileViewer();
          options.onOpenAdminChunks();
        }
      };
    }

    bodyEl.innerHTML = '';

    if (vis.type === 'pdf') {
      if (orig && orig.url) {
        bodyEl.innerHTML = `
          <iframe src="${escapeHtmlSafe(orig.url)}" title="${escapeHtmlSafe(fileObj.name)}" class="w-full h-[72vh] rounded-xl border border-white/10 bg-[#121210]"></iframe>
        `;
      } else {
        bodyEl.innerHTML = `
          <div class="py-12 px-6 text-center space-y-3">
            <div class="w-12 h-12 mx-auto rounded-2xl bg-rose-500/12 border border-rose-500/25 flex items-center justify-center">
              <i data-lucide="file-text" class="w-6 h-6 text-rose-400"></i>
            </div>
            <div class="text-sm font-semibold text-[#faf9f5]">${escapeHtmlSafe(fileObj.name)}</div>
            <p class="text-xs text-[#9b9990] max-w-md mx-auto leading-relaxed">
              پیش‌نمایش فایل اصلی PDF فقط در نشست فعلی مرورگر نگهداری می‌شود. برای مشاهده دوبارهٔ اصل سند، فایل را مجدداً آپلود کنید.
            </p>
          </div>
        `;
      }
    } else if (vis.type === 'image') {
      const src = (orig && (orig.dataUrl || orig.url)) || fileObj.previewDataUrl || '';
      if (src) {
        bodyEl.innerHTML = `
          <div class="flex items-center justify-center p-2 bg-[#121210] rounded-xl border border-white/10 min-h-[260px]">
            <img src="${escapeHtmlSafe(src)}" alt="${escapeHtmlSafe(fileObj.name)}" class="max-w-full max-h-[70vh] rounded-lg object-contain shadow-lg" />
          </div>
        `;
      } else {
        bodyEl.innerHTML = `
          <div class="py-12 px-6 text-center text-xs text-[#9b9990]">پیش‌نمایش تصویر اصلی فقط در نشست فعلی مرورگر در دسترس است.</div>
        `;
      }
    } else if (vis.type === 'excel') {
      const sheets = orig && Array.isArray(orig.sheets) && orig.sheets.length ? orig.sheets : null;
      if (sheets) {
        const sheetHtml = sheets.map((sh) => {
          const rows = Array.isArray(sh.rows) ? sh.rows.slice(0, 120) : [];
          if (!rows.length) return '';
          const header = rows[0] || [];
          const rest = rows.slice(1);
          return `
            <div class="mb-4">
              <div class="text-xs font-semibold text-emerald-300 mb-2 flex items-center gap-1.5">
                <i data-lucide="table" class="w-3.5 h-3.5"></i>
                <span>${escapeHtmlSafe(sh.name || 'Sheet')}</span>
                <span class="text-[10px] text-[#8a887f]">(${rows.length} ردیف)</span>
              </div>
              <div class="overflow-x-auto rounded-xl border border-white/10 bg-[#141411]">
                <table class="w-full text-xs text-right border-collapse">
                  <thead>
                    <tr class="bg-white/5 border-b border-white/10">
                      ${header.map(c => `<th class="px-3 py-2 font-semibold text-[#ecebe4] whitespace-nowrap">${escapeHtmlSafe(c)}</th>`).join('')}
                    </tr>
                  </thead>
                  <tbody>
                    ${rest.map(r => `<tr class="border-b border-white/5 hover:bg-white/[0.03]">${header.map((_, ci) => `<td class="px-3 py-1.5 text-[#c9c6bc] whitespace-nowrap">${escapeHtmlSafe(r[ci] ?? '')}</td>`).join('')}</tr>`).join('')}
                  </tbody>
                </table>
              </div>
            </div>
          `;
        }).join('');
        bodyEl.innerHTML = sheetHtml || '<div class="py-10 text-center text-xs text-[#9b9990]">این فایل اکسل خالی است.</div>';
      } else {
        bodyEl.innerHTML = `
          <div class="py-12 px-6 text-center space-y-2">
            <div class="text-sm font-semibold text-[#faf9f5]">${escapeHtmlSafe(fileObj.name)}</div>
            <p class="text-xs text-[#9b9990]">پیش‌نمایش جدول اصلی اکسل فقط در نشست فعلی مرورگر در دسترس است.</p>
          </div>
        `;
      }
    } else {
      const raw = (orig && typeof orig.rawText === 'string') ? orig.rawText : (typeof fileObj.rawText === 'string' ? fileObj.rawText : null);
      if (raw !== null) {
        const isNote = vis.type === 'note';
        bodyEl.innerHTML = isNote
          ? `<div class="p-5 rounded-xl bg-[#181713] border border-amber-500/20 text-sm text-[#ecebe4] leading-8 whitespace-pre-wrap font-sans max-h-[70vh] overflow-y-auto soft-scroll" dir="auto">${escapeHtmlSafe(raw)}</div>`
          : `<pre class="p-4 rounded-xl bg-[#121210] border border-white/10 text-xs text-[#d8d5ca] leading-6 overflow-auto max-h-[70vh] soft-scroll" dir="ltr"><code>${escapeHtmlSafe(raw)}</code></pre>`;
      } else {
        bodyEl.innerHTML = `
          <div class="py-12 px-6 text-center text-xs text-[#9b9990]">محتوای اصلی فایل فقط در نشست فعلی مرورگر در دسترس است.</div>
        `;
      }
    }

    modal.classList.remove('hidden');
    if (global.lucide) global.lucide.createIcons({ root: modal });
  }

  function closeOriginalFileViewer() {
    const modal = document.getElementById('originalFileViewerModal');
    if (modal) modal.classList.add('hidden');
    const bodyEl = document.getElementById('origViewerBody');
    if (bodyEl) bodyEl.innerHTML = '';
  }

  function renderFileTreeHtml(thread, isAdminDebug) {
    const files = (thread && Array.isArray(thread.workspaceFiles)) ? thread.workspaceFiles : [];
    const folders = (thread && Array.isArray(thread.userFolders)) ? thread.userFolders : [];

    if (!files.length && !folders.length) {
      return `
        <div class="h-full min-h-[210px] flex flex-col items-center justify-center text-center px-4 py-8 rounded-2xl border border-dashed border-white/10 bg-[#141411]/50">
          <div class="w-10 h-10 rounded-xl bg-white/5 border border-white/10 flex items-center justify-center mb-3">
            <i data-lucide="folder-open" class="w-5 h-5 text-[#9b9990]"></i>
          </div>
          <div class="text-xs font-semibold text-[#ecebe4]">هنوز فایلی اضافه نشده</div>
          <p class="mt-1.5 text-[11px] text-[#7f7d75] leading-relaxed">PDF، اکسل، یادداشت یا تصویر خود را آپلود کنید و در پوشه‌ها مرتب نگه دارید.</p>
        </div>
      `;
    }

    const folderMap = new Map(folders.map(fl => [fl.id, fl]));
    const renderFileRow = (f, idx, indented) => {
      const vis = classifyFileVisual(f);
      const isEnabled = f.enabled !== false;
      const sz = formatCompactSize(f.size);
      const subParts = [];
      if (f.pageCount) subParts.push(f.pageCount + ' صفحه');
      if (sz) subParts.push(sz);
      if (isAdminDebug) subParts.push(((f.chunks || []).length) + ' بخش');

      const folderOptions = [
        `<option value="" ${!f.folderId ? 'selected' : ''}>پوشه اصلی</option>`,
        ...folders.map(fl => `<option value="${escapeHtmlSafe(fl.id)}" ${f.folderId === fl.id ? 'selected' : ''}>📁 ${escapeHtmlSafe(fl.name)}</option>`)
      ].join('');

      return `
        <div class="tp-tree-file group ${indented ? 'mr-4' : ''} ${isEnabled ? '' : 'opacity-50'}" draggable="true" data-drag-ws-file="${idx}" data-file-idx="${idx}">
          <div class="flex items-center gap-2 min-w-0 flex-1 cursor-pointer py-1.5" data-open-orig-file="${idx}" title="کلیک برای مشاهده اصل فایل">
            <span class="w-7 h-7 rounded-lg border flex items-center justify-center shrink-0 ${vis.bgClass}">
              <i data-lucide="${vis.icon}" class="w-3.5 h-3.5 ${vis.colorClass}"></i>
            </span>
            <div class="min-w-0 flex-1">
              <div class="text-xs font-medium text-[#f2f1eb] truncate group-hover:text-white">${escapeHtmlSafe(f.name)}</div>
              ${subParts.length ? `<div class="text-[10px] text-[#7f7d75] truncate">${escapeHtmlSafe(subParts.join(' · '))}</div>` : ''}
            </div>
          </div>
          <div class="flex items-center gap-0.5 shrink-0 opacity-70 group-hover:opacity-100 transition">
            ${folders.length ? `
              <select data-move-ws-file="${idx}" title="انتقال به پوشه" class="tp-tree-move-select bg-[#141411] border border-white/10 rounded-md text-[10px] text-[#b8b5ab] px-1 py-0.5 max-w-[78px] focus:outline-none">
                ${folderOptions}
              </select>
            ` : ''}
            ${isAdminDebug ? `
              <button type="button" data-toggle-ws-file="${idx}" title="${isEnabled ? 'غیرفعال‌سازی برای مدل' : 'فعال‌سازی برای مدل'}" class="p-1 rounded-md hover:bg-white/10 ${isEnabled ? 'text-emerald-300' : 'text-[#7f7d75]'}">
                <i data-lucide="${isEnabled ? 'eye' : 'eye-off'}" class="w-3 h-3"></i>
              </button>
              <button type="button" data-preview-ws-file="${idx}" title="بازبینی چانک‌های داخلی (مدیر)" class="p-1 rounded-md hover:bg-white/10 text-amber-300">
                <i data-lucide="code-2" class="w-3 h-3"></i>
              </button>
            ` : ''}
            <button type="button" data-remove-ws-file="${idx}" title="حذف فایل" class="p-1 rounded-md hover:bg-rose-500/15 text-[#7f7d75] hover:text-rose-300 transition">
              <i data-lucide="x" class="w-3 h-3"></i>
            </button>
          </div>
        </div>
      `;
    };

    let html = '';

    // 1. Folders (Windows / GitHub Tree)
    for (const fl of folders) {
      const folderFiles = files.map((f, idx) => ({ f, idx })).filter(item => item.f && item.f.folderId === fl.id);
      const collapsed = Boolean(fl.collapsed);
      html += `
        <div class="tp-tree-folder" data-drop-folder="${escapeHtmlSafe(fl.id)}">
          <div class="tp-tree-folder-hdr group">
            <button type="button" data-toggle-user-folder="${escapeHtmlSafe(fl.id)}" class="flex items-center gap-1.5 min-w-0 flex-1 text-right py-1">
              <i data-lucide="${collapsed ? 'chevron-left' : 'chevron-down'}" class="w-3.5 h-3.5 text-[#8a887f] shrink-0"></i>
              <i data-lucide="${collapsed ? 'folder' : 'folder-open'}" class="w-4 h-4 text-amber-300/90 shrink-0"></i>
              <span class="text-xs font-semibold text-[#ecebe4] truncate">${escapeHtmlSafe(fl.name)}</span>
              <span class="text-[10px] text-[#7f7d75] font-mono-num shrink-0">(${folderFiles.length})</span>
            </button>
            <div class="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition shrink-0">
              <button type="button" data-rename-user-folder="${escapeHtmlSafe(fl.id)}" title="تغییر نام پوشه" class="p-1 rounded-md hover:bg-white/10 text-[#8a887f] hover:text-white">
                <i data-lucide="pencil" class="w-3 h-3"></i>
              </button>
              <button type="button" data-delete-user-folder="${escapeHtmlSafe(fl.id)}" title="حذف پوشه (فایل‌ها به ریشه منتقل می‌شوند)" class="p-1 rounded-md hover:bg-rose-500/15 text-[#8a887f] hover:text-rose-300">
                <i data-lucide="trash-2" class="w-3 h-3"></i>
              </button>
            </div>
          </div>
          ${collapsed ? '' : `
            <div class="tp-tree-folder-body">
              ${folderFiles.length
                ? folderFiles.map(item => renderFileRow(item.f, item.idx, true)).join('')
                : `<div class="mr-5 py-1.5 px-2 text-[10.5px] text-[#6d6b64] italic">فایل را اینجا بکشید و رها کنید</div>`
              }
            </div>
          `}
        </div>
      `;
    }

    // 2. Root-level files
    const rootFiles = files.map((f, idx) => ({ f, idx })).filter(item => item.f && (!item.f.folderId || !folderMap.has(item.f.folderId)));
    if (rootFiles.length || folders.length) {
      html += `
        <div class="tp-tree-root ${folders.length ? 'pt-1' : ''}" data-drop-folder="">
          ${rootFiles.map(item => renderFileRow(item.f, item.idx, false)).join('')}
        </div>
      `;
    }

    return html;
  }

  global.TokenPoolCleanUI = {
    version: '16.2',
    registerOriginalFile,
    lookupOriginalFile,
    classifyFileVisual,
    formatCompactSize,
    getCleanTierLabel,
    applyCleanModeClasses,
    renderOriginalFileViewer,
    closeOriginalFileViewer,
    renderFileTreeHtml
  };
})(typeof window !== 'undefined' ? window : globalThis);
