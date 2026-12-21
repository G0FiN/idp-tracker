/* idp-tracker-v1.8.0 */
// Interaction effects. Loaded after app.js and hooks into its functions.
const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
const $ = (s) => document.querySelector(s);

// 1. Squash toggle for the theme
const toggle = $('#theme-toggle');
const syncToggle = () => toggle.setAttribute('aria-checked', String(document.documentElement.dataset.theme !== 'light'));
toggle.addEventListener('click', () => {
  const theme = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  localStorage.setItem('idp_tracker_theme_v1', theme);
  applyTheme(theme);
  toggle.classList.add('moved');
  syncToggle();
  renderSettingsValues(); // BL-069
});
syncToggle();

// 2. Hold to confirm delete: the card itself fills red, then slides away
window.holdToConfirm = (btn, action) => {
  let card;
  const ready = () => {
    if (card) return;
    card = btn.closest('.card');
    const hint = document.createElement('span');
    hint.className = 'hold-hint';
    hint.textContent = 'Hold to delete';
    card.querySelector('.status-row').append(hint);
  };
  let timer = 0;
  const start = () => {
    if (timer) return;
    ready();
    card.classList.add('holding');
    timer = setTimeout(() => {
      timer = 0;
      navigator.vibrate?.(30);
      card.classList.add('removing');
      setTimeout(action, reduced.matches ? 0 : 380);
    }, 900);
  };
  const stop = () => { clearTimeout(timer); timer = 0; if (card && !card.classList.contains('removing')) card.classList.remove('holding'); };
  // A click with no pointer press or key press just before it comes from assistive technology: ask instead
  let lastInput = -Infinity;
  btn.addEventListener('click', () => {
    if (performance.now() - lastInput < 1500) return;
    const name = (btn.getAttribute('aria-label') || '').replace('Hold to delete ', '');
    if (window.confirm(`Delete "${name}"?`)) action();
  });
  btn.addEventListener('pointerdown', (e) => { lastInput = performance.now(); if (e.button === 0) { btn.setPointerCapture?.(e.pointerId); start(); } });
  ['pointerup', 'pointercancel', 'keyup', 'blur'].forEach((n) => btn.addEventListener(n, stop));
  // The pointer is captured, so cancel by hand if the finger slides well away from the button
  btn.addEventListener('pointermove', (e) => {
    if (!timer) return;
    const r = btn.getBoundingClientRect();
    const m = 40;
    if (e.clientX < r.left - m || e.clientX > r.right + m || e.clientY < r.top - m || e.clientY > r.bottom + m) stop();
  });
  btn.addEventListener('keydown', (e) => {
    lastInput = performance.now();
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (!e.repeat) start(); }
  });
  btn.addEventListener('contextmenu', (e) => e.preventDefault());
};

// 3. Magnetic buttons: follow the cursor, or lean toward a finger press
document.querySelectorAll('.primary-btn').forEach((btn) => {
  const label = document.createElement('span');
  label.className = 'label';
  label.append(...btn.childNodes);
  btn.append(label);
  const lean = (e) => {
    if (reduced.matches) return;
    const r = btn.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width - 0.5;
    const y = (e.clientY - r.top) / r.height - 0.5;
    btn.style.translate = `${x * 8}px ${y * 6}px`;
    label.style.translate = `${x * 10}px ${y * 6}px`;
  };
  const rest = () => { btn.style.translate = label.style.translate = ''; };
  btn.addEventListener('pointermove', lean);
  btn.addEventListener('pointerdown', lean);
  ['pointerleave', 'pointerup', 'pointercancel'].forEach((n) => btn.addEventListener(n, rest));
});

// 4. Tab pill glide: the leading edge moves first
const nav = $('.bottom-nav');
const pill = document.createElement('i');
pill.className = 'tab-pill';
nav.prepend(pill);
let lastLeft = 0;
function movePill() {
  const active = $('.nav-btn.active');
  const left = active.offsetLeft;
  pill.dataset.dir = left > lastLeft ? 'right' : 'left';
  pill.style.left = `${left}px`;
  pill.style.right = `${nav.clientWidth - left - active.offsetWidth}px`;
  lastLeft = left;
}
// Follows every tab change: a tap, an address like #reports, an icon shortcut, a saved activity
window.addEventListener('idp:view', movePill);
window.addEventListener('resize', movePill);
movePill();

// 5. Skeleton while syncing, then a shimmer sweep uncovers the cards
const main = $('.main-content');
window.addEventListener('idp:sync', (e) => {
  if (e.detail.syncing) {
    main.classList.add('loading');
  } else if (main.classList.contains('loading')) {
    main.classList.replace('loading', 'reveal');
    setTimeout(() => main.classList.remove('reveal'), 900);
  }
});
// sync.js starts its first sync before this file runs
if (syncStatusEl.textContent === 'Syncing...') main.classList.add('loading');

