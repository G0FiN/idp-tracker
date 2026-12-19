/* idp-tracker-v1.5.0 */
const STORAGE_KEY = 'idp_tracker_items_v1';
const SHEET_URL_KEY = 'idp_tracker_sheet_url_v1';
const ENVS_KEY = 'idp_tracker_envs_v1';
const itemsKey = (id) => `idp_tracker_items_v2_${id}`;
const outboxKey = (id) => `idp_tracker_outbox_v1_${id}`;

const STATUS_LABELS = {
  queued: 'To Do',
  in_progress: 'Reading / Viewing',
  completed: 'Done'
};

const VALID_STATUS = new Set(Object.keys(STATUS_LABELS));
const MAX_TRIES = 5;

// Only http(s) links are kept: stops javascript: and similar links
function safeUrl(value) {
  const v = String(value || '').trim();
  try {
    const u = new URL(v);
    return u.protocol === 'http:' || u.protocol === 'https:' ? v : '';
  } catch (_) {
    return '';
  }
}

function validIso(value) {
  const d = new Date(value);
  return value && !Number.isNaN(d.getTime()) ? d.toISOString() : '';
}

// Makes any stored, imported or downloaded item well-formed; returns null if unusable
function normalizeItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || '');
  const title = String(raw.title || '').trim();
  if (!id || !title) return null;
  const status = VALID_STATUS.has(raw.status) ? raw.status : 'queued';
  const updatedAt = validIso(raw.updatedAt) || validIso(raw.createdAt) || new Date().toISOString();
  const createdAt = validIso(raw.createdAt) || updatedAt;
  const completedAt = status === 'completed' ? validIso(raw.completedAt) || updatedAt : '';
  return {
    id,
    title,
    url: safeUrl(raw.url),
    notes: String(raw.notes || ''),
    topic: String(raw.topic || '').trim() || 'Other',
    status,
    updatedAt,
    createdAt,
    completedAt
  };
}

function newId() {
  return crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

// Writes can fail when storage is full or blocked
function store(key, value) {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch (_) {
    document.getElementById('sync-status').textContent = 'Storage full or blocked: export a backup';
    return false;
  }
}

class ServerError extends Error {}

// JSON request with a timeout that also covers reading the body.
// Network problems and timeouts throw as they are; a reply that is not a success throws ServerError.
async function requestJson(url, options = {}, ms = 15000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, { ...options, signal: ctrl.signal });
    if (!res.ok) throw new ServerError(`HTTP ${res.status}`);
    try {
      return await res.json();
    } catch (err) {
      if (ctrl.signal.aborted) throw err;
      throw new ServerError('Unexpected reply from the script');
    }
  } finally {
    clearTimeout(timer);
  }
}

let envState = loadEnvState();
let items = loadLocalItems();
let sheetUrl = activeEnv().url;

// Register Service Worker for PWA installability & offline shell
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

// DOM elements
const navButtons = document.querySelectorAll('.nav-btn');
const views = document.querySelectorAll('.view');
const feedList = document.getElementById('feed-list');
const libraryList = document.getElementById('library-list');
const feedCount = document.getElementById('feed-count');
const libraryCount = document.getElementById('library-count');
const filterTopic = document.getElementById('filter-topic');
const filterStatus = document.getElementById('filter-status');
const addForm = document.getElementById('add-form');
const syncStatusEl = document.getElementById('sync-status');
const syncBtn = document.getElementById('sync-btn');
const settingsBtn = document.getElementById('settings-btn');
const settingsDialog = document.getElementById('settings-dialog');
const settingsForm = document.getElementById('settings-form');
const closeSettingsBtn = document.getElementById('close-settings-btn');
const envSelect = document.getElementById('env-select');
const envEditor = document.getElementById('env-editor');
const envAddBtn = document.getElementById('env-add-btn');
const exportJsonBtn = document.getElementById('export-json-btn');
const importJsonBtn = document.getElementById('import-json-btn');
const importJsonInput = document.getElementById('import-json-input');
const backupFeedback = document.getElementById('backup-feedback');
const reportFrom = document.getElementById('report-from');
const reportTo = document.getElementById('report-to');
const printReportBtn = document.getElementById('print-report-btn');
const kpiTotal = document.getElementById('kpi-total');
const kpiQueued = document.getElementById('kpi-queued');
const kpiProgress = document.getElementById('kpi-progress');
const kpiDone = document.getElementById('kpi-done');
const reportTopics = document.getElementById('report-topics');
const reportChart = document.getElementById('report-chart');
const reportItems = document.getElementById('report-items');

// Theme: dark unless the user picked light
const themeButtons = document.querySelectorAll('[data-theme-choice]');

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]').content = theme === 'light' ? '#f4f5fa' : '#10141f';
  themeButtons.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.themeChoice === theme)));
}

themeButtons.forEach((b) => b.addEventListener('click', () => {
  localStorage.setItem('idp_tracker_theme_v1', b.dataset.themeChoice);
  applyTheme(b.dataset.themeChoice);
}));
applyTheme(document.documentElement.dataset.theme);

