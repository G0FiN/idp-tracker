/* idp-tracker-v1.8.0 */
// Signing in and syncing with the server (BL-014). app.js keeps the activities on the device; this file sends and receives them.
// Every change is stored on the device and queued first, then sent. The server decides which change is the newest (server/lib/sync.js).
const ACCOUNT_KEY = 'idp_tracker_account_v1';
const ENV_OUTBOX_KEY = 'idp_tracker_env_outbox_v1';
const MEET_OUTBOX_KEY = 'idp_tracker_meet_outbox_v1'; // BL-017: changes of 1-1 dates, { env, id, date, updatedAt } or { env, id, deletedAt }
const FEEDBACK_OUTBOX_KEY = 'idp_tracker_feedback_outbox_v1'; // BL-008: feedback not sent yet, { id, type, title, description, version, environment, device }
const BATCH = 200; // the most changes the server takes at once
const BATCH_CHARS = 1000000;

const accountInfo = document.getElementById('account-info');
const googleButton = document.getElementById('google-button');
const signOutBtn = document.getElementById('sign-out-btn');

// The server said no, or answered with something that is not from it
class ServerError extends Error {
  constructor(message, status = 0) { super(message); this.status = status; }
}

// { token, id, email, name, since, joining }. `since`: the last change seen. An empty token: the session ended, the data stays.
let account = readAccount();

function readAccount() {
  try { return JSON.parse(localStorage.getItem(ACCOUNT_KEY)) || null; } catch (_) { return null; }
}

// Without the write the next sync would skip changes, so a full storage stops the sync
function mustStore(key, value) {
  if (!store(key, JSON.stringify(value))) throw new StorageError();
}
class StorageError extends Error {}

function saveAccount() { mustStore(ACCOUNT_KEY, account); }

// JSON request with a timeout that also covers reading the body.
// Network problems and timeouts throw as they are; a reply that is not a success throws ServerError.
async function requestJson(path, { body, token, method = body ? 'POST' : 'GET' } = {}, ms = 20000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body) headers['Content-Type'] = 'application/json';
    const res = await fetch(IDP_CONFIG.api + path, { method, headers, body: body && JSON.stringify(body), cache: 'no-store', signal: ctrl.signal });
    let data = null;
    try {
      data = await res.json();
    } catch (err) {
      if (ctrl.signal.aborted) throw err;
    }
    // Only the server's own answers count: a tunnel or a Wi-Fi sign-in page must not sign anybody out
    if (!res.ok) throw new ServerError((data && data.error) || 'unexpected_reply', data && data.error ? res.status : 0);
    if (!data || typeof data !== 'object') throw new ServerError('unexpected_reply');
    return data;
  } finally {
    clearTimeout(timer);
  }
}

// ---- Queues: one for each environment, and one for the environments themselves. The newest change of a thing replaces an older one.
function readList(key) {
  try { return JSON.parse(localStorage.getItem(key)) || []; } catch (_) { return []; }
}
function writeList(key, list) {
  if (list.length) return store(key, JSON.stringify(list));
  localStorage.removeItem(key);
  return true;
}
const readOutbox = (envId) => readList(outboxKey(envId));
const readFailed = (envId) => readList(failedKey(envId)); // changes the server refused, with the reason
const opId = (op) => (op.action === 'delete' ? op.id : op.item.id);

function queueOp(envId, op) {
  writeList(outboxKey(envId), [...readOutbox(envId).filter((o) => opId(o) !== opId(op)), op]);
  // BL-047: a newer change replaces an older one of the same activity that was refused
  writeList(failedKey(envId), readFailed(envId).filter((f) => opId(f.op) !== opId(op)));
}

function queueEnv(env) {
  writeList(ENV_OUTBOX_KEY, [...readList(ENV_OUTBOX_KEY).filter((e) => e.id !== env.id), env]);
}

function queueMeeting(change) {
  writeList(MEET_OUTBOX_KEY, [...readList(MEET_OUTBOX_KEY).filter((m) => m.env !== change.env || m.id !== change.id), change]);
}
// Every 1-1 date of an environment that has no change waiting already
function queueMeetings(envId) {
  const waiting = new Set(readList(MEET_OUTBOX_KEY).filter((m) => m.env === envId).map((m) => m.id));
  loadMeetings(envId).filter((m) => !waiting.has(m.id)).forEach((m) => queueMeeting({ env: envId, id: m.id, date: m.date, updatedAt: m.updatedAt || new Date().toISOString() }));
}

