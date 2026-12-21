/* idp-tracker-v1.8.0 */
const STORAGE_KEY = 'idp_tracker_items_v1';
const ENVS_KEY = 'idp_tracker_envs_v1';
const itemsKey = (id) => `idp_tracker_items_v2_${id}`;
const outboxKey = (id) => `idp_tracker_outbox_v1_${id}`; // changes waiting for the server, and the ones it refused (sync.js)
const failedKey = (id) => `idp_tracker_failed_v1_${id}`;

const STATUS_LABELS = {
  queued: 'To Do',
  in_progress: 'Reading / Viewing',
  completed: 'Done'
};

const VALID_STATUS = new Set(Object.keys(STATUS_LABELS));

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

let envState = loadEnvState();
let items = loadLocalItems();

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
const closeSettingsBtn = document.getElementById('close-settings-btn');
const envSwitch = document.getElementById('env-switch');
const envMenu = document.getElementById('env-menu');
const envEditor = document.getElementById('env-editor');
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

// BL-017: dates of 1-1 meetings, per environment, newest first. Only the date is kept (and when it changed, for the sync).
const meetingsKey = (envId) => `idp_tracker_oneonones_v1_${envId}`;
const isDay = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);
function loadMeetings(envId = envState.active) {
  let list = [];
  try { list = JSON.parse(localStorage.getItem(meetingsKey(envId))) || []; } catch (_) {}
  return (Array.isArray(list) ? list : []).filter((m) => m && typeof m.id === 'string' && isDay(m.date)).sort((a, b) => b.date.localeCompare(a.date));
}
function saveMeetings(list, envId = envState.active) {
  return list.length ? store(meetingsKey(envId), JSON.stringify(list)) : (localStorage.removeItem(meetingsKey(envId)), true);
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
  const last = loadMeetings()[0];
  if (name === 'oneonone' && last) ranges.oneonone = [new Date(`${last.date}T00:00`), now];
  const [from, to] = ranges[name] || ranges.month;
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

  await pushChanges([{ action: 'upsert', item: newItem }]);
});

// Keep one spelling per topic, whatever the capitalisation typed
// `more`: activities not saved yet that count too (the rows taken so far from an import file, BL-048)
function canonTopic(topic, exceptId = '', more = []) {
  const t = String(topic || '').trim();
  const hit = [...items, ...more].find((i) => i.id !== exceptId && i.topic.toLowerCase() === t.toLowerCase());
  return hit ? hit.topic : t;
}

// Filters
filterTopic.addEventListener('change', renderLibrary);
filterStatus.addEventListener('change', renderLibrary);

// Settings & Sync
settingsBtn.addEventListener('click', () => {
  envBefore = envState.list.map((e) => ({ ...e }));
  envDraft = envState.list.map((e) => ({ ...e }));
  envOpen = null;
  showSettingsSection(null);
  renderEnvEditor();
  renderAccount();
  feedbackStatus.textContent = '';
  renderFeedbackSection();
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
    item.topic = canonTopic(item.topic, '', added);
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
  pushChanges(added.map((item) => ({ action: 'upsert', item })));
  backupFeedback.textContent = `Imported ${added.length} new item(s).`;

  const groups = [{ label: `Added: ${added.length}` }];
  if (duplicates.length) groups.push({ label: `Skipped as duplicates: ${duplicates.length}`, lines: duplicates });
  if (rejected.length) groups.push({ label: `Rejected: ${rejected.length}`, lines: rejected });
  if (fixed.length) groups.push({ label: `Fixed automatically: ${fixed.length}`, lines: fixed });
  showImportResult(added.length ? 'Import finished' : 'Nothing new to import', groups);
});

closeSettingsBtn.addEventListener('click', () => settingsDialog.close());