// Dates are compared as local calendar days (toISOString would shift them to UTC)
function localDay(date) {
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// Report period, current month by default
const presetButtons = document.querySelectorAll('[data-preset]');
let activePreset = 'month';

function setPreset(name) {
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth();
  const ranges = {
    month: [new Date(y, m, 1), now],
    last: [new Date(y, m - 1, 1), new Date(y, m, 0)],
    quarter: [new Date(y, m - 2, 1), now],
    all: [null, now]
  };
  const [from, to] = ranges[name];
  reportFrom.value = from ? localDay(from) : '';
  reportTo.value = localDay(to);
  activePreset = name;
}
setPreset('month');

presetButtons.forEach((b) => b.addEventListener('click', () => {
  setPreset(b.dataset.preset);
  renderReport();
}));
[reportFrom, reportTo].forEach((input) => input.addEventListener('change', () => {
  activePreset = '';
  renderReport();
}));
printReportBtn.addEventListener('click', () => window.printWithProgress());

// Navigation
navButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    switchView(btn.dataset.view);
  });
});

const VIEW_KEY = 'idp_tracker_view_v1';
const VIEW_NAMES = [...navButtons].map((b) => b.dataset.view);

function switchView(viewName) {
  navButtons.forEach((b) => {
    b.classList.toggle('active', b.dataset.view === viewName);
    if (b.dataset.view === viewName) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  views.forEach((v) => v.classList.toggle('active', v.id === `view-${viewName}`));
  // Remember the tab and show it in the address (#reports), so reload, restart and bookmarks land here
  try { localStorage.setItem(VIEW_KEY, viewName); } catch (_) {}
  if (location.hash !== `#${viewName}`) history.replaceState(null, '', `#${viewName}`);
  window.dispatchEvent(new CustomEvent('idp:view'));
}

// An address like /#reports opens that tab
window.addEventListener('hashchange', () => {
  const name = location.hash.slice(1);
  if (VIEW_NAMES.includes(name)) switchView(name);
});

// Add new activity
const urlInput = document.getElementById('input-url');
urlInput.addEventListener('input', () => urlInput.setCustomValidity(''));

addForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const title = document.getElementById('input-title').value.trim();
  const url = urlInput.value.trim();
  const notes = document.getElementById('input-notes').value.trim();
  const topic = canonTopic(document.getElementById('input-topic').value);
  const status = document.getElementById('input-status').value;

  if (!title || !topic) return;
  if (url && !safeUrl(url)) {
    urlInput.setCustomValidity('Use a link that starts with http:// or https://');
    urlInput.reportValidity();
    return;
  }

  const now = new Date().toISOString();
  const newItem = {
    id: newId(),
    title,
    url,
    notes,
    topic,
    status,
    updatedAt: now,
    createdAt: now,
    completedAt: status === 'completed' ? now : ''
  };

  items.unshift(newItem);
  saveLocalItems();
  renderAll();
  addForm.reset();
  switchView('feed');

  await pushToSheet({ action: 'upsert', item: newItem });
});

// Keep one spelling per topic, whatever the capitalisation typed
function canonTopic(topic, exceptId = '') {
  const t = String(topic || '').trim();
  const hit = items.find((i) => i.id !== exceptId && i.topic.toLowerCase() === t.toLowerCase());
  return hit ? hit.topic : t;
}

// Filters
filterTopic.addEventListener('change', renderLibrary);
filterStatus.addEventListener('change', renderLibrary);

// Settings & Sync
settingsBtn.addEventListener('click', () => {
  envDraft = envState.list.map((e) => ({ ...e }));
  renderEnvEditor();
  backupFeedback.textContent = '';
  settingsDialog.showModal();
});

exportJsonBtn.addEventListener('click', () => {
  const payload = {
    version: 1,
    environment: activeEnv().name,
    exportedAt: new Date().toISOString(),
    items
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `idp-tracker-${activeEnv().name.replace(/[^\w-]+/g, '-').toLowerCase()}-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  backupFeedback.textContent = `Exported ${items.length} item(s).`;
});

importJsonBtn.addEventListener('click', () => {
  importJsonInput.value = '';
  importJsonInput.click();
});

// Link without tracking noise, used to recognise the same resource
function cleanUrl(value) {
  try {
    const u = new URL(value);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    const query = [...u.searchParams]
      .filter(([k]) => !/^(utm_|fbclid$|gclid$|mc_cid$|mc_eid$|ref$)/i.test(k))
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}=${v}`)
      .join('&');
    return `${host}${u.pathname.replace(/\/+$/, '')}${query ? `?${query}` : ''}`;
  } catch (_) {
    return '';
  }
}

// Two activities are the same when they share the cleaned link, or (without a link) title and topic
function dupKey(item) {
  const url = item.url ? cleanUrl(item.url) : '';
  if (url) return `u:${url}`;
  return `t:${item.title.toLowerCase().replace(/\s+/g, ' ').trim()}|${item.topic.toLowerCase()}`;
}

function describeFixes(raw, item) {
  const fixes = [];
  if (!String(raw.topic || '').trim()) fixes.push('topic set to Other');
  if (raw.status && !VALID_STATUS.has(raw.status)) fixes.push('unknown status set to queued');
  if (raw.url && !item.url) fixes.push('link removed (only http and https are allowed)');
  if ((raw.updatedAt && !validIso(raw.updatedAt)) || (raw.createdAt && !validIso(raw.createdAt))) fixes.push('invalid date replaced');
  return fixes;
}

const importDialog = document.getElementById('import-dialog');
const helpDialog = document.getElementById('help-dialog');
document.getElementById('import-ok').addEventListener('click', () => importDialog.close());
document.getElementById('help-ok').addEventListener('click', () => helpDialog.close());
document.getElementById('import-help-btn').addEventListener('click', () => helpDialog.showModal());