const pendingCount = (envId) => readOutbox(envId).length;
const failedCount = (envId) => readFailed(envId).length;
const allPending = () => readList(ENV_OUTBOX_KEY).length + envState.list.reduce((n, e) => n + pendingCount(e.id) + failedCount(e.id), 0);

// Called by app.js after every change of activities in the active environment
function pushChanges(ops) {
  if (!account || !ops.length) return Promise.resolve();
  ops.forEach((op) => queueOp(envState.active, op));
  updateSyncLabel();
  return syncNow();
}

// Called by app.js after a 1-1 date was added, changed or deleted (BL-017)
function pushMeetings(changes) {
  if (!account || !changes.length) return;
  changes.forEach(queueMeeting);
  syncNow();
}

// Called by app.js when environments were added, renamed ({ id, name }) or removed ({ id, removed: true })
function pushEnvironments(changes) {
  if (!account || !changes.length) return;
  const now = new Date().toISOString();
  changes.forEach((c) => queueEnv(c.removed ? { id: c.id, deletedAt: now } : { id: c.id, name: c.name, updatedAt: now }));
  syncNow();
}

// Tapping Sync tries refused changes again: what the activity is now, never what it was (BL-047)
function retryFailed() {
  envState.list.forEach((env) => {
    const parked = readFailed(env.id);
    if (!parked.length) return;
    localStorage.removeItem(failedKey(env.id));
    const local = itemsOf(env.id);
    parked.forEach(({ op }) => {
      if (readOutbox(env.id).some((o) => opId(o) === opId(op))) return;
      if (op.action === 'delete') { queueOp(env.id, op); return; }
      const now = local.find((i) => i.id === op.item.id);
      if (now) queueOp(env.id, { action: 'upsert', item: now });
    });
    if (parked.some((f) => f.error === 'unknown environment')) queueEnv({ id: env.id, name: env.name, updatedAt: new Date().toISOString() });
  });
}

// ---- The status line and the environment menu
function updateSyncLabel(customText) {
  window.dispatchEvent(new CustomEvent('idp:sync', { detail: { syncing: customText === 'Syncing...' } }));
  const waiting = pendingCount(envState.active);
  const failed = readFailed(envState.active);
  if (customText) syncStatusEl.textContent = customText;
  else if (!account) syncStatusEl.textContent = 'On this device only';
  else if (!account.token) syncStatusEl.textContent = 'Signed out. Open Settings to sign in again';
  else if (failed.length) syncStatusEl.textContent = `${failed.length} change(s) not uploaded: ${failed[0].error}. Tap sync to retry`;
  else if (waiting) syncStatusEl.textContent = `${waiting} change(s) waiting to upload`;
  else syncStatusEl.textContent = 'Synced';
  renderEnvSwitcher();
}

// ---- Syncing
let running = null;
let again = false;
let retryTimer = 0;
let retryRound = 0;

function scheduleRetry() {
  if (retryTimer) return;
  retryTimer = setTimeout(() => {
    retryTimer = 0;
    retryRound += 1;
    syncNow();
  }, Math.min(300000, 15000 * 2 ** retryRound));
}

// One sync at a time, over all tabs. A change made meanwhile starts another one afterwards.
// `show`: say "Syncing..." (with the placeholder cards of fx.js); a change made here is sent quietly.
function syncNow(show = false) {
  if (!account || !account.token || !IDP_CONFIG.api) return Promise.resolve();
  if (running) { again = true; return running; }
  const work = () => (navigator.locks ? navigator.locks.request('idp-sync', () => runSync(show)) : runSync(show));
  running = work().catch(() => {}).then(() => {
    running = null;
    if (again) { again = false; return syncNow(); }
    return undefined;
  });
  return running;
}

