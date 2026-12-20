/* idp-tracker-v1.7.0 */
// BL-009: full-screen invitation to install the app, shown only in a browser tab. Loaded after fx.js.
// The script in the head of index.html decides whether it is needed (data-install) and keeps the app
// hidden until this file has run, so the app does not flash before the screen.
(() => {
  const root = document.documentElement;
  const mark = root.dataset.install; // '' = wanted, 'late' = the app is already visible (this file took over 3 s)
  const dialog = document.getElementById('install-dialog');
  try {
    if (mark === undefined) return;
    // Do not interrupt somebody who has started to use the app, or may have (older browsers cannot tell)
    if (mark === 'late' && (navigator.userActivation?.hasBeenActive ?? true)) return;
    dialog.showModal();
    document.getElementById('install-title').focus(); // browsers differ in what they focus by themselves
  } catch (_) {
    return; // an old browser without dialogs: just the app
  } finally {
    delete root.dataset.install;
  }

  const get = (name) => document.getElementById(`install-${name}`);
  const button = get('btn');
  const title = get('title');
  // iPadOS introduces itself as a Mac, but no Mac has a touch screen
  const isApple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  let offer = null; // the browser's install event; it can be used only once

  // state: 'steps', 'button', 'installing' or 'installed'
  function show(state) {
    const hadFocus = document.activeElement === button;
    button.hidden = state !== 'button';
    get('ios').hidden = state !== 'steps' || !isApple;
    get('menu').hidden = state !== 'steps' || isApple;
    get('status').textContent = { installing: 'Installing…', installed: 'Installed. Open it from your home screen or apps.' }[state] || '';
    title.textContent = state === 'installed' ? 'IDP Tracker' : 'Install IDP Tracker';
    get('about').hidden = state === 'installed';
    // A hidden button loses the focus: keep it inside the screen
    if (hadFocus && button.hidden) title.focus();
  }

  // The installed app on iPhone and iPad starts with its own empty storage
  function showMoveHint() {
    const filled = envState.list.filter((env) => {
      try { return JSON.parse(localStorage.getItem(itemsKey(env.id))).length > 0; } catch (_) { return false; }
    });
    get('move').hidden = !isApple || !filled.length;
    get('move-envs').hidden = filled.length < 2;
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    if (!dialog.open) return;
    e.preventDefault(); // our button replaces the browser's own banner
    offer = e;
    show('button');
  });

  button.addEventListener('click', async () => {
    const event = offer;
    if (!event) return;
    offer = null;
    let accepted = false;
    try {
      await event.prompt();
      accepted = (await event.userChoice).outcome === 'accepted';
    } catch (_) {}
    // The browser may already have reported the installation, or made a new offer
    if (!get('status').textContent && !offer) show(accepted ? 'installing' : 'steps');
  });

  window.addEventListener('appinstalled', () => { offer = null; show('installed'); });

  // Desktop browsers move this very page into the app window after installing
  ['standalone', 'minimal-ui'].forEach((mode) => {
    window.matchMedia(`(display-mode: ${mode})`).addEventListener('change', (e) => { if (e.matches) dialog.close(); });
  });

  // "Continue in browser" and Escape: hidden until the next visit
  get('skip').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    try { sessionStorage.setItem('idp_tracker_install_skipped_v1', '1'); } catch (_) {}
  });

  show('steps');
  showMoveHint();
})();
