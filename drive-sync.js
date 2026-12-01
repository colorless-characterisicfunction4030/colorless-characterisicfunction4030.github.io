/* Google Drive private-ledger client for 記帳儲蓄.
 * Access is limited to the file the user picks. Never changes sharing.
 */
(function (root) {
  'use strict';

  var FILE_ID_KEY = 'financeApp_driveFileId';
  var FILE_NAME_KEY = 'financeApp_driveFileName';
  var TOKEN_KEY = 'financeApp_driveToken';
  var GIS_SRC = 'https://accounts.google.com/gsi/client';
  var GAPI_SRC = 'https://apis.google.com/js/api.js';
  var DRIVE_API = 'https://www.googleapis.com/drive/v3';
  var DRIVE_UPLOAD = 'https://www.googleapis.com/upload/drive/v3';

  var hooks = {
    getData: function () { return { transactions: [], goals: [], budgets: { overall: null, categories: {} }, recurringBills: [] }; },
    applySyncedData: function () {},
    showToast: function () {},
    showSyncBanner: function () {}
  };

  var tokenClient = null;
  var libsPromise = null;
  var pickerLoaded = false;
  var syncing = false;
  var pendingToken = null;

  function config() {
    return root.LEDGER_DRIVE_CONFIG || {};
  }

  function helpers() {
    return root.LedgerSync || {};
  }

  function ledgerTitle() {
    return config().ledgerTitle || '記帳儲蓄-ledger.json';
  }

  function $(id) {
    return document.getElementById(id);
  }

  function storedFileId() {
    try { return localStorage.getItem(FILE_ID_KEY) || ''; } catch (e) { return ''; }
  }

  function storedFileName() {
    try { return localStorage.getItem(FILE_NAME_KEY) || ''; } catch (e) { return ''; }
  }

  function rememberFile(id, name) {
    try {
      if (id) localStorage.setItem(FILE_ID_KEY, id);
      if (name) localStorage.setItem(FILE_NAME_KEY, name);
    } catch (e) { /* ignore quota */ }
  }

  function forgetFile() {
    try {
      localStorage.removeItem(FILE_ID_KEY);
      localStorage.removeItem(FILE_NAME_KEY);
    } catch (e) { /* ignore */ }
  }

  function readStoredToken() {
    try {
      var raw = sessionStorage.getItem(TOKEN_KEY);
      if (!raw) return null;
      var obj = JSON.parse(raw);
      if (!obj || !obj.access_token) return null;
      if (obj.expires_at && Date.now() > Number(obj.expires_at) - 15000) return null;
      return obj;
    } catch (e) {
      return null;
    }
  }

  function saveToken(resp) {
    if (!resp || !resp.access_token) return null;
    var expiresIn = Number(resp.expires_in) || 3600;
    var obj = {
      access_token: resp.access_token,
      expires_at: Date.now() + expiresIn * 1000
    };
    try { sessionStorage.setItem(TOKEN_KEY, JSON.stringify(obj)); } catch (e) { /* ignore */ }
    return obj;
  }

  function clearToken() {
    pendingToken = null;
    try { sessionStorage.removeItem(TOKEN_KEY); } catch (e) { /* ignore */ }
  }

  function isConnected() {
    return !!storedFileId();
  }

  function setBusy(isBusy) {
    syncing = !!isBusy;
    ['driveConnectBtn', 'driveSyncBtn', 'driveDisconnectBtn', 'drivePickBtn', 'driveCreateBtn'].forEach(function (id) {
      var el = $(id);
      if (el) el.disabled = isBusy || (id === 'driveConnectBtn' && !helpers().isDriveConfigured(config()));
    });
    if (isBusy) {
      var status = $('driveStatus');
      if (status) status.textContent = '同步中…';
    }
  }

  function refreshUi() {
    var configured = helpers().isDriveConfigured && helpers().isDriveConfigured(config());
    var connected = isConnected();
    var connectBtn = $('driveConnectBtn');
    var syncBtn = $('driveSyncBtn');
    var disconnectBtn = $('driveDisconnectBtn');
    var pickBtn = $('drivePickBtn');
    var createBtn = $('driveCreateBtn');
    var hint = $('driveConfigHint');
    var status = $('driveStatus');

    if (hint) hint.hidden = !!configured;
    if (connectBtn) {
      connectBtn.hidden = !!connected;
      connectBtn.disabled = !configured || syncing;
    }
    if (syncBtn) {
      syncBtn.hidden = !configured || !connected;
      syncBtn.disabled = syncing;
    }
    if (disconnectBtn) {
      disconnectBtn.hidden = !connected;
      disconnectBtn.disabled = syncing;
    }
    if (pickBtn) {
      pickBtn.hidden = !configured || !connected;
      pickBtn.disabled = syncing;
    }
    if (createBtn) {
      createBtn.hidden = true;
    }
    if (status) {
      if (!configured) {
        status.textContent = '尚未完成 Google 連線設定，暫時唔能夠連接。';
      } else if (!connected) {
        status.textContent = '尚未連接。';
      } else {
        status.textContent = '已連接私人帳本「' + (storedFileName() || ledgerTitle()) + '」。只會存取呢一個檔，唔會將佢公開。';
      }
    }
  }

  function notify(message, opts) {
    opts = opts || {};
    if (hooks.showSyncBanner) hooks.showSyncBanner(message, opts.duration);
    if (opts.toast && hooks.showToast) hooks.showToast(message);
  }

  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var existing = document.querySelector('script[data-ledger-drive-src="' + src + '"]');
      if (existing) {
        if (existing.getAttribute('data-loaded') === '1') resolve();
        else {
          existing.addEventListener('load', function () { resolve(); });
          existing.addEventListener('error', function () { reject(new Error('script')); });
        }
        return;
      }
      var s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.setAttribute('data-ledger-drive-src', src);
      s.onload = function () {
        s.setAttribute('data-loaded', '1');
        resolve();
      };
      s.onerror = function () { reject(new Error('script-load')); };
      document.head.appendChild(s);
    });
  }

  function loadLibraries() {
    if (libsPromise) return libsPromise;
    libsPromise = loadScript(GIS_SRC).then(function () {
      return loadScript(GAPI_SRC);
    }).then(function () {
      return new Promise(function (resolve, reject) {
        if (!root.gapi || !root.gapi.load) {
          pickerLoaded = false;
          resolve();
          return;
        }
        root.gapi.load('picker', {
          callback: function () {
            pickerLoaded = true;
            resolve();
          },
          onerror: function () {
            pickerLoaded = false;
            resolve();
          },
          timeout: 8000,
          ontimeout: function () {
            pickerLoaded = false;
            resolve();
          }
        });
      });
    }).catch(function (err) {
      libsPromise = null;
      throw err;
    });
    return libsPromise;
  }

  function ensureTokenClient() {
    if (tokenClient) return tokenClient;
    if (!root.google || !root.google.accounts || !root.google.accounts.oauth2) {
      throw Object.assign(new Error('gis-missing'), { code: 'network' });
    }
    tokenClient = root.google.accounts.oauth2.initTokenClient({
      client_id: config().clientId,
      scope: config().scope || 'https://www.googleapis.com/auth/drive.file',
      callback: function (resp) {
        if (pendingToken && typeof pendingToken.resolve === 'function') {
          if (resp && resp.error) {
            var err = Object.assign(new Error(resp.error), { code: 'auth' });
            pendingToken.reject(err);
          } else {
            pendingToken.resolve(saveToken(resp));
          }
          pendingToken = null;
        } else if (resp && !resp.error) {
          saveToken(resp);
        }
      },
      error_callback: function (err) {
        if (pendingToken && typeof pendingToken.reject === 'function') {
          var wrapped = Object.assign(new Error((err && (err.message || err.type)) || 'auth'), { code: 'auth' });
          pendingToken.reject(wrapped);
          pendingToken = null;
        }
      }
    });
    return tokenClient;
  }

  function requestToken(interactive) {
    var existing = readStoredToken();
    if (existing) return Promise.resolve(existing);
    return loadLibraries().then(function () {
      ensureTokenClient();
      return new Promise(function (resolve, reject) {
        pendingToken = { resolve: resolve, reject: reject };
        try {
          tokenClient.requestAccessToken({ prompt: interactive ? 'consent' : '' });
        } catch (err) {
          pendingToken = null;
          reject(Object.assign(err || new Error('auth'), { code: 'auth' }));
        }
      });
    });
  }

  function accessToken(interactive) {
    return requestToken(interactive).then(function (obj) {
      if (!obj || !obj.access_token) {
        throw Object.assign(new Error('auth'), { code: 'auth' });
      }
      return obj.access_token;
    });
  }

  function driveError(res, fallback) {
    var code = fallback || 'network';
    if (res && (res.status === 401 || res.status === 403)) code = 'auth';
    if (res && res.status === 404) code = 'not-found';
    var err = new Error('drive-' + (res && res.status ? res.status : code));
    err.code = code;
    err.status = res && res.status;
    return err;
  }

  async function driveFetch(url, options) {
    var res = await fetch(url, options);
    return res;
  }

  async function downloadFile(fileId, token) {
    var metaRes = await driveFetch(
      DRIVE_API + '/files/' + encodeURIComponent(fileId) + '?fields=id,name,mimeType,trashed',
      { headers: { Authorization: 'Bearer ' + token } }
    );
    if (!metaRes.ok) throw driveError(metaRes);
    var meta = await metaRes.json();
    if (meta.trashed) throw Object.assign(new Error('trashed'), { code: 'not-found' });
    if (meta.name) rememberFile(fileId, meta.name);

    var res = await driveFetch(
      DRIVE_API + '/files/' + encodeURIComponent(fileId) + '?alt=media',
      { headers: { Authorization: 'Bearer ' + token } }
    );
    if (!res.ok) throw driveError(res);
    var text = await res.text();
    if (!text || !String(text).trim()) return { transactions: [], goals: [] };
    try {
      return JSON.parse(text);
    } catch (err) {
      throw Object.assign(new Error('invalid'), { code: 'invalid' });
    }
  }

  async function uploadFile(fileId, token, payload) {
    var body = JSON.stringify(payload, null, 2);
    var res = await driveFetch(
      DRIVE_UPLOAD + '/files/' + encodeURIComponent(fileId) + '?uploadType=media',
      {
        method: 'PATCH',
        headers: {
          Authorization: 'Bearer ' + token,
          'Content-Type': 'application/json; charset=UTF-8'
        },
        body: body
      }
    );
    if (!res.ok) throw driveError(res, res.status === 412 ? 'conflict' : 'network');
    return res.json();
  }

  async function searchByTitle(token) {
    var title = ledgerTitle().replace(/'/g, "\\'");
    var q = "name = '" + title + "' and trashed = false";
    var url = DRIVE_API + '/files?pageSize=10&fields=files(id,name,modifiedTime)&q=' + encodeURIComponent(q);
    var res = await driveFetch(url, { headers: { Authorization: 'Bearer ' + token } });
    if (!res.ok) return [];
    var body = await res.json();
    return Array.isArray(body.files) ? body.files : [];
  }

  async function createLedgerFile(token, payload) {
    var metadata = {
      name: ledgerTitle(),
      mimeType: 'application/json'
    };
    var boundary = '-------ledgerPwa' + Date.now();
    var parts = [];
    parts.push('--' + boundary);
    parts.push('Content-Type: application/json; charset=UTF-8');
    parts.push('');
    parts.push(JSON.stringify(metadata));
    parts.push('--' + boundary);
    parts.push('Content-Type: application/json; charset=UTF-8');
    parts.push('');
    parts.push(JSON.stringify(payload || { transactions: [], goals: [] }, null, 2));
    parts.push('--' + boundary + '--');
    var res = await driveFetch(
      DRIVE_UPLOAD + '/files?uploadType=multipart&fields=id,name',
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + token,
          'Content-Type': 'multipart/related; boundary=' + boundary
        },
        body: parts.join('\r\n')
      }
    );
    if (!res.ok) throw driveError(res);
    return res.json();
  }

  function openPicker(token) {
    return new Promise(function (resolve, reject) {
      if (!helpers().isDrivePickerConfigured(config()) || !pickerLoaded || !root.google || !root.google.picker) {
        reject(Object.assign(new Error('picker-unavailable'), { code: 'picker' }));
        return;
      }
      var view = new root.google.picker.DocsView(root.google.picker.ViewId.DOCS);
      view.setMimeTypes('application/json,text/plain,application/octet-stream');
      view.setMode(root.google.picker.DocsViewMode.LIST);
      view.setIncludeFolders(true);
      view.setOwnedByMe(true);

      var builder = new root.google.picker.PickerBuilder()
        .addView(view)
        .setOAuthToken(token)
        .setDeveloperKey(config().apiKey)
        .setAppId(String(config().appId))
        .setTitle('揀私人帳本 ' + ledgerTitle())
        .setCallback(function (result) {
          if (!result) return;
          var action = result[root.google.picker.Response.ACTION];
          if (action === root.google.picker.Action.PICKED) {
            var doc = result[root.google.picker.Response.DOCUMENTS][0];
            var id = doc && doc[root.google.picker.Document.ID];
            var name = doc && doc[root.google.picker.Document.NAME];
            if (!id) {
              reject(Object.assign(new Error('picker-empty'), { code: 'picker' }));
              return;
            }
            resolve({ id: id, name: name || ledgerTitle() });
          } else if (action === root.google.picker.Action.CANCEL) {
            reject(Object.assign(new Error('cancelled'), { code: 'cancelled' }));
          }
        });
      try { builder.setOrigin(location.origin); } catch (e) { /* older picker */ }
      var picker = builder.build();
      picker.setVisible(true);
    });
  }

  function messageForError(result) {
    var code = result && result.error;
    if (code === 'invalid') return 'Google Drive 帳本檔讀唔到或格式不正確，未有改動本地資料。';
    if (code === 'auth') return '請先登入 Google，先可以同步私人帳本。';
    if (code === 'not-found') return '搵唔到已揀嘅帳本檔。請再連接一次，或者改揀檔案。';
    if (code === 'cancelled') return '未有揀帳本檔，暫時唔連接。';
    if (code === 'picker') return '未能打開 Google Drive 檔案選擇器。請稍後再試，或者建立新嘅私人帳本檔。';
    return '而家未能連接 Google Drive，可以稍後再同步。本地資料仍然可用。';
  }

  function applyResult(result) {
    if (!result) return;
    var changed = result.added > 0 || result.budgetsAdopted;
    if (changed && result.data && hooks.applySyncedData) {
      hooks.applySyncedData(result.data);
    }
    if (result.ok) {
      if (result.added > 0) {
        notify('已從 Google Drive 同步，新增了 ' + result.added + ' 筆記錄', { toast: true });
      } else {
        notify('已同步，冇新記錄需要合併', { toast: true });
      }
      return;
    }
    // Upload failed after a successful merge: keep local additions, ask to retry later.
    if (result.stage === 'upload' && changed && result.data && hooks.applySyncedData) {
      hooks.applySyncedData(result.data);
    }
    var msg = messageForError(result);
    if (result.stage === 'upload' && changed) {
      msg = '已合併到本地，但未能寫回 Google Drive，可以稍後再同步。';
    }
    notify(msg, { toast: true, duration: 7000 });
  }

  async function runSync(options) {
    var opts = options || {};
    var fileId = storedFileId();
    if (!fileId) {
      return { ok: false, error: 'auth', added: 0 };
    }
    var token;
    try {
      token = await accessToken(!!opts.interactive);
    } catch (err) {
      return { ok: false, error: (err && err.code) || 'auth', stage: 'auth', added: 0 };
    }
    var adapter = {
      download: function () { return downloadFile(fileId, token); },
      upload: function (payload) { return uploadFile(fileId, token, payload); }
    };
    return helpers().syncLedgerWithAdapter(hooks.getData(), adapter, { adoptBudgetsIfLocalEmpty: true });
  }

  async function syncNow(options) {
    if (syncing) return;
    if (!helpers().isDriveConfigured(config())) {
      notify('尚未完成 Google 連線設定。', { toast: true });
      refreshUi();
      return;
    }
    if (!isConnected()) {
      notify('請先連接 Google Drive 私人帳本。', { toast: true });
      refreshUi();
      return;
    }
    setBusy(true);
    try {
      var result = await runSync({ interactive: !!(options && options.interactive) });
      applyResult(result);
    } catch (err) {
      notify(messageForError({ error: (err && err.code) || 'network' }), { toast: true, duration: 7000 });
    } finally {
      setBusy(false);
      refreshUi();
    }
  }

  async function chooseFile(token, options) {
    var opts = options || {};
    if (!opts.skipSearch) {
      try {
        var found = await searchByTitle(token);
        if (found.length === 1) return { id: found[0].id, name: found[0].name || ledgerTitle() };
        if (found.length > 1) {
          found.sort(function (a, b) {
            return String(b.modifiedTime || '').localeCompare(String(a.modifiedTime || ''));
          });
          // Still prefer an explicit pick when several files share the title.
        }
      } catch (e) { /* drive.file search may be empty until a file is picked */ }
    }
    try {
      return await openPicker(token);
    } catch (err) {
      if (err && err.code === 'cancelled') throw err;
      if (opts.allowCreate !== false) {
        var ok = window.confirm(
          '未能揀到已有嘅「' + ledgerTitle() + '」。如果建立新檔，就唔會用到助手而家嗰份帳本。新檔只會你自己睇到，唔會公開。仍然要建立嗎？'
        );
        if (!ok) throw Object.assign(new Error('cancelled'), { code: 'cancelled' });
        var created = await createLedgerFile(token, helpers().buildBackupPayload(hooks.getData()));
        return { id: created.id, name: created.name || ledgerTitle() };
      }
      throw err;
    }
  }

  async function connect(options) {
    if (syncing) return;
    if (!helpers().isDriveConfigured(config())) {
      notify('尚未完成 Google 連線設定。', { toast: true });
      refreshUi();
      return;
    }
    setBusy(true);
    try {
      var token = await accessToken(true);
      var file = await chooseFile(token, options || {});
      rememberFile(file.id, file.name || ledgerTitle());
      refreshUi();
      notify('已連接私人帳本「' + (file.name || ledgerTitle()) + '」。只會存取呢一個檔，唔會將佢公開。', { toast: true, duration: 6000 });
      var result = await runSync({ interactive: false });
      applyResult(result);
    } catch (err) {
      var code = (err && err.code) || 'network';
      notify(messageForError({ error: code }), { toast: true, duration: 7000 });
    } finally {
      setBusy(false);
      refreshUi();
    }
  }

  async function pickOtherFile() {
    return connect({ skipSearch: true, allowCreate: false });
  }

  function disconnect() {
    if (syncing) return;
    var ok = window.confirm(
      '解除連接之後，打開 App 就唔會自動同步。本地資料同 Google Drive 入面嘅檔都唔會刪除，亦唔會改分享設定。確定？'
    );
    if (!ok) return;
    forgetFile();
    clearToken();
    notify('已解除 Google Drive 連接。本地資料仍然保留。', { toast: true });
    refreshUi();
  }

  async function autoSync() {
    refreshUi();
    if (!helpers().isDriveConfigured(config()) || !isConnected()) return;
    if (syncing) return;
    setBusy(true);
    try {
      var result = await runSync({ interactive: false });
      applyResult(result);
    } catch (err) {
      notify(messageForError({ error: (err && err.code) || 'network' }), { duration: 7000 });
    } finally {
      setBusy(false);
      refreshUi();
    }
  }

  function bindUi() {
    if ($('driveConnectBtn')) $('driveConnectBtn').addEventListener('click', function () { connect(); });
    if ($('driveSyncBtn')) $('driveSyncBtn').addEventListener('click', function () { syncNow({ interactive: true }); });
    if ($('driveDisconnectBtn')) $('driveDisconnectBtn').addEventListener('click', disconnect);
    if ($('drivePickBtn')) $('drivePickBtn').addEventListener('click', function () { pickOtherFile(); });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible' && isConnected()) autoSync();
    });
  }

  function init(nextHooks) {
    if (nextHooks) {
      hooks.getData = nextHooks.getData || hooks.getData;
      hooks.applySyncedData = nextHooks.applySyncedData || hooks.applySyncedData;
      hooks.showToast = nextHooks.showToast || hooks.showToast;
      hooks.showSyncBanner = nextHooks.showSyncBanner || hooks.showSyncBanner;
    }
    bindUi();
    refreshUi();
  }

  root.LedgerDrive = {
    init: init,
    connect: connect,
    disconnect: disconnect,
    syncNow: syncNow,
    autoSync: autoSync,
    refreshUi: refreshUi,
    isConnected: isConnected,
    pickOtherFile: pickOtherFile,
    _keys: { FILE_ID_KEY: FILE_ID_KEY, FILE_NAME_KEY: FILE_NAME_KEY, TOKEN_KEY: TOKEN_KEY }
  };
})(typeof self !== 'undefined' ? self : window);