// BL-069: Settings is a list of sections with their values; a tap opens one on its own screen.
// Back (the arrow, Escape or the phone's Back) goes one step back; a tap outside or the cross closes Settings.
const settingsBack = document.getElementById('settings-back');
const settingsList = document.getElementById('settings-list');
let settingsOpen = null;
function renderSettingsValues() {
  document.getElementById('value-appearance').textContent = document.documentElement.dataset.theme === 'light' ? 'Light' : 'Dark';
  const active = activeEnv();
  document.getElementById('value-environments').textContent = `${envState.list.length} · ${active.name}`;
  const v = document.querySelector('script[src*="app.js?v="]');
  document.getElementById('value-about').textContent = v ? `Version ${new URL(v.src, location.href).searchParams.get('v')}` : '';
  if (typeof renderAccountValue === 'function') renderAccountValue();
}
function showSettingsSection(name) {
  settingsOpen = name;
  settingsList.hidden = Boolean(name);
  let title = 'Settings';
  document.querySelectorAll('.settings-section').forEach((sec) => {
    sec.hidden = sec.dataset.section !== name;
    if (!sec.hidden) title = sec.dataset.title;
  });
  settingsBack.hidden = !name;
  document.getElementById('settings-heading').textContent = title;
  if (!name) renderSettingsValues();
}
settingsList.addEventListener('click', (e) => {
  const row = e.target.closest('.settings-row');
  if (!row) return;
  showSettingsSection(row.dataset.section);
  const first = document.querySelector(`.settings-section[data-section="${row.dataset.section}"]`).querySelector('button:not([hidden]), input, summary');
  if (first && row.dataset.section !== 'environments') first.focus();
});
function settingsStepBack() {
  if (settingsOpen === 'environments' && envOpen) {
    const out = document.getElementById('env-back') || document.getElementById('env-cancel');
    if (out) { out.click(); return; }
  }
  if (settingsOpen) {
    const was = settingsOpen;
    showSettingsSection(null);
    settingsList.querySelector(`[data-section="${was}"]`).focus();
    return;
  }
  settingsDialog.close();
}
settingsBack.addEventListener('click', settingsStepBack);
settingsDialog.addEventListener('close', () => { commitEnvs(); envOpen = null; });

// BL-069: every change of the environments is applied at once (Create, Delete, leaving a name, closing Settings)
function commitEnvs() {
  if (envFields(envDraft) === envFields(envBefore)) return;
  // Only what was changed here is applied: a sync may have added or renamed environments while Settings were open
  const before = new Map(envBefore.map((env) => [env.id, env.name]));
  const removed = new Set(envBefore.filter((env) => !envDraft.some((d) => d.id === env.id)).map((env) => env.id));
  const drafts = envDraft.map((d) => ({ id: d.id, name: d.name.trim() || 'Environment', color: d.color })).filter((d) => before.get(d.id) !== d.name);
  const list = envState.list.filter((env) => !removed.has(env.id)).map((env) => ({ ...env }));
  drafts.forEach((d) => {
    const known = list.find((env) => env.id === d.id);
    if (known) known.name = d.name;
    else list.push({ ...d, color: list.some((env) => env.color === d.color) ? nextColor(list) : d.color });
  });
  const seen = new Set();
  list.forEach((env) => {
    const base = env.name;
    let n = 2;
    while (seen.has(env.name.toLowerCase())) env.name = `${base} ${n++}`;
    seen.add(env.name.toLowerCase());
  });
  const old = new Map(envState.list.map((env) => [env.id, env.name]));
  const changes = [...[...removed].map((id) => ({ id, removed: true })), ...list.filter((env) => old.get(env.id) !== env.name)];
  removed.forEach(dropLocalEnv); // BL-049: its waiting and refused changes go too
  setEnvironments(list);
  renderAll();
  updateSyncLabel();
  pushEnvironments(changes);
  envBefore = envState.list.map((env) => ({ ...env }));
  envDraft = envState.list.map((env) => ({ ...env }));
}