async function runSync(show) {
  account = readAccount(); // another tab may have synced or signed out
  if (!account || !account.token) { updateSyncLabel(); return; }
  const { token } = account;
  const post = async (body) => {
    const data = await requestJson('/api/sync', { body, token });
    const now = readAccount();
    if (!now || now.token !== token) throw new ServerError('signed_out_meanwhile'); // the answer is for somebody who left
    return data;
  };
  if (show) updateSyncLabel('Syncing...');
  try {
    if (account.joining) await joinServer(post);
    let resynced = false;
    for (;;) {
      const sent = nextBatch();
      const meetings = readList(MEET_OUTBOX_KEY).slice(0, Math.max(0, BATCH - sent.envs.length - sent.ops.length));
      const data = await post({ since: account.since, environments: sent.envs, items: sent.ops.map(({ envId, op }) => toServer(envId, op)), meetings });
      if (data.resync) { // the server was restored from a copy and knows less than this device
        if (resynced) throw new ServerError('unexpected_reply');
        resynced = true;
        queueEverything();
        account.since = 0;
        saveAccount();
        continue;
      }
      if (!Array.isArray(data.items) || !Array.isArray(data.environments) || !Number.isSafeInteger(data.rev)) throw new ServerError('unexpected_reply');
      settle(sent, (data.rejected || []).filter((r) => !r.kind));
      applyEnvironments(data.environments);
      applyItems(data.items);
      // A server older than BL-017 answers without 1-1 dates: they wait on the device until it knows them
      const knowsMeetings = Array.isArray(data.meetings);
      if (knowsMeetings) { settleMeetings(meetings); applyMeetings(data.meetings); }
      account.since = data.rev;
      saveAccount();
      if (!data.more && !hasQueued() && !(knowsMeetings && readList(MEET_OUTBOX_KEY).length)) break;
    }
    await sendFeedbackQueue(token);
    retryRound = 0;
    updateSyncLabel();
  } catch (err) {
    if (err.message === 'signed_out_meanwhile') { updateSyncLabel(); return; }
    if (err instanceof StorageError) { updateSyncLabel('Storage full or blocked: export a backup'); return; }
    if (err instanceof ServerError && err.status === 401) {
      account.token = '';
      saveAccount();
      updateSyncLabel();
      return;
    }
    const waiting = allPending();
    const why = err instanceof ServerError ? 'Server problem' : 'Offline';
    updateSyncLabel(waiting ? `${why}: ${waiting} change(s) waiting` : `${why}: showing saved activities`);
    scheduleRetry();
  }
}

const hasQueued = () => readList(ENV_OUTBOX_KEY).length > 0 || envState.list.some((e) => pendingCount(e.id));
const toServer = (envId, op) => (op.action === 'delete' ? { env: envId, id: op.id, deletedAt: op.deletedAt } : { ...op.item, env: envId });

// Environments always go first, so an activity never arrives before its environment
function nextBatch() {
  const envs = readList(ENV_OUTBOX_KEY).slice(0, BATCH);
  const ops = [];
  let room = BATCH_CHARS;
  for (const env of envState.list) {
    for (const op of readOutbox(env.id)) {
      const size = JSON.stringify(op).length;
      if (envs.length + ops.length >= BATCH || (ops.length && size > room)) return { envs, ops };
      ops.push({ envId: env.id, op });
      room -= size;
    }
  }
  return { envs, ops };
}

// Takes what was sent out of the queues, unless it changed again meanwhile; keeps what the server refused, with its reason
function settle({ envs, ops }, rejected) {
  const same = (a) => (b) => JSON.stringify(a) === JSON.stringify(b);
  writeList(ENV_OUTBOX_KEY, readList(ENV_OUTBOX_KEY).filter((e) => !envs.some(same(e))));
  new Set(ops.map((o) => o.envId)).forEach((envId) => {
    const sent = new Map(ops.filter((o) => o.envId === envId).map((o) => [opId(o.op), o.op]));
    const left = readOutbox(envId).filter((o) => !sent.has(opId(o)) || !same(o)(sent.get(opId(o))));
    const refused = rejected.filter((r) => r.env === envId && sent.has(r.id) && !left.some((o) => opId(o) === r.id))
      .map((r) => ({ op: sent.get(r.id), error: r.error }));
    writeList(outboxKey(envId), left);
    if (refused.length) writeList(failedKey(envId), [...readFailed(envId).filter((f) => !refused.some((r) => opId(r.op) === opId(f.op))), ...refused]);
  });
}

function dropLocalEnv(envId) {
  [itemsKey, outboxKey, failedKey, meetingsKey].forEach((key) => localStorage.removeItem(key(envId)));
  writeList(MEET_OUTBOX_KEY, readList(MEET_OUTBOX_KEY).filter((m) => m.env !== envId));
}

