/* idp-tracker-v1.4.0 */
// BL-010: version, change log and updates. Loaded last; app.js does not know about it.
(() => {
  // The running version is the ?v= of this very file. scripts/bump-version.sh sets it.
  const running = new URL(document.currentScript.src).searchParams.get('v');
  const CHECK_EVERY = 30 * 60 * 1000;
  const FOCUS_PAUSE = 5 * 60 * 1000;
  const CHECK_LIMIT = 8000;
  const INSTALL_LIMIT = 10000;
  const CHANGELOG_VERSIONS = 3;
  const NO_CONNECTION = 'No connection. Try again later.';
  const NO_ANSWER = 'Could not check. Try again later.';
  const el = (id) => document.getElementById(id);

  // Versions are x.y.z. Only a higher one is an update: a lower one is a stale copy somewhere on the way.
  const isNewer = (version) => {
    const [a, b] = [version, running].map((v) => v.split('.').map(Number));
    const i = a.findIndex((n, k) => n !== b[k]);
    return i >= 0 && a[i] > b[i];
  };

  // Asks the server: { version } or { problem }, a text for the user. Never a copy stored
  // in the browser (GitHub's CDN itself can be up to 10 minutes behind):
  // no-store skips the HTTP cache, sw.js leaves no-store requests alone, and the unique address
  // misses the cache of an older sw.js that may still be in charge.
  async function deployedVersion() {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), CHECK_LIMIT);
    try {
      const res = await fetch(`index.html?check=${Date.now()}`, { cache: 'no-store', signal: abort.signal });
      const found = (await res.text()).match(/updates\.js\?v=(\d+\.\d+\.\d+)"/);
      return res.ok && found ? { version: found[1] } : { problem: NO_ANSWER };
    } catch (_) {
      return { problem: NO_CONNECTION };
    } finally {
      clearTimeout(timer);
    }
  }

  // Resolves when the new service worker has stored its files and taken over. Without it the reload
  // still gets the new version from the network, so every failure here simply moves on.
  async function newWorkerReady() {
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      await reg.update();
      const worker = reg.installing || reg.waiting;
      if (!worker) return;
      await new Promise((resolve) => {
        const done = () => { if (['activated', 'redundant'].includes(worker.state)) resolve(); };
        worker.addEventListener('statechange', done);
        done();
      });
    } catch (_) { /* no service worker here */ }
  }

  // Only ever called from a press on Update. Without a newer version within reach it stays on the page, so nothing typed is lost for nothing.
  async function update(btn, messageEl) {
    btn.disabled = true;
    messageEl.textContent = 'Updating…';
    const { version, problem } = await deployedVersion();
    if (version && isNewer(version)) {
      await Promise.race([newWorkerReady(), new Promise((resolve) => setTimeout(resolve, INSTALL_LIMIT))]);
      location.reload();
      return;
    }
    messageEl.textContent = problem || NO_ANSWER;
    btn.disabled = false;
  }

  // The bar: only for a version that came out while the app is open
  const bar = el('update-bar');
  const barText = el('update-bar-text');
  let dismissed = '';
  const showBar = (on) => {
    bar.classList.toggle('show', on);
    document.body.classList.toggle('has-update-bar', on);
    barText.textContent = on ? 'New version available' : '';
  };
  let lastCheck = navigator.onLine ? Date.now() : 0; // a start online has just loaded the newest files
  let checking = false;
  async function backgroundCheck(pause) {
    if (checking || document.hidden || bar.classList.contains('show') || Date.now() - lastCheck < pause) return;
    checking = true;
    const { version, problem } = await deployedVersion();
    checking = false;
    if (problem === NO_CONNECTION) return; // not counted: the network is often not ready yet right after waking up
    lastCheck = Date.now();
    if (version && isNewer(version) && version !== dismissed) {
      bar.dataset.version = version;
      showBar(true);
    }
  }
  const onReturn = () => backgroundCheck(FOCUS_PAUSE);
  document.addEventListener('visibilitychange', onReturn);
  window.addEventListener('focus', onReturn);
  window.addEventListener('online', onReturn);
  setInterval(() => backgroundCheck(0), CHECK_EVERY);
  el('update-bar-btn').addEventListener('click', (e) => update(e.currentTarget, barText));
  el('update-bar-dismiss').addEventListener('click', () => {
    dismissed = bar.dataset.version;
    showBar(false);
  });

  // Settings → About
  const result = el('update-result');
  const checkBtn = el('update-check-btn');
  const installBtn = el('update-install-btn');
  el('about-version').textContent = `Version ${running}`;
  checkBtn.addEventListener('click', async () => {
    checkBtn.disabled = true;
    result.textContent = 'Checking…';
    const { version, problem } = await deployedVersion();
    checkBtn.disabled = false;
    const offer = Boolean(version) && isNewer(version);
    checkBtn.hidden = offer;
    installBtn.hidden = !offer;
    if (offer) result.textContent = `Version ${version} is available.`;
    else result.textContent = problem || 'You have the latest version.';
    // The pressed button was disabled or is gone now: keep the keyboard in place
    if ([document.body, settingsDialog, checkBtn].includes(document.activeElement)) (offer ? installBtn : checkBtn).focus();
  });
  installBtn.addEventListener('click', () => update(installBtn, result));

  // Reads only what CHANGELOG.md uses: "## [1.4.0] - 2026-12-19" and "- one line"
  function parseChangelog(text) {
    const versions = [];
    let current = null;
    for (const line of text.split(/\r?\n/)) {
      const heading = line.match(/^## \[?(\d+\.\d+\.\d+)\]?(?: - (\S+))?/);
      if (heading) versions.push(current = { version: heading[1], date: heading[2] || '', changes: [] });
      else if (line.startsWith('## ')) current = null;
      else if (current && line.startsWith('- ')) current.changes.push(line.slice(2).trim());
    }
    // The server may already have notes of a version this page does not run yet
    const from = versions.findIndex((v) => v.version === running);
    return versions.slice(Math.max(0, from)).slice(0, CHANGELOG_VERSIONS);
  }

  const log = el('changelog');
  async function loadChangelog() {
    if (log.childElementCount) return;
    try {
      const res = await fetch('CHANGELOG.md');
      if (!res.ok) throw new Error('No change log');
      const versions = parseChangelog(await res.text()).filter((v) => v.changes.length);
      if (!versions.length) throw new Error('No readable entries');
      log.replaceChildren(...versions.flatMap(({ version, date, changes }) => {
        const title = document.createElement('h4');
        title.textContent = date ? `${version} (${date})` : version;
        const list = document.createElement('ul');
        list.append(...changes.map((change) => {
          const li = document.createElement('li');
          li.textContent = change;
          return li;
        }));
        return [title, list];
      }));
    } catch (_) {
      log.textContent = 'The change log is not available.';
    }
  }

  el('settings-btn').addEventListener('click', () => {
    if (!installBtn.disabled) {
      result.textContent = '';
      checkBtn.hidden = false;
      installBtn.hidden = true;
    }
    el('whats-new').open = false;
    loadChangelog();
  });
})();
