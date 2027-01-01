/**
 * TokenPool v17.0 — Full Cloud Sync Engine (Supabase Postgres + Storage)
 * 1. Persists chat threads, messages, folders & workspace file metadata in public.chat_threads
 * 2. Stores original uploaded files (PDF/Image/Excel/Note <= 15MB) in private Storage bucket 'user-files'
 *    and fetches signed URLs on demand so original files open even after reload or across devices
 * 3. Syncs Admin's global 5-tier config (pool_settings) to all users on login
 * 4. Refreshes real server spent_usd/budget_usd from public.profiles after chat turns
 */
(function (global) {
  'use strict';

  let sbClientCache = null;
  let syncTimer = null;
  const MAX_STORAGE_BYTES = 15 * 1024 * 1024; // 15 MB per file

  function getClient() {
    if (sbClientCache) return sbClientCache;
    const cfg = global.TokenPoolProdAuth && typeof global.TokenPoolProdAuth.getPublicConfig === 'function'
      ? global.TokenPoolProdAuth.getPublicConfig()
      : null;
    if (!cfg || !cfg.url || !cfg.publishableKey || !global.supabase) return null;
    sbClientCache = global.supabase.createClient(cfg.url, cfg.publishableKey);
    return sbClientCache;
  }

  async function getAuthClient() {
    const client = getClient();
    if (!client) return null;
    const { data } = await client.auth.getSession().catch(() => ({ data: null }));
    if (!data || !data.session || !data.session.user) return null;
    return { client, session: data.session, userId: data.session.user.id };
  }

  function sanitizeFilename(name) {
    return String(name || 'file')
      .replace(/[^a-zA-Z0-9._-]/g, '_')
      .replace(/_+/g, '_')
      .slice(0, 64) || 'file';
  }

  function stripHeavyBlobsForDb(thread) {
    const cleanMessages = (Array.isArray(thread.messages) ? thread.messages : []).slice(-120).map((m) => {
      const copy = { ...m };
      if (Array.isArray(copy.attachments)) {
        copy.attachments = copy.attachments.map((a) => {
          const ac = { ...a };
          if (ac.dataUrl && ac.dataUrl.length > 60000) delete ac.dataUrl;
          return ac;
        });
      }
      if (copy.generatedImage && copy.generatedImage.length > 120000) delete copy.generatedImage;
      return copy;
    });
    const cleanFiles = (Array.isArray(thread.workspaceFiles) ? thread.workspaceFiles : []).map((f) => {
      const fc = { ...f };
      if (fc.previewDataUrl && fc.previewDataUrl.length > 60000) delete fc.previewDataUrl;
      if (fc.images) delete fc.images;
      if (fc.rawText && fc.rawText.length > 80000) fc.rawText = fc.rawText.slice(0, 80000);
      return fc;
    });
    return {
      messages: cleanMessages,
      workspace_files: cleanFiles,
      user_folders: Array.isArray(thread.userFolders) ? thread.userFolders : [],
      running_summary: String(thread.runningSummary || '').slice(0, 20000)
    };
  }

  async function uploadOriginalFile(fileObj, keyId) {
    if (!fileObj || !fileObj.size || fileObj.size > MAX_STORAGE_BYTES) return null;
    const auth = await getAuthClient();
    if (!auth) return null;
    const safeName = sanitizeFilename(fileObj.name);
    const prefix = String(keyId || Date.now()).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32);
    const storagePath = `${auth.userId}/${prefix}_${safeName}`;
    try {
      const { error } = await auth.client.storage
        .from('user-files')
        .upload(storagePath, fileObj, { upsert: true, contentType: fileObj.type || 'application/octet-stream' });
      if (error) return null;
      return storagePath;
    } catch (_) {
      return null;
    }
  }

  async function getSignedFileUrl(storagePath, expiresSec = 600) {
    if (!storagePath) return null;
    const auth = await getAuthClient();
    if (!auth) return null;
    try {
      const { data, error } = await auth.client.storage
        .from('user-files')
        .createSignedUrl(storagePath, expiresSec);
      if (error || !data || !data.signedUrl) return null;
      return data.signedUrl;
    } catch (_) {
      return null;
    }
  }

  async function loadThreadsFromServer() {
    const auth = await getAuthClient();
    if (!auth) return null;
    try {
      const { data, error } = await auth.client
        .from('chat_threads')
        .select('id, title, messages, workspace_files, user_folders, running_summary, updated_at')
        .eq('user_id', auth.userId)
        .order('updated_at', { ascending: false })
        .limit(40);
      if (error || !Array.isArray(data)) return null;
      return data.map((row) => ({
        id: row.id,
        title: row.title || 'گفتگوی جدید',
        messages: Array.isArray(row.messages) ? row.messages : [],
        workspaceFiles: Array.isArray(row.workspace_files) ? row.workspace_files : [],
        userFolders: Array.isArray(row.user_folders) ? row.user_folders : [],
        runningSummary: row.running_summary || '',
        updatedAt: row.updated_at
      }));
    } catch (_) {
      return null;
    }
  }

  async function syncThreadNow(thread) {
    if (!thread || !thread.id) return false;
    const auth = await getAuthClient();
    if (!auth) return false;
    const payload = stripHeavyBlobsForDb(thread);
    try {
      const { error } = await auth.client
        .from('chat_threads')
        .upsert({
          id: String(thread.id),
          user_id: auth.userId,
          title: String(thread.title || 'گفتگوی جدید').slice(0, 120),
          messages: payload.messages,
          workspace_files: payload.workspace_files,
          user_folders: payload.user_folders,
          running_summary: payload.running_summary,
          updated_at: new Date().toISOString()
        }, { onConflict: 'id' });
      return !error;
    } catch (_) {
      return false;
    }
  }

  function scheduleThreadSync(thread) {
    if (!thread || !thread.id) return;
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
      syncThreadNow(thread).catch(() => {});
    }, 1200);
  }

  async function deleteThreadFromServer(threadId) {
    if (!threadId) return false;
    const auth = await getAuthClient();
    if (!auth) return false;
    try {
      const { error } = await auth.client
        .from('chat_threads')
        .delete()
        .eq('id', String(threadId))
        .eq('user_id', auth.userId);
      return !error;
    } catch (_) {
      return false;
    }
  }

  async function loadPoolSettings() {
    const auth = await getAuthClient();
    if (!auth) return null;
    try {
      const { data, error } = await auth.client
        .from('pool_settings')
        .select('tiers_json, tier_efforts_json, usd_to_toman, vision_reader_model, vision_fallback_model')
        .limit(1)
        .maybeSingle();
      if (error || !data) return null;
      return data;
    } catch (_) {
      return null;
    }
  }

  async function savePoolSettings(settingsObj) {
    const auth = await getAuthClient();
    if (!auth || !settingsObj) return false;
    try {
      const { data: existing } = await auth.client.from('pool_settings').select('id').limit(1).maybeSingle();
      const rowId = existing && existing.id ? existing.id : 1;
      const { error } = await auth.client
        .from('pool_settings')
        .upsert({
          id: rowId,
          tiers_json: settingsObj.tiers || null,
          tier_efforts_json: settingsObj.tierEfforts || null,
          usd_to_toman: Number(settingsObj.usdToToman || 301200),
          vision_reader_model: settingsObj.visionReaderModel || 'qwen3.8-flash',
          vision_fallback_model: settingsObj.visionFallbackModel || 'gpt-6-luna'
        }, { onConflict: 'id' });
      return !error;
    } catch (_) {
      return false;
    }
  }

  async function refreshMyProfile() {
    const auth = await getAuthClient();
    if (!auth) return null;
    try {
      const { data } = await auth.client
        .from('profiles')
        .select('id, budget_usd, spent_usd, allowed_tiers, locked, approval_status')
        .eq('id', auth.userId)
        .maybeSingle();
      return data || null;
    } catch (_) {
      return null;
    }
  }

  global.TokenPoolCloudSync = {
    version: '17.0',
    uploadOriginalFile,
    getSignedFileUrl,
    loadThreadsFromServer,
    syncThreadNow,
    scheduleThreadSync,
    deleteThreadFromServer,
    loadPoolSettings,
    savePoolSettings,
    refreshMyProfile
  };
})(typeof window !== 'undefined' ? window : globalThis);