// Environments: each has its own activities
function loadEnvState() {
  try {
    const raw = JSON.parse(localStorage.getItem(ENVS_KEY));
    if (raw && Array.isArray(raw.list) && raw.list.length) {
      if (!raw.list.some((e) => e.id === raw.active)) raw.active = raw.list[0].id;
      // BL-014: the address and token of a Google Sheet, and what waited for it, are not needed any more
      if (raw.list.some((e) => 'url' in e || 'token' in e)) {
        raw.list = raw.list.map((e) => ({ id: e.id, name: e.name }));
        raw.list.forEach((e) => [outboxKey, failedKey].forEach((key) => localStorage.removeItem(key(e.id))));
        localStorage.removeItem('idp_tracker_sheet_url_v1');
        store(ENVS_KEY, JSON.stringify(raw));
      }
      // BL-002: every environment has its own colour, given once in list order ("Main" gets the first)
      if (raw.list.some((e) => !validColor(e.color))) {
        raw.list = withColors(raw.list);
        store(ENVS_KEY, JSON.stringify(raw));
      }
      return raw;
    }
  } catch (_) {}
  // First run of this version: existing data becomes the "Main" environment
  const main = { id: 'main', name: 'Main', color: 0 };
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

// BL-002: 8 colours (styles.css, .env-c0 to .env-c7). The first one no other environment has; when all are used, they repeat
// Function declarations only: loadEnvState() runs before the constants of this file exist
function validColor(c) {
  return Number.isInteger(c) && c >= 0 && c < 8;
}
function nextColor(list) {
  const used = new Set(list.map((e) => e.color));
  for (let c = 0; c < 8; c++) if (!used.has(c)) return c;
  return list.length % 8;
}
function withColors(list) {
  const out = [];
  list.forEach((e) => out.push(validColor(e.color) ? e : { ...e, color: nextColor(out.filter((x) => validColor(x.color)).concat(list.filter((x) => validColor(x.color)))) }));
  return out;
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

// BL-002: the switcher in the top bar is the app's own list, not the system picker
function envLabel(env) {
  const waiting = account ? pendingCount(env.id) + failedCount(env.id) : 0;
  return waiting ? `${env.name} (${waiting})` : env.name;
}
function envDot(env) {
  return el('span', `env-dot env-c${validColor(env.color) ? env.color : 0}`);
}

function renderEnvSwitcher() {
  const active = activeEnv();
  envSwitch.className = `env-pill env-c${validColor(active.color) ? active.color : 0}`;
  envSwitch.dataset.id = active.id;
  envSwitch.setAttribute('aria-label', `Environment: ${active.name}`);
  envSwitch.replaceChildren(envDot(active), el('span', 'env-label', envLabel(active)), el('span', 'env-caret', '\u25BE'));
  envMenu.replaceChildren(...envState.list.map((env) => {
    const opt = el('li', `env-option env-c${validColor(env.color) ? env.color : 0}`);
    opt.setAttribute('role', 'option');
    opt.setAttribute('aria-selected', String(env.id === envState.active));
    opt.tabIndex = -1;
    opt.dataset.id = env.id;
    opt.append(envDot(env), el('span', 'env-label', envLabel(env)));
    return opt;
  }));
}

function openEnvMenu() {
  envMenu.hidden = false;
  envSwitch.setAttribute('aria-expanded', 'true');
  (envMenu.querySelector('[aria-selected="true"]') || envMenu.firstElementChild).focus();
}
function closeEnvMenu(focusPill) {
  if (envMenu.hidden) return;
  envMenu.hidden = true;
  envSwitch.setAttribute('aria-expanded', 'false');
  if (focusPill) envSwitch.focus();
}
function chooseEnv(opt) {
  closeEnvMenu(true);
  if (opt && opt.dataset.id !== envState.active) setActiveEnv(opt.dataset.id);
}
envSwitch.addEventListener('click', () => (envMenu.hidden ? openEnvMenu() : closeEnvMenu(false)));
envSwitch.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown' && envMenu.hidden) { e.preventDefault(); openEnvMenu(); }
});
envMenu.addEventListener('click', (e) => chooseEnv(e.target.closest('[role="option"]')));
envMenu.addEventListener('keydown', (e) => {
  const opts = [...envMenu.querySelectorAll('[role="option"]')];
  const at = opts.indexOf(document.activeElement);
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    opts[(at + (e.key === 'ArrowDown' ? 1 : opts.length - 1)) % opts.length].focus();
  } else if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault(); chooseEnv(opts[at]);
  } else if (e.key === 'Escape') {
    e.preventDefault(); closeEnvMenu(true);
  } else if (e.key === 'Tab') closeEnvMenu(false);
});
document.addEventListener('pointerdown', (e) => {
  if (!envMenu.hidden && !e.target.closest('.env-wrap')) closeEnvMenu(false);
});