function applyEnvironments(rows) {
  if (!rows.length) return;
  const waiting = new Set(readList(ENV_OUTBOX_KEY).map((e) => e.id));
  const list = envState.list.map((e) => ({ ...e }));
  rows.forEach((row) => {
    if (waiting.has(row.id)) return; // changed here again: the next round decides
    const at = list.findIndex((e) => e.id === row.id);
    if (row.deletedAt) {
      if (at >= 0) list.splice(at, 1);
      dropLocalEnv(row.id);
    } else if (at >= 0) list[at].name = row.name; // the colour stays (BL-002)
    else list.push({ id: row.id, name: row.name });
  });
  if (!setEnvironments(list)) throw new StorageError();
}

// Replaces the list of environments. There is always at least one. False: the storage is full.
function setEnvironments(list) {
  const active = envState.active;
  list = withColors(list); // one that came from another device gets a colour here (BL-002)
  if (JSON.stringify(list) === JSON.stringify(envState.list) && list.some((e) => e.id === active)) return true;
  envState.list = list;
  if (!list.length) {
    const main = { id: newEnvId(), name: 'Main', color: 0 };
    list.push(main);
    queueEnv({ id: main.id, name: main.name, updatedAt: new Date().toISOString() });
  }
  if (!list.some((e) => e.id === active)) envState.active = list[0].id;
  const stored = store(ENVS_KEY, JSON.stringify(envState));
  if (envState.active !== active) {
    items = loadLocalItems();
    renderAll();
  }
  renderEnvSwitcher();
  return stored;
}

// What was sent leaves the queue unless it changed again meanwhile. A refused 1-1 date stays on the device only (BL-017).
function settleMeetings(sent) {
  const same = (a) => (b) => JSON.stringify(a) === JSON.stringify(b);
  writeList(MEET_OUTBOX_KEY, readList(MEET_OUTBOX_KEY).filter((m) => !sent.some(same(m))));
}

function applyMeetings(rows) {
  const waiting = new Set(readList(MEET_OUTBOX_KEY).map((m) => `${m.env}/${m.id}`));
  const byEnv = new Map();
  rows.forEach((row) => byEnv.set(row.env, [...(byEnv.get(row.env) || []), row]));
  byEnv.forEach((changes, envId) => {
    if (!envState.list.some((e) => e.id === envId)) return;
    const list = new Map(loadMeetings(envId).map((m) => [m.id, m]));
    const before = JSON.stringify([...list.values()]);
    changes.forEach((row) => {
      if (waiting.has(`${envId}/${row.id}`)) return; // changed here again: the next round decides
      if (row.deletedAt) list.delete(row.id);
      else if (isDay(row.date)) list.set(row.id, { id: row.id, date: row.date, updatedAt: row.updatedAt });
    });
    const after = [...list.values()].sort((a, b) => b.date.localeCompare(a.date));
    if (JSON.stringify(after) === before) return;
    if (!saveMeetings(after, envId)) throw new StorageError();
    if (envId === envState.active) renderReport();
  });
}

const itemsOf = (envId) => (envId === envState.active ? items : readList(itemsKey(envId)));

function applyItems(rows) {
  const byEnv = new Map();
  rows.forEach((row) => byEnv.set(row.env, [...(byEnv.get(row.env) || []), row]));
  byEnv.forEach((changes, envId) => {
    if (!envState.list.some((e) => e.id === envId)) return;
    const waiting = new Set(readOutbox(envId).map(opId));
    const before = itemsOf(envId);
    const known = new Map(before.map((i) => [i.id, i]));
    const fresh = [];
    let changed = false;
    changes.forEach((row) => {
      if (waiting.has(row.id)) return; // changed here again: the next round decides
      const mine = known.get(row.id);
      const item = row.deletedAt ? null : normalizeItem(row);
      if (!item && !mine) return;
      if (mine && item && JSON.stringify(mine) === JSON.stringify(item)) return;
      changed = true;
      if (!item) known.delete(row.id);
      else if (mine) known.set(row.id, item);
      else fresh.unshift(item);
    });
    if (!changed) return;
    const list = [...fresh, ...before.filter((i) => known.has(i.id)).map((i) => known.get(i.id))];
    mustStore(itemsKey(envId), list);
    if (envId === envState.active) { items = list; renderAll(); }
  });
}

function queueEverything() {
  const now = new Date().toISOString();
  envState.list.forEach((env) => {
    if (!readList(ENV_OUTBOX_KEY).some((e) => e.id === env.id)) queueEnv({ id: env.id, name: env.name, updatedAt: now });
    queueItems(env.id);
    queueMeetings(env.id);
  });
}