// Result of an import: counts first, then the details, a few lines per group
function showImportResult(title, groups) {
  document.getElementById('import-title').textContent = title;
  const body = document.getElementById('import-body');
  body.replaceChildren();
  groups.forEach(({ label, lines }) => {
    body.appendChild(el('p', 'import-line', label));
    if (!lines || !lines.length) return;
    const list = el('ul', 'import-details');
    lines.slice(0, 8).forEach((line) => list.appendChild(el('li', '', line)));
    if (lines.length > 8) list.appendChild(el('li', '', `…and ${lines.length - 8} more`));
    body.appendChild(list);
  });
  importDialog.showModal();
}

importJsonInput.addEventListener('change', async (e) => {
  const file = e.target.files && e.target.files[0];
  e.target.value = ''; // choosing the same file again must work
  if (!file) return;

  let parsed;
  try {
    parsed = JSON.parse(await file.text());
  } catch (_) {
    showImportResult('Could not import', [{ label: 'The file is not valid JSON. Nothing was changed.' }]);
    return;
  }
  const rawList = Array.isArray(parsed) ? parsed : parsed && parsed.items;
  if (!Array.isArray(rawList)) {
    showImportResult('Could not import', [{ label: 'Expected a list of activities, or an object with an "items" list. Nothing was changed.' }]);
    return;
  }

  // Build everything first, then save once and upload in the background
  const seenIds = new Set(items.map((i) => i.id));
  const seenKeys = new Set(items.map(dupKey));
  const added = [];
  const duplicates = [];
  const rejected = [];
  const fixed = [];
  rawList.forEach((entry, index) => {
    const row = `Row ${index + 1}`;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) { rejected.push(`${row}: not an object`); return; }
    if (typeof entry.title !== 'string' || !entry.title.trim()) { rejected.push(`${row}: missing title`); return; }
    const item = normalizeItem({ ...entry, id: entry.id ? String(entry.id) : newId() });
    item.topic = canonTopic(item.topic);
    if (seenIds.has(item.id) || seenKeys.has(dupKey(item))) { duplicates.push(`${row}: ${item.title}`); return; }
    seenIds.add(item.id);
    seenKeys.add(dupKey(item));
    added.push(item);
    const fixes = describeFixes(entry, item);
    if (fixes.length) fixed.push(`${row}: ${fixes.join(', ')}`);
  });

  items = [...added, ...items];
  saveLocalItems();
  renderAll();
  if (sheetUrl && added.length) {
    added.forEach((item) => queueOp(envState.active, { action: 'upsert', item }));
    updateSyncLabel();
    flushOutbox(envState.active);
  }
  backupFeedback.textContent = `Imported ${added.length} new item(s).`;

  const groups = [{ label: `Added: ${added.length}` }];
  if (duplicates.length) groups.push({ label: `Skipped as duplicates: ${duplicates.length}`, lines: duplicates });
  if (rejected.length) groups.push({ label: `Rejected: ${rejected.length}`, lines: rejected });
  if (fixed.length) groups.push({ label: `Fixed automatically: ${fixed.length}`, lines: fixed });
  showImportResult(added.length ? 'Import finished' : 'Nothing new to import', groups);
});

closeSettingsBtn.addEventListener('click', () => {
  settingsDialog.close();
});

settingsForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const previous = new Map(envState.list.map((env) => [env.id, env]));
  const list = envDraft.map((d) => ({ id: d.id, name: d.name.trim() || 'Environment', url: d.url.trim(), token: (d.token || '').trim() }));
  const seen = new Set();
  list.forEach((env) => {
    const base = env.name;
    let n = 2;
    while (seen.has(env.name.toLowerCase())) env.name = `${base} ${n++}`;
    seen.add(env.name.toLowerCase());
  });

  // Removed environments lose their local data
  previous.forEach((env, id) => {
    if (!list.some((n) => n.id === id)) {
      localStorage.removeItem(itemsKey(id));
      localStorage.removeItem(outboxKey(id));
    }
  });
  // A new or changed URL means a different sheet: upload everything it should hold
  list.forEach((env) => {
    const old = previous.get(env.id);
    if (env.url && (!old || old.url !== env.url)) {
      try {
        (JSON.parse(localStorage.getItem(itemsKey(env.id))) || []).forEach((item) => queueOp(env.id, { action: 'upsert', item }));
      } catch (_) {}
    }
  });

  envState.list = list;
  if (!list.some((env) => env.id === envState.active)) envState.active = list[0].id;
  saveEnvState();
  items = loadLocalItems();
  sheetUrl = activeEnv().url;
  settingsDialog.close();
  renderEnvSelect();
  renderAll();
  updateSyncLabel();
  flushAll();
  if (sheetUrl) await pullFromSheet();
});

syncBtn.addEventListener('click', async () => {
  if (!sheetUrl) {
    settingsBtn.click();
    return;
  }
  await retryFailed(envState.active);
  await pullFromSheet();
  flushAll();
});

// Environments: each has its own items, optional Apps Script URL and upload queue
function loadEnvState() {
  try {
    const raw = JSON.parse(localStorage.getItem(ENVS_KEY));
    if (raw && Array.isArray(raw.list) && raw.list.length) {
      if (!raw.list.some((e) => e.id === raw.active)) raw.active = raw.list[0].id;
      return raw;
    }
  } catch (_) {}
  // First run of this version: existing data becomes the "Main" environment
  const main = { id: 'main', name: 'Main', url: localStorage.getItem(SHEET_URL_KEY) || '', token: '' };
  const legacy = localStorage.getItem(STORAGE_KEY);
  if (legacy) store(itemsKey(main.id), legacy);
  const state = { active: main.id, list: [main] };
  store(ENVS_KEY, JSON.stringify(state));
  return state;
}