// Another tab or window changed the same data
window.addEventListener('storage', (e) => {
  if (e.key === ENVS_KEY) {
    envState = loadEnvState();
    items = loadLocalItems();
    renderAll();
    updateSyncLabel();
  } else if (e.key === itemsKey(envState.active)) {
    items = loadLocalItems();
    renderAll();
  } else if (e.key === meetingsKey(envState.active)) {
    renderReport();
  } else if (e.key && (e.key.startsWith('idp_tracker_outbox_v1_') || e.key.startsWith('idp_tracker_failed_v1_'))) {
    updateSyncLabel();
  }
});

async function setActiveEnv(id) {
  if (!envState.list.some((e) => e.id === id)) return;
  envState.active = id;
  saveEnvState();
  items = loadLocalItems();
  renderAll();
  updateSyncLabel();
  await syncNow();
}

// Environment editor in Settings: what is being edited, and what it was when Settings opened
let envDraft = [];
let envBefore = [];

// BL-002: Settings show the names; a tap opens the details (name, colour, Delete) in the same dialog.
// BL-069: a change is applied at once: Create, Delete, and a new name when you leave it or close Settings.
let envOpen = null; // null: the list; an environment of the draft; or { isNew: true, ... } while creating one

function renderEnvEditor() {
  if (envOpen) { renderEnvDetails(envOpen); return; }
  const rows = envDraft.map((env) => {
    const row = el('button', `env-item env-c${env.color}`);
    row.type = 'button';
    row.dataset.id = env.id;
    row.append(envDot(env), el('span', 'env-label', env.name || 'Environment'), el('span', 'env-chevron', '\u203A'));
    row.addEventListener('click', () => { envOpen = env; renderEnvEditor(); });
    return row;
  });
  const add = el('button', 'env-item env-new', '+ New environment');
  add.type = 'button';
  add.id = 'env-new';
  add.addEventListener('click', () => {
    envOpen = { isNew: true, id: newEnvId(), name: '', color: nextColor(envDraft) };
    renderEnvEditor();
  });
  envEditor.replaceChildren(...rows, add);
}

function renderEnvDetails(env) {
  const box = el('div', 'env-details');
  const name = el('input', 'env-name');
  name.id = 'env-name-input';
  name.value = env.name;
  name.maxLength = 24;
  name.placeholder = 'Name';
  name.setAttribute('aria-label', 'Environment name');
  const label = el('label', 'field');
  label.append(el('span', '', 'Name'), name);
  const colour = el('p', 'env-colour');
  colour.append(el('span', '', 'Colour'), envDot(env), el('span', 'hint', 'Given automatically'));
  const actions = el('div', 'modal-actions env-detail-actions');
  const back = () => { envOpen = null; commitEnvs(); renderEnvEditor(); envEditor.querySelector(`[data-id="${env.id}"]`)?.focus(); };
  if (env.isNew) {
    const cancel = el('button', 'secondary-btn', 'Cancel');
    cancel.type = 'button'; cancel.id = 'env-cancel';
    cancel.addEventListener('click', back);
    const create = el('button', 'primary-btn', 'Create');
    create.type = 'button'; create.id = 'env-create';
    create.disabled = !name.value.trim();
    name.addEventListener('input', () => { env.name = name.value; create.disabled = !name.value.trim(); });
    create.addEventListener('click', () => {
      if (!name.value.trim()) return;
      envDraft.push({ id: env.id, name: name.value.trim(), color: env.color });
      back();
    });
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); create.click(); } });
    actions.append(cancel, create);
  } else {
    name.addEventListener('input', () => { env.name = name.value; });
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); back(); } });
    if (envDraft.length > 1) {
      const remove = el('button', 'secondary-btn danger-btn', 'Delete');
      remove.type = 'button'; remove.id = 'env-delete';
      remove.addEventListener('click', () => {
        let count = 0;
        try { count = (JSON.parse(localStorage.getItem(itemsKey(env.id))) || []).length; } catch (_) {}
        const waiting = pendingCount(env.id) + failedCount(env.id); // BL-049: failed uploads are lost too
        const note = waiting ? ` ${waiting} change(s) not yet uploaded will be lost.` : '';
        if (!window.confirm(`Remove "${env.name}" and its ${count} activities ${account ? 'from all your devices' : 'from this device'}?${note}`)) return;
        envDraft = envDraft.filter((d) => d !== env);
        envOpen = null; commitEnvs(); renderEnvEditor();
      });
      actions.append(remove);
    }
    const done = el('button', 'secondary-btn', 'Back');
    done.type = 'button'; done.id = 'env-back';
    done.addEventListener('click', back);
    actions.append(done);
  }
  box.append(label, colour, actions);
  envEditor.replaceChildren(box);
  name.focus();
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
  await pushChanges([{ action: 'upsert', item }]);
});