// Every activity of an environment that has no change waiting already. Written once: an environment can hold thousands.
function queueItems(envId) {
  const queued = readOutbox(envId);
  const have = new Set(queued.map(opId));
  const all = [...queued, ...itemsOf(envId).filter((i) => !have.has(i.id)).map((item) => ({ action: 'upsert', item }))];
  if (!writeList(outboxKey(envId), all)) throw new StorageError(); // otherwise they would never be uploaded
}

// The first sync after signing in: what is on the device joins what the account already has
async function joinServer(post) {
  const theirs = new Map();
  let since = 0;
  for (;;) {
    const data = await post({ since, environments: [], items: [] });
    if (!Array.isArray(data.environments)) throw new ServerError('unexpected_reply');
    data.environments.forEach((e) => theirs.set(e.id, e));
    since = data.rev;
    if (!data.more) break;
  }
  const live = [...theirs.values()].filter((e) => !e.deletedAt);
  const now = new Date().toISOString();
  const kept = envState.list.filter((env) => {
    if (live.some((e) => e.id === env.id)) return true;
    if (live.length && !itemsOf(env.id).length && !loadMeetings(env.id).length) { dropLocalEnv(env.id); return false; } // the empty "Main" of a new device
    queueEnv({ id: env.id, name: env.name, updatedAt: now });
    return true;
  });
  kept.forEach((env) => { queueItems(env.id); queueMeetings(env.id); });
  const here = new Map(kept.map((e) => [e.id, e]));
  live.forEach((e) => here.set(e.id, { ...(here.get(e.id) || {}), id: e.id, name: e.name })); // a known one keeps its colour (BL-002)
  if (!setEnvironments([...here.values()])) throw new StorageError();
  account.joining = false;
  account.since = 0;
  saveAccount();
}

// ---- Signing in and out
const SIGN_IN_ERRORS = {
  not_allowed: 'This Google account has no access yet. Ask the person who gave you the app.',
  sign_in_not_set_up: 'Signing in is not set up on the server yet.',
  too_many_attempts: 'Too many attempts. Try again in 10 minutes.'
};
let googleReady = null;

function loadGoogle() {
  if (!googleReady) {
    googleReady = (async () => {
      const { googleClientId } = await requestJson('/api/config');
      if (!googleClientId) throw new ServerError('sign_in_not_set_up');
      await new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = 'https://accounts.google.com/gsi/client';
        script.onload = resolve;
        script.onerror = () => { script.remove(); reject(new Error('offline')); };
        document.head.append(script);
      });
      google.accounts.id.initialize({ client_id: googleClientId, callback: (answer) => signIn(answer.credential) });
    })();
    googleReady.catch(() => { googleReady = null; }); // the next time Settings open it tries again
  }
  return googleReady;
}

function showSignInError(err) {
  accountInfo.textContent = err instanceof ServerError
    ? SIGN_IN_ERRORS[err.message] || 'Signing in did not work. Try again.'
    : 'Signing in needs a connection to the server.';
}

function renderAccountValue() {
  document.getElementById('value-account').textContent = !account ? 'Not signed in' : account.token ? account.email : 'Sign in again';
}

// Settings call this when they open
async function renderAccount() {
  document.getElementById('row-account').hidden = !IDP_CONFIG.api; // BL-069: a section of Settings
  renderAccountValue();
  if (!IDP_CONFIG.api) return;
  signOutBtn.hidden = !account;
  googleButton.replaceChildren();
  if (account && account.token) {
    accountInfo.textContent = `Signed in as ${account.email}. Your activities are synced between your devices.`;
    return;
  }
  accountInfo.textContent = account
    ? `Sign in again as ${account.email} to go on syncing. Your activities are still on this device.`
    : 'Sign in to keep your activities on the server and see them on all your devices. Without it they stay on this device only.';
  try {
    await loadGoogle();
    if (account && account.token) return;
    google.accounts.id.renderButton(googleButton, { theme: document.documentElement.dataset.theme === 'light' ? 'outline' : 'filled_black', size: 'large', text: 'signin_with' });
  } catch (err) {
    showSignInError(err);
  }
}

async function signIn(credential) {
  try {
    const { token, user } = await requestJson('/api/session', { body: { credential } });
    if (account && account.id !== user.id) {
      requestJson('/api/session', { method: 'DELETE', token }).catch(() => {});
      accountInfo.textContent = `This device holds the activities of ${account.email}. Sign in with that account, or sign out first.`;
      return;
    }
    const known = account;
    account = { token, id: user.id, email: user.email, name: user.name, since: known ? known.since : 0, joining: known ? Boolean(known.joining) : true };
    saveAccount();
    renderAccount();
    await syncNow(true);
  } catch (err) {
    showSignInError(err);
  }
}