function saveEnvState() {
  store(ENVS_KEY, JSON.stringify(envState));
}

function activeEnv() {
  return envState.list.find((e) => e.id === envState.active) || envState.list[0];
}

function newEnvId() {
  return newId().slice(0, 8);
}

// Storage helpers. Items are repaired on load and saved back once if they changed.
function loadLocalItems() {
  const key = itemsKey(activeEnv().id);
  try {
    const raw = localStorage.getItem(key);
    if (raw) {
      const list = JSON.parse(raw).map(normalizeItem).filter(Boolean);
      const text = JSON.stringify(list);
      if (text !== raw) store(key, text);
      return list;
    }
  } catch (_) {}
  return [];
}

function saveLocalItems() {
  store(itemsKey(activeEnv().id), JSON.stringify(items));
}

// Upload queue (outbox), one per environment. The newest operation per item wins.
function readOutbox(envId) {
  try { return JSON.parse(localStorage.getItem(outboxKey(envId))) || []; } catch (_) { return []; }
}

function writeOutbox(envId, ops) {
  if (ops.length) store(outboxKey(envId), JSON.stringify(ops));
  else localStorage.removeItem(outboxKey(envId));
}

const opId = (op) => (op.action === 'delete' ? op.id : op.item.id);
const opSig = (op) => JSON.stringify({ ...op, tries: undefined });

function queueOp(envId, payload) {
  const ops = readOutbox(envId).filter((o) => opId(o) !== opId(payload));
  ops.push(payload);
  writeOutbox(envId, ops);
}

function pendingCount(envId) {
  return readOutbox(envId).length;
}

// Changes the script kept rejecting are parked here instead of blocking the queue
const failedKey = (id) => `idp_tracker_failed_v1_${id}`;

function readFailed(envId) {
  try { return JSON.parse(localStorage.getItem(failedKey(envId))) || []; } catch (_) { return []; }
}

function failedCount(envId) {
  return readFailed(envId).length;
}

async function retryFailed(envId) {
  const parked = readFailed(envId);
  if (!parked.length) return;
  localStorage.removeItem(failedKey(envId));
  parked.forEach((entry) => queueOp(envId, { ...entry.op, tries: 0 }));
  updateSyncLabel();
}

function updateSyncLabel(customText) {
  window.dispatchEvent(new CustomEvent('idp:sync', { detail: { syncing: customText === 'Syncing...' } }));
  if (customText) {
    syncStatusEl.textContent = customText;
    return;
  }
  const waiting = pendingCount(envState.active);
  const failed = failedCount(envState.active);
  if (!sheetUrl) syncStatusEl.textContent = 'Local storage mode';
  else if (failed) syncStatusEl.textContent = `${failed} change(s) failed to upload. Tap sync to retry`;
  else if (waiting) syncStatusEl.textContent = `${waiting} change(s) waiting to upload`;
  else syncStatusEl.textContent = 'Connected to server';
  renderEnvSelect();
}

function renderEnvSelect() {
  envSelect.replaceChildren(...envState.list.map((env) => {
    const opt = document.createElement('option');
    const waiting = env.url ? pendingCount(env.id) + failedCount(env.id) : 0;
    opt.value = env.id;
    opt.textContent = waiting ? `${env.name} (${waiting})` : env.name;
    return opt;
  }));
  envSelect.value = envState.active;
}

envSelect.addEventListener('change', () => setActiveEnv(envSelect.value));

// Another tab or window changed the same data
window.addEventListener('storage', (e) => {
  if (e.key === ENVS_KEY) {
    envState = loadEnvState();
    items = loadLocalItems();
    sheetUrl = activeEnv().url;
    renderAll();
    updateSyncLabel();
  } else if (e.key === itemsKey(envState.active)) {
    items = loadLocalItems();
    renderAll();
  } else if (e.key && (e.key.startsWith('idp_tracker_outbox_v1_') || e.key.startsWith('idp_tracker_failed_v1_'))) {
    updateSyncLabel();
  }
});

async function setActiveEnv(id) {
  if (!envState.list.some((e) => e.id === id)) return;
  envState.active = id;
  saveEnvState();
  items = loadLocalItems();
  sheetUrl = activeEnv().url;
  renderAll();
  updateSyncLabel();
  if (sheetUrl) {
    await flushOutbox(id);
    await pullFromSheet();
  }
}

// Environment editor in Settings
let envDraft = [];