// BL-040: a tap outside a dialog, Escape and the phone's Back act like Cancel. A dialog with changes asks first.
const discardDialog = document.getElementById('discard-dialog');
let discardThen = null;
function closeOnOutside(dialog, isDirty, onClose, onCancel) {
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
  dialog.addEventListener('cancel', (e) => { e.preventDefault(); (onCancel || requestClose)(); }); // onCancel: Escape or Back steps back instead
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
const envFields = (list) => JSON.stringify(list.map((e) => [e.id, e.name]));
closeOnOutside(editDialog, editIsDirty);
closeOnOutside(settingsDialog, () => false, null, settingsStepBack); // BL-069: nothing waits for a Save
closeOnOutside(importDialog, () => false);
closeOnOutside(helpDialog, () => false);

// BL-008: feedback (Settings). The version, environment and device are added; never activities.
const feedbackDialog = document.getElementById('feedback-dialog');
const feedbackSubject = document.getElementById('feedback-subject');
const feedbackText = document.getElementById('feedback-text');
const feedbackError = document.getElementById('feedback-error');
const feedbackStatus = document.getElementById('feedback-status');
const feedbackIsDirty = () => Boolean(feedbackSubject.value.trim() || feedbackText.value.trim());
function renderFeedbackSection() {
  document.getElementById('row-feedback').hidden = !IDP_CONFIG.api;
  const waiting = typeof feedbackWaiting === 'function' ? feedbackWaiting() : 0;
  if (waiting) feedbackStatus.textContent = `${waiting} feedback waiting to be sent.`;
}
document.getElementById('feedback-btn').addEventListener('click', () => {
  document.getElementById('feedback-form').reset();
  feedbackError.textContent = '';
  const d = feedbackDetails();
  document.getElementById('feedback-details').textContent = `Added automatically: app ${d.version}, environment "${d.environment}", ${d.device}. Never your activities.`;
  feedbackDialog.showModal();
  feedbackSubject.focus();
});
document.getElementById('feedback-cancel').addEventListener('click', () => {
  if (!feedbackIsDirty()) { feedbackDialog.close(); return; }
  discardThen = () => feedbackDialog.close();
  discardDialog.showModal();
});
closeOnOutside(feedbackDialog, feedbackIsDirty);
document.getElementById('feedback-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const title = feedbackSubject.value.trim();
  const description = feedbackText.value.trim();
  if (!title || !description) {
    feedbackError.textContent = !title ? 'Write a short title.' : 'Write what happened or what you would like.';
    (!title ? feedbackSubject : feedbackText).focus();
    return;
  }
  const type = document.querySelector('input[name="feedback-type"]:checked').value;
  let id;
  try {
    id = queueFeedback({ type, title, description });
  } catch (_) {
    feedbackError.textContent = 'Storage full or blocked: the feedback could not be saved. Try again later.';
    return;
  }
  feedbackDialog.close();
  feedbackStatus.textContent = 'Sending...';
  const result = await deliverFeedback(id);
  feedbackStatus.textContent = {
    sent: 'Thank you! Your feedback was sent.',
    offline: 'Saved. It will be sent when you are online.',
    signin: 'Saved. It will be sent once you sign in (Account, above).'
  }[result];
});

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
  await pushChanges([{ action: 'upsert', item }]);
}