signOutBtn.addEventListener('click', () => {
  const waiting = allPending();
  const lost = waiting ? ` ${waiting} change(s) not yet uploaded will be lost.` : '';
  if (!window.confirm(`Sign out? Your activities stay on the server and are removed from this device.${lost}`)) return;
  const { token } = account;
  account = null;
  localStorage.removeItem(ACCOUNT_KEY); // first, so a sync in progress stores nothing more
  localStorage.removeItem(ENV_OUTBOX_KEY);
  localStorage.removeItem(MEET_OUTBOX_KEY);
  localStorage.removeItem(FEEDBACK_OUTBOX_KEY);
  envState.list.forEach((env) => dropLocalEnv(env.id));
  if (token) requestJson('/api/session', { method: 'DELETE', token }).catch(() => {});
  if (window.google) google.accounts.id.disableAutoSelect();
  envState = { active: 'main', list: [{ id: 'main', name: 'Main' }] };
  saveEnvState();
  items = [];
  settingsDialog.close();
  renderAll();
  updateSyncLabel();
});

syncBtn.addEventListener('click', () => {
  if (!account || !account.token) { settingsBtn.click(); return; }
  retryFailed();
  syncNow(true);
});

window.addEventListener('online', () => syncNow());
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncNow(); });
window.addEventListener('storage', (e) => {
  if (e.key === ACCOUNT_KEY) { account = readAccount(); updateSyncLabel(); }
});

syncBtn.hidden = !IDP_CONFIG.api;

// ---- BL-008: feedback. Waits on the device like a change, and is sent once with the next sync.
// The server stores it once per id, so a send whose answer was lost does no harm.
async function sendFeedbackQueue(token) {
  for (const fb of readList(FEEDBACK_OUTBOX_KEY)) {
    try {
      await requestJson('/api/feedback', { body: fb, token });
    } catch (err) {
      if (!(err instanceof ServerError) || !err.status || err.status === 401 || err.status >= 500 || err.status === 429) throw err;
      // the server refused it as it is (it will never take it): not kept forever
    }
    writeList(FEEDBACK_OUTBOX_KEY, readList(FEEDBACK_OUTBOX_KEY).filter((x) => x.id !== fb.id));
  }
}
const feedbackWaiting = () => readList(FEEDBACK_OUTBOX_KEY).length;
function appVersion() {
  const tag = document.querySelector('script[src*="sync.js?v="]');
  return tag ? new URL(tag.src, location.href).searchParams.get('v') : 'unknown';
}
function deviceName() {
  const ua = navigator.userAgent;
  const os = [['Android', /Android/], ['iPhone', /iPhone/], ['iPad', /iPad/], ['Windows', /Windows/], ['Mac', /Macintosh/], ['Linux', /Linux/]].find(([, re]) => re.test(ua));
  const browser = [['Edge', /Edg\//], ['Samsung Internet', /SamsungBrowser/], ['Firefox', /Firefox|FxiOS/], ['Chrome', /Chrome|CriOS/], ['Safari', /Safari/]].find(([, re]) => re.test(ua));
  const installed = window.matchMedia && window.matchMedia('(display-mode: standalone)').matches ? ', installed' : '';
  return `${os ? os[0] : 'other system'}, ${browser ? browser[0] : 'other browser'}${installed}`;
}
const feedbackDetails = () => ({ version: appVersion(), environment: activeEnv().name, device: deviceName() });
// Stores it on the device (throws when storage is full), then deliverFeedback tries to send it at once
function queueFeedback({ type, title, description }) {
  const id = (crypto.randomUUID && crypto.randomUUID()) || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  mustStore(FEEDBACK_OUTBOX_KEY, [...readList(FEEDBACK_OUTBOX_KEY), { id, type, title, description, ...feedbackDetails() }]);
  return id;
}
// 'sent', 'offline' (waits for the connection) or 'signin' (waits for a sign-in)
async function deliverFeedback(id) {
  account = readAccount();
  if (!account || !account.token) return 'signin';
  await syncNow();
  return readList(FEEDBACK_OUTBOX_KEY).some((x) => x.id === id) ? 'offline' : 'sent';
}
updateSyncLabel();
syncNow(true);