function renderEnvEditor() {
  envEditor.replaceChildren(...envDraft.map((env) => {
    const row = el('div', 'env-row');
    const name = el('input', 'env-name');
    name.value = env.name;
    name.maxLength = 24;
    name.placeholder = 'Name';
    name.setAttribute('aria-label', 'Environment name');
    name.addEventListener('input', () => { env.name = name.value; });
    const remove = el('button', 'icon-btn');
    remove.type = 'button';
    remove.title = 'Remove environment';
    remove.setAttribute('aria-label', `Remove ${env.name}`);
    remove.disabled = envDraft.length === 1;
    remove.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
    remove.addEventListener('click', () => {
      let count = 0;
      try { count = (JSON.parse(localStorage.getItem(itemsKey(env.id))) || []).length; } catch (_) {}
      const waiting = pendingCount(env.id);
      const note = waiting ? ` ${waiting} change(s) not yet uploaded will be lost.` : '';
      if (!window.confirm(`Remove "${env.name}" and its ${count} activities from this device?${note}`)) return;
      envDraft = envDraft.filter((d) => d !== env);
      renderEnvEditor();
    });
    const url = el('input', 'env-url');
    url.type = 'url';
    url.value = env.url;
    url.placeholder = 'Apps Script URL (optional)';
    url.setAttribute('aria-label', `Apps Script URL for ${env.name}`);
    url.addEventListener('input', () => { env.url = url.value; });
    const token = el('input', 'env-token');
    token.type = 'password';
    token.autocomplete = 'off';
    token.value = env.token || '';
    token.placeholder = 'Access token (optional)';
    token.setAttribute('aria-label', `Access token for ${env.name}`);
    token.addEventListener('input', () => { env.token = token.value; });
    row.append(name, remove, url, token);
    return row;
  }));
}

envAddBtn.addEventListener('click', () => {
  envDraft.push({ id: newEnvId(), name: `Environment ${envDraft.length + 1}`, url: '' });
  renderEnvEditor();
  const names = envEditor.querySelectorAll('.env-name');
  names[names.length - 1].select();
});

// Google Sheets Apps Script sync
const flushing = new Set();
let retryTimer = 0;
let retryRound = 0;

const pullUrl = (env) => (env.token
  ? `${env.url}${env.url.includes('?') ? '&' : '?'}token=${encodeURIComponent(env.token)}`
  : env.url);

function parkOrCount(envId, op, message) {
  const ops = readOutbox(envId);
  const at = ops.findIndex((o) => opSig(o) === opSig(op));
  if (at < 0) return;
  ops[at].tries = (ops[at].tries || 0) + 1;
  if (ops[at].tries >= MAX_TRIES) {
    const [gone] = ops.splice(at, 1);
    store(failedKey(envId), JSON.stringify([...readFailed(envId), { op: { ...gone, tries: 0 }, error: message }]));
  }
  writeOutbox(envId, ops);
}

function scheduleRetry() {
  if (retryTimer) return;
  retryTimer = setTimeout(() => {
    retryTimer = 0;
    retryRound += 1;
    flushAll();
  }, Math.min(300000, 15000 * 2 ** retryRound));
}

// Send queued changes of one environment. A network problem stops the run and keeps the order.
// A reply that says no is counted per change; after MAX_TRIES it is parked so it cannot block the rest.
function flushOutbox(envId, quiet = false) {
  if (navigator.locks) {
    return navigator.locks.request(`idp-flush-${envId}`, { ifAvailable: true }, (lock) => (lock ? flushNow(envId, quiet) : undefined));
  }
  return flushNow(envId, quiet);
}

async function flushNow(envId, quiet) {
  const env = envState.list.find((e) => e.id === envId);
  if (!env || !env.url || flushing.has(envId) || !pendingCount(envId)) return;
  flushing.add(envId);
  const tried = new Set();
  let sent = 0;
  try {
    for (;;) {
      const op = readOutbox(envId).find((o) => !tried.has(opId(o)));
      if (!op) break;
      tried.add(opId(op));
      try {
        const data = await requestJson(env.url, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({ ...op, tries: undefined, token: env.token || undefined })
        });
        if (data.ok !== true) throw new ServerError(data.error || 'Rejected by the script');
        writeOutbox(envId, readOutbox(envId).filter((o) => opSig(o) !== opSig(op)));
        sent += 1;
      } catch (err) {
        if (!(err instanceof ServerError)) throw err;
        parkOrCount(envId, op, err.message);
      }
    }
    retryRound = 0;
    if (!quiet && envId === envState.active) {
      if (failedCount(envId)) updateSyncLabel();
      else if (sent) updateSyncLabel('Saved to server');
    }
  } catch (_) {
    if (!quiet && envId === envState.active) updateSyncLabel(`Offline: ${pendingCount(envId)} change(s) waiting`);
    scheduleRetry();
  } finally {
    flushing.delete(envId);
    renderEnvSelect();
  }
}

function flushAll() {
  return Promise.all(envState.list.map((env) => flushOutbox(env.id)));
}

window.addEventListener('online', flushAll);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') flushAll(); });

// Combine the sheet with local data: pending local changes and newer local edits win,
// and deletions made elsewhere (tombstones) are applied
function mergeRemote(envId, remote) {
  const ops = readOutbox(envId);
  const pendingDelete = new Set(ops.filter((o) => o.action === 'delete').map((o) => o.id));
  const pendingUpsert = new Set(ops.filter((o) => o.action === 'upsert').map((o) => o.item.id));
  const time = (s) => { const t = new Date(s).getTime(); return Number.isNaN(t) ? 0 : t; };
  const local = new Map(items.map((i) => [i.id, i]));
  const dead = new Set();
  const live = [];
  remote.forEach((r) => {
    if (!r || !r.id) return;
    if (r.deletedAt) { dead.add(String(r.id)); return; }
    const mine = local.get(String(r.id));
    // An older script does not store these two fields: keep ours
    if (mine && !r.createdAt) r.createdAt = mine.createdAt;
    if (mine && !r.completedAt && r.status === 'completed') r.completedAt = mine.completedAt;
    const item = normalizeItem(r);
    if (item) live.push(item);
  });

  const merged = [];
  live.forEach((r) => {
    if (pendingDelete.has(r.id)) return;
    const l = local.get(r.id);
    if (!l) { merged.push(r); return; }
    local.delete(r.id);
    merged.push(pendingUpsert.has(r.id) || time(l.updatedAt) > time(r.updatedAt) ? l : r);
  });

  // Only here: deleted elsewhere unless we still have an unsent edit, otherwise upload
  const localOnly = [...local.values()].filter((l) => !dead.has(l.id) || pendingUpsert.has(l.id));
  localOnly.forEach((l) => { if (!pendingUpsert.has(l.id)) queueOp(envId, { action: 'upsert', item: l }); });
  items = [...localOnly, ...merged];
  saveLocalItems();
  renderAll();
}