async function deleteItem(id) {
  items = items.filter((i) => i.id !== id);
  saveLocalItems();
  renderAll();
  await pushChanges([{ action: 'delete', id, deletedAt: new Date().toISOString() }]);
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
  const meetings = loadMeetings();
  document.querySelector('[data-preset="oneonone"]').hidden = !meetings.length;
  renderMeetings(meetings);
  renderOneOnOneCompare(meetings);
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

  drawMonthlyChart(meetings);
}

// ---- BL-017: 1-1 meetings in the report
const meetingList = document.getElementById('meeting-list');
const meetingForm = document.getElementById('meeting-form');
const meetingDate = document.getElementById('meeting-date');
const meetingError = document.getElementById('meeting-error');
let meetingEditing = '';

function changeMeetings(change) {
  const list = loadMeetings().filter((m) => m.id !== change.id);
  if (!change.deletedAt) list.push({ id: change.id, date: change.date, updatedAt: change.updatedAt });
  if (!saveMeetings(list.sort((a, b) => b.date.localeCompare(a.date)))) { meetingError.textContent = 'Storage full or blocked: export a backup'; return; }
  meetingEditing = '';
  renderReport();
  pushMeetings([{ env: envState.active, ...change }]);
}

function sameDayTaken(date, exceptId) {
  if (!loadMeetings().some((m) => m.date === date && m.id !== exceptId)) return false;
  meetingError.textContent = `There is already a 1-1 on ${formatDay(date)}.`;
  return true;
}

function renderMeetings(meetings) {
  if (!meetingDate.value) meetingDate.value = localDay(new Date());
  meetingList.replaceChildren(...meetings.map((m) => {
    const row = el('li', 'meeting-row');
    row.dataset.id = m.id;
    if (m.id !== meetingEditing) {
      const open = el('button', 'meeting-day', formatDay(m.date));
      open.type = 'button';
      open.setAttribute('aria-label', `1-1 on ${formatDay(m.date)}: change or delete`);
      open.addEventListener('click', () => { meetingEditing = m.id; meetingError.textContent = ''; renderReport(); meetingList.querySelector('.meeting-edit input')?.focus(); });
      row.append(open);
      return row;
    }
    const box = el('div', 'meeting-edit');
    const input = el('input');
    input.type = 'date'; input.value = m.date; input.required = true; input.setAttribute('aria-label', 'Date of the 1-1');
    const save = el('button', 'secondary-btn', 'Save');
    save.type = 'button';
    save.addEventListener('click', () => {
      if (!isDay(input.value) || sameDayTaken(input.value, m.id)) return;
      changeMeetings({ id: m.id, date: input.value, updatedAt: new Date().toISOString() });
    });
    const remove = el('button', 'secondary-btn danger-btn', 'Delete');
    remove.type = 'button';
    remove.addEventListener('click', () => {
      if (!window.confirm(`Delete the 1-1 on ${formatDay(m.date)}?`)) return;
      changeMeetings({ id: m.id, deletedAt: new Date().toISOString() });
    });
    const cancel = el('button', 'secondary-btn', 'Cancel');
    cancel.type = 'button';
    cancel.addEventListener('click', () => { meetingEditing = ''; meetingError.textContent = ''; renderReport(); });
    box.append(input, save, remove, cancel);
    row.append(box);
    return row;
  }));
  if (!meetings.length) meetingList.append(el('li', 'hint', 'No 1-1 yet.'));
}