// 6. Save PDF turns into a progress bar, prints, turns back
const pdf = $('#print-report-btn');
window.printWithProgress = () => {
  if (pdf.classList.contains('busy')) return;
  pdf.classList.add('busy');
  setTimeout(() => {
    pdf.classList.remove('busy');
    window.print();
  }, reduced.matches ? 0 : 900);
};

// 7. Settings grows out of the button that opened it
document.addEventListener('click', (e) => {
  const opener = e.target.closest('#settings-btn, #sync-btn');
  if (!opener || !settingsDialog.open) return;
  syncToggle();
  const from = opener.getBoundingClientRect();
  const to = settingsDialog.getBoundingClientRect();
  settingsDialog.style.transformOrigin = `${from.x + from.width / 2 - to.x}px ${from.y + from.height / 2 - to.y}px`;
  if (!reduced.matches) {
    settingsDialog.animate([{ scale: 0.1, opacity: 0 }, { scale: 1, opacity: 1 }], { duration: 280, easing: 'cubic-bezier(.2,.9,.3,1.1)' });
  }
});

// 8. Search icon unrolls into a field and pushes the heading aside
const search = $('.search');
const searchInput = $('#library-search');
$('#search-btn').addEventListener('click', () => {
  const open = search.classList.toggle('open');
  searchInput.tabIndex = open ? 0 : -1;
  if (open) {
    searchInput.focus();
  } else {
    searchInput.value = '';
    renderLibrary();
  }
});
searchInput.addEventListener('input', () => renderLibrary());

// 9. Drag across the month chart: the bubble swings with drag speed
const bubble = $('#chart-bubble');
let lastX = 0;
let lastT = 0;
const scrub = (e) => {
  const cols = [...reportChart.children];
  const r = reportChart.getBoundingClientRect();
  const x = Math.max(0, Math.min(r.width - 1, e.clientX - r.left));
  const i = Math.floor((x / r.width) * cols.length);
  const [count, , name] = cols[i].children;
  const speed = (e.clientX - lastX) / Math.max(16, e.timeStamp - lastT);
  lastX = e.clientX;
  lastT = e.timeStamp;
  bubble.textContent = `${name.textContent}: ${count.textContent}` + (cols[i].dataset.meetings ? ` · 1-1 on ${cols[i].dataset.meetings}` : ''); // BL-017
  bubble.style.left = `${x}px`;
  bubble.style.rotate = reduced.matches ? '0deg' : `${Math.max(-25, Math.min(25, -speed * 18))}deg`;
  bubble.classList.add('show');
  clearTimeout(bubble.settle);
  bubble.settle = setTimeout(() => { bubble.style.rotate = '0deg'; }, 90);
};
reportChart.addEventListener('pointerdown', (e) => {
  reportChart.setPointerCapture(e.pointerId);
  lastX = e.clientX;
  lastT = e.timeStamp;
  scrub(e);
});
reportChart.addEventListener('pointermove', (e) => { if (reportChart.hasPointerCapture(e.pointerId)) scrub(e); });
['pointerup', 'pointercancel'].forEach((n) => reportChart.addEventListener(n, () => bubble.classList.remove('show')));

// 10. Liquid heart: fills to the completion rate, sloshes, settles
const heart = $('.heart');
let level = -1;
function pourHeart() {
  if (!$('#view-reports').classList.contains('active')) { level = -1; return; }
  const rate = parseInt($('#kpi-rate').textContent, 10) || 0;
  if (rate === level) return;
  level = rate;
  heart.classList.remove('slosh');
  void heart.getBoundingClientRect();
  heart.style.setProperty('--level', `${22 - (rate / 100) * 20}px`);
  heart.classList.add('slosh');
}
new MutationObserver(pourHeart).observe($('#kpi-rate'), { childList: true });
window.addEventListener('idp:view', pourHeart);

// app.js drew the cards before this file loaded: redraw so delete buttons get the hold handler
renderFeed();
renderLibrary();

// BL-001: a card marked Done turns green, then folds away; the list closes the gap without a jump
window.animateDone = (id) => new Promise((resolve) => {
  const card = document.querySelector(`#feed-list .card[data-id="${CSS.escape(id)}"]`);
  if (!card || reduced.matches || !$('#view-feed').classList.contains('active')) { resolve(); return; }
  const height = card.offsetHeight;
  card.classList.add('done-out');
  setTimeout(() => {
    const fold = card.animate(
      [
        { height: `${height}px`, opacity: 1, translate: '0 0', marginBottom: '0px' },
        { height: '0px', opacity: 0, translate: '25% 0', marginBottom: '-12px', paddingTop: '0px', paddingBottom: '0px', borderTopWidth: '0px', borderBottomWidth: '0px' }
      ],
      { duration: 380, easing: 'ease-in', fill: 'forwards' }
    );
    fold.finished.then(resolve, resolve);
  }, 260);
});

// Opening on the Reports tab: fill the heart without waiting for a click
pourHeart();