async function pullFromSheet() {
  if (!sheetUrl) return;
  const env = activeEnv();
  const envId = env.id;
  updateSyncLabel('Syncing...');
  try {
    await flushOutbox(envId, true);
    const data = await requestJson(pullUrl(env));
    if (envState.active !== envId) return;
    if (data.ok === false) throw new ServerError(data.error || 'Rejected by the script');
    if (Array.isArray(data.items)) {
      mergeRemote(envId, data.items);
      await flushOutbox(envId, true);
    }
    updateSyncLabel(pendingCount(envId) || failedCount(envId) ? undefined : 'Synced with server');
  } catch (err) {
    if (envState.active !== envId) return;
    updateSyncLabel(err instanceof ServerError && err.message === 'Unauthorized'
      ? 'Access token is missing or wrong'
      : 'Sync failed (using local cache)');
    if (!(err instanceof ServerError)) scheduleRetry();
  }
}

// Every change is queued first, then sent when possible
async function pushToSheet(payload) {
  if (!sheetUrl) return;
  const envId = envState.active;
  queueOp(envId, payload);
  updateSyncLabel();
  await flushOutbox(envId);
}

// Editing an activity: title, link, topic, notes and status. Dates are kept (status changes update the completion date).
const editDialog = document.getElementById('edit-dialog');
const editForm = document.getElementById('edit-form');
const editUrl = document.getElementById('edit-url');
let editingId = '';

editUrl.addEventListener('input', () => editUrl.setCustomValidity(''));
document.getElementById('edit-cancel').addEventListener('click', () => editDialog.close());

function openEdit(id) {
  const item = items.find((i) => i.id === id);
  if (!item) return;
  editingId = id;
  document.getElementById('edit-title').value = item.title;
  editUrl.value = item.url;
  editUrl.setCustomValidity('');
  document.getElementById('edit-notes').value = item.notes;
  document.getElementById('edit-topic').value = item.topic;
  document.getElementById('edit-status').value = item.status;
  editDialog.showModal();
}

editForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const item = items.find((i) => i.id === editingId);
  if (!item) { editDialog.close(); return; }
  const title = document.getElementById('edit-title').value.trim();
  const url = editUrl.value.trim();
  const topic = canonTopic(document.getElementById('edit-topic').value, item.id);
  if (!title || !topic) return;
  if (url && !safeUrl(url)) {
    editUrl.setCustomValidity('Use a link that starts with http:// or https://');
    editUrl.reportValidity();
    return;
  }
  const now = new Date().toISOString();
  const status = document.getElementById('edit-status').value;
  item.title = title;
  item.url = url;
  item.topic = topic;
  item.notes = document.getElementById('edit-notes').value.trim();
  if (status !== item.status) {
    item.status = status;
    item.completedAt = status === 'completed' ? now : '';
  }
  item.updatedAt = now;
  saveLocalItems();
  editDialog.close();
  renderAll();
  await pushToSheet({ action: 'upsert', item });
});