meetingForm.addEventListener('submit', (e) => {
  e.preventDefault();
  meetingError.textContent = '';
  if (!isDay(meetingDate.value) || sameDayTaken(meetingDate.value)) return;
  changeMeetings({ id: newId(), date: meetingDate.value, updatedAt: new Date().toISOString() });
});

// Completed, added and in progress in a stretch of days, by the report's rule:
// a completed activity on the day it was completed, any other on the day it was added; "added" is every activity added then
function stretchCounts(from, to) {
  const inside = (day) => day && day >= from && day <= to;
  return {
    completed: items.filter((i) => i.status === 'completed' && inside(reportDay(i))).length,
    added: items.filter((i) => inside(localDay(new Date(i.createdAt)))).length,
    progress: items.filter((i) => i.status === 'in_progress' && inside(reportDay(i))).length
  };
}

function renderOneOnOneCompare(meetings) {
  const box = document.getElementById('oneonone-compare');
  box.hidden = !meetings.length;
  if (!meetings.length) { box.replaceChildren(); return; }
  const dayBefore = (d) => { const x = new Date(`${d}T00:00`); x.setDate(x.getDate() - 1); return localDay(x); };
  const short = (d) => new Date(`${d}T00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  const cols = [{ title: `Since 1-1 on ${short(meetings[0].date)}`, n: stretchCounts(meetings[0].date, localDay(new Date())) }];
  if (meetings[1]) cols.push({ title: `${short(meetings[1].date)} to ${short(dayBefore(meetings[0].date))}`, n: stretchCounts(meetings[1].date, dayBefore(meetings[0].date)) });
  const table = el('table', 'compare-table');
  const head = el('tr');
  head.append(el('th', '', ''), ...cols.map((c) => el('th', '', c.title)));
  table.append(head, ...[['Completed', 'completed'], ['Added', 'added'], ['In progress', 'progress']].map(([label, key]) => {
    const tr = el('tr');
    tr.dataset.row = key;
    tr.append(el('th', '', label), ...cols.map((c) => el('td', 'num', String(c.n[key]))));
    return tr;
  }));
  box.replaceChildren(table);
}

// Six months ending with the "To" date
function drawMonthlyChart(meetings = loadMeetings()) {
  const end = reportTo.value ? new Date(`${reportTo.value}T00:00`) : new Date();
  const months = [];
  for (let i = 5; i >= 0; i -= 1) {
    const d = new Date(end.getFullYear(), end.getMonth() - i, 1);
    const key = localDay(d).slice(0, 7);
    months.push({
      label: d.toLocaleString('en-US', { month: 'short' }),
      list: items.filter((item) => reportDay(item).startsWith(key)),
      meetings: meetings.filter((m) => m.date.startsWith(key)).map((m) => m.date).sort()
    });
  }
  const max = Math.max(1, ...months.map((m) => m.list.length));

  reportChart.replaceChildren();
  months.forEach((m) => {
    const col = el('div', 'month');
    const bar = el('div', 'month-bar');
    stackSegments(bar, m.list, max);
    col.append(el('span', 'num', String(m.list.length)), bar, el('span', '', m.label));
    // BL-017: a marker for every 1-1 in the month; the bubble names their dates
    const marks = el('span', 'meet-marks');
    m.meetings.forEach((d) => { const dot = el('i', 'meet-mark'); dot.title = `1-1 on ${formatDay(d)}`; marks.append(dot); });
    col.append(marks);
    if (m.meetings.length) col.dataset.meetings = m.meetings.map((d) => new Date(`${d}T00:00`).getDate()).join(', ');
    reportChart.appendChild(col);
  });
  reportChart.setAttribute('aria-label', months.map((m) => `${m.label}: ${m.list.length}` + (m.meetings.length ? `, 1-1 on ${m.meetings.map(formatDay).join(', ')}` : '')).join(', '));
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

// Initial render. sync.js, loaded next, shows the sync status and starts the first sync.
renderAll();