// BL-040: a tap outside a dialog, Escape and the phone's Back act like Cancel. A dialog with changes asks first.
const discardDialog = document.getElementById('discard-dialog');
let discardThen = null;
function closeOnOutside(dialog, isDirty, onClose) {
  const close = () => { dialog.close(); if (onClose) onClose(); };
  const requestClose = () => {
    if (!isDirty()) { close(); return; }
    discardThen = close;
    discardDialog.showModal();
  };
  // Only a click that both starts and ends on the backdrop (outside the dialog's box) counts: selecting text never closes it
  const outside = (e) => {
    if (e.target !== dialog) return false;
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  let downOutside = false;
  dialog.addEventListener('pointerdown', (e) => { downOutside = outside(e); });
  dialog.addEventListener('click', (e) => { if (downOutside && outside(e)) requestClose(); downOutside = false; });
  dialog.addEventListener('cancel', (e) => { e.preventDefault(); requestClose(); });
}
closeOnOutside(discardDialog, () => false, () => { discardThen = null; }); // outside, Escape or Back = Keep editing
document.getElementById('discard-keep').addEventListener('click', () => { discardDialog.close(); discardThen = null; });
document.getElementById('discard-yes').addEventListener('click', () => {
  const then = discardThen; discardThen = null; discardDialog.close(); if (then) then();
});

function editIsDirty() {
  const item = items.find((i) => i.id === editingId);
  if (!item) return false;
  return document.getElementById('edit-title').value !== item.title || editUrl.value !== item.url
    || document.getElementById('edit-notes').value !== item.notes || document.getElementById('edit-topic').value !== item.topic
    || document.getElementById('edit-status').value !== item.status;
}
const envFields = (list) => JSON.stringify(list.map((e) => [e.id, e.name, e.url, e.token || '']));
closeOnOutside(editDialog, editIsDirty);
closeOnOutside(settingsDialog, () => envFields(envDraft) !== envFields(envState.list));
closeOnOutside(importDialog, () => false);
closeOnOutside(helpDialog, () => false);

// Item actions
async function updateItemStatus(id, newStatus) {
  const item = items.find((i) => i.id === id);
  if (!item || item.status === newStatus) return;
  const now = new Date().toISOString();
  item.status = newStatus;
  item.updatedAt = now;
  item.completedAt = newStatus === 'completed' ? now : '';
  saveLocalItems();
  if (newStatus === 'completed' && window.animateDone) await window.animateDone(id);
  renderAll();
  await pushToSheet({ action: 'upsert', item });
}

async function deleteItem(id) {
  items = items.filter((i) => i.id !== id);
  saveLocalItems();
  renderAll();
  await pushToSheet({ action: 'delete', id, deletedAt: new Date().toISOString() });
}

// Rendering
function renderAll() {
  renderTopicOptions();
  renderFeed();
  renderLibrary();
  renderReport();
}

const STATUS_ORDER = ['completed', 'in_progress', 'queued'];

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// Bar made of one segment per status, sized against `total`
function stackSegments(container, list, total) {
  STATUS_ORDER.forEach((status) => {
    const count = list.filter((i) => i.status === status).length;
    if (!count) return;
    const seg = el('span');
    seg.dataset.status = status;
    seg.style.setProperty('--size', `${(count / total) * 100}%`);
    container.appendChild(seg);
  });
}

// A completed activity counts on the day it was completed, any other on the day it was added
function reportDay(item) {
  return localDay(new Date(item.status === 'completed' ? item.completedAt : item.createdAt));
}

function formatDay(day) {
  return new Date(`${day}T00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

function renderReport() {
  if (reportFrom.value && reportTo.value && reportFrom.value > reportTo.value) {
    [reportFrom.value, reportTo.value] = [reportTo.value, reportFrom.value];
  }
  const fromStr = reportFrom.value;
  const toStr = reportTo.value;
  presetButtons.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.preset === activePreset)));
  document.getElementById('report-period').textContent =
    `${activeEnv().name} · ${fromStr ? formatDay(fromStr) : 'Beginning'} to ${toStr ? formatDay(toStr) : 'today'}`;

  const inPeriod = items.filter((item) => {
    const day = reportDay(item);
    return (!fromStr || day >= fromStr) && (!toStr || day <= toStr);
  });
  const count = (status) => inPeriod.filter((i) => i.status === status).length;

  kpiTotal.textContent = String(inPeriod.length);
  kpiQueued.textContent = String(count('queued'));
  kpiProgress.textContent = String(count('in_progress'));
  kpiDone.textContent = String(count('completed'));
  document.getElementById('kpi-rate').textContent =
    `${inPeriod.length ? Math.round((count('completed') / inPeriod.length) * 100) : 0}%`;

  const split = document.getElementById('report-split');
  split.replaceChildren();
  stackSegments(split, inPeriod, inPeriod.length);

  const topics = new Map();
  inPeriod.forEach((item) => {
    const key = (item.topic || 'Other').toLowerCase();
    const entry = topics.get(key) || [item.topic || 'Other', []];
    entry[1].push(item);
    topics.set(key, entry);
  });
  const entries = [...topics.values()].sort((a, b) => b[1].length - a[1].length);

  reportTopics.replaceChildren();
  entries.forEach(([topic, list]) => {
    const row = el('div', 'topic-bar-row');
    const track = el('div', 'stack');
    stackSegments(track, list, entries[0][1].length);
    row.append(el('span', 'topic-name', topic), track, el('span', 'num', String(list.length)));
    reportTopics.appendChild(row);
  });
  if (!entries.length) reportTopics.appendChild(el('p', 'hint', 'No activities in this period.'));

  reportItems.replaceChildren();
  STATUS_ORDER.flatMap((s) => inPeriod.filter((i) => i.status === s)).forEach((item) => {
    const row = el('div', 'report-item-row');
    row.dataset.status = item.status;
    const main = el('div', 'item-main', item.title);
    main.appendChild(el('small', '', item.topic));
    row.append(main, el('span', 'item-status', STATUS_LABELS[item.status] || item.status));
    reportItems.appendChild(row);
  });
  if (!inPeriod.length) reportItems.appendChild(el('p', 'hint', 'Nothing here yet. Try a wider period.'));

  drawMonthlyChart();
}

// Six months ending with the "To" date
function drawMonthlyChart() {
  const end = reportTo.value ? new Date(`${reportTo.value}T00:00`) : new Date();
  const months = [];
  for (let i = 5; i >= 0; i -= 1) {
    const d = new Date(end.getFullYear(), end.getMonth() - i, 1);
    const key = localDay(d).slice(0, 7);
    months.push({
      label: d.toLocaleString('en-US', { month: 'short' }),
      list: items.filter((item) => reportDay(item).startsWith(key))
    });
  }
  const max = Math.max(1, ...months.map((m) => m.list.length));

  reportChart.replaceChildren();
  months.forEach((m) => {
    const col = el('div', 'month');
    const bar = el('div', 'month-bar');
    stackSegments(bar, m.list, max);
    col.append(el('span', 'num', String(m.list.length)), bar, el('span', '', m.label));
    reportChart.appendChild(col);
  });
  reportChart.setAttribute('aria-label', months.map((m) => `${m.label}: ${m.list.length}`).join(', '));
}

function renderTopicOptions() {
  const current = filterTopic.value;
  const byKey = new Map();
  items.forEach((i) => { if (i.topic && !byKey.has(i.topic.toLowerCase())) byKey.set(i.topic.toLowerCase(), i.topic); });
  const topics = [...byKey.values()].sort();
  filterTopic.innerHTML = '<option value="all">All Topics</option>';
  topics.forEach((topic) => {
    const opt = document.createElement('option');
    opt.value = topic;
    opt.textContent = topic;
    filterTopic.appendChild(opt);
  });
  filterTopic.value = topics.includes(current) ? current : 'all';
}

function renderFeed() {
  const activeItems = items.filter((i) => i.status !== 'completed');
  feedCount.textContent = String(activeItems.length);
  renderList(feedList, activeItems, 'No active activities. Tap "+ Add" to save a new idea or resource.');
}

function renderLibrary() {
  const topicVal = filterTopic.value;
  const statusVal = filterStatus.value;
  const filtered = items.filter((i) => {
    const matchTopic = topicVal === 'all' || i.topic.toLowerCase() === topicVal.toLowerCase();
    const matchStatus = statusVal === 'all' || i.status === statusVal;
    const query = document.getElementById('library-search').value.trim().toLowerCase();
    const matchText = !query || `${i.title} ${i.topic} ${i.notes || ''}`.toLowerCase().includes(query);
    return matchTopic && matchStatus && matchText;
  });
  libraryCount.textContent = String(filtered.length);
  renderList(libraryList, filtered, 'No matching resources found.');
}

function renderList(container, list, emptyMessage) {
  container.innerHTML = '';
  if (list.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = emptyMessage;
    container.appendChild(empty);
    return;
  }

  list.forEach((item) => {
    const card = document.createElement('article');
    card.className = 'card activity-card';
    card.dataset.status = item.status;
    card.dataset.id = item.id;

    const top = document.createElement('div');
    top.className = 'activity-top';

    const title = document.createElement('h3');
    title.className = 'activity-title';
    title.textContent = item.title;

    const topic = document.createElement('span');
    topic.className = 'topic-tag';
    topic.textContent = item.topic;

    top.append(title, topic);
    card.appendChild(top);

    if (safeUrl(item.url)) {
      const link = document.createElement('a');
      link.className = 'activity-link';
      link.href = item.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = item.url;
      card.appendChild(link);
    }

    if (item.notes) {
      const notesEl = document.createElement('p');
      notesEl.className = 'activity-notes';
      notesEl.textContent = item.notes;
      card.appendChild(notesEl);
    }

    const row = document.createElement('div');
    row.className = 'status-row';

    const pills = document.createElement('div');
    pills.className = 'status-pills';

    Object.entries(STATUS_LABELS).forEach(([statusKey, label]) => {
      const pill = document.createElement('button');
      pill.type = 'button';
      pill.className = `status-pill${item.status === statusKey ? ' active' : ''}`;
      pill.dataset.status = statusKey;
      pill.setAttribute('aria-pressed', String(item.status === statusKey));
      pill.textContent = label;
      pill.addEventListener('click', () => updateItemStatus(item.id, statusKey));
      pills.appendChild(pill);
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'delete-btn';
    delBtn.title = 'Delete';
    delBtn.setAttribute('aria-label', `Delete ${item.title}`);
    delBtn.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13"/></svg>';
    window.holdToConfirm?.(delBtn, () => deleteItem(item.id));
    delBtn.title = 'Hold to delete';
    delBtn.setAttribute('aria-label', `Hold to delete ${item.title}`);

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'edit-btn';
    editBtn.title = 'Edit';
    editBtn.setAttribute('aria-label', `Edit ${item.title}`);
    editBtn.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4"/></svg>';
    editBtn.addEventListener('click', () => openEdit(item.id));

    // The pencil sits next to the topic; the bottom row keeps its room for the status buttons
    const meta = document.createElement('div');
    meta.className = 'top-meta';
    meta.append(topic, editBtn);
    top.replaceChildren(title, meta);
    row.append(pills, delBtn);
    card.appendChild(row);
    container.appendChild(card);
  });
}

// Ask the browser to keep this data when storage is low
navigator.storage?.persist?.().catch(() => {});

// BL-021: a page shared from another app fills the Add form. Nothing is saved until Save is tapped.
function takeShared() {
  const query = new URLSearchParams(location.search);
  const [title, text, link] = ['title', 'text', 'url'].map((k) => (query.get(k) || '').trim());
  if (!title && !text && !link) return false;
  // Clean the address first, so a reload does not fill the form again
  history.replaceState(null, '', location.pathname);
  // Many Android apps put the link inside the text
  const found = (text.match(/https?:\/\/\S+/i) || [''])[0];
  const inText = found.replace(/[.,;:!?"'»]+$/, '');
  const rest = text.replace(found, ' ').replace(/\s+/g, ' ').trim();
  document.getElementById('input-title').value = title || rest;
  urlInput.value = safeUrl(link) || safeUrl(inText);
  document.getElementById('input-notes').value = title && rest !== title ? rest : '';
  return true;
}

// Start with shared content, else on the tab from the address, else the one used last, else Feed
if (takeShared()) {
  switchView('add');
} else {
  const fromHash = location.hash.slice(1);
  const saved = localStorage.getItem(VIEW_KEY);
  switchView(VIEW_NAMES.includes(fromHash) ? fromHash : VIEW_NAMES.includes(saved) ? saved : 'feed');
}

// Initial render
updateSyncLabel();
renderAll();
flushAll();
if (sheetUrl) {
  pullFromSheet();
}
