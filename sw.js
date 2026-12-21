const CACHE_NAME = 'idp-tracker-v1.8.0';
const ASSETS = [
  './',
  './index.html',
  './styles.css?v=1.8.0',
  './fx.css?v=1.8.0',
  './config.js?v=1.8.0',
  './app.js?v=1.8.0',
  './sync.js?v=1.8.0',
  './fx.js?v=1.8.0',
  './install.js?v=1.8.0',
  './updates.js?v=1.8.0',
  './manifest.webmanifest',
  './icon.svg',
  './icon-192.png',
  './icon-512.png'
];

// cache: 'reload' skips the HTTP cache, so a new version never stores stale files
const download = (url) => fetch(new Request(url, { cache: 'reload' })).then((res) => {
  if (!res.ok) throw new Error(`Cannot pre-cache ${url}`);
  return res;
});

// A file can answer 200 and still be wrong: the server is between two versions (GitHub's CDN ignores the
// version in an address), or somebody else answered (a Wi-Fi sign-in page). So every script and stylesheet
// must start with the line of this version (bump-version.sh writes it), and the page must ask for exactly them.
const isVersioned = (url) => /\.(js|css)\b/.test(url);
const VERSION_LINE = `/* ${CACHE_NAME} */`;
async function checkVersion(url, res) {
  const isPage = url === './' || url === './index.html';
  if (!isPage && !isVersioned(url)) return;
  const text = await res.clone().text();
  const ok = isPage ? ASSETS.filter(isVersioned).every((file) => text.includes(`"${file.slice(2)}"`)) : text.startsWith(VERSION_LINE);
  if (!ok) throw new Error(`${url} is of another version`);
}

// The only place that writes the cache: everything or nothing. If it fails, the old worker stays
// with its complete cache, and the browser tries again later.
// A broken cache storage of the browser (BL-059) does not stop the install: the app then simply loads from the network.
async function precache() {
  const files = await Promise.all(ASSETS.map(download));
  await Promise.all(files.map((res, i) => checkVersion(ASSETS[i], res)));
  let cache;
  try { cache = await caches.open(CACHE_NAME); } catch (_) { return; }
  await Promise.all(files.map((res, i) => cache.put(ASSETS[i], res))).catch(() => {});
}

// Nice to have offline, but it must never hold up a version: neither by an error nor by hanging
function storeChangelog() {
  const stored = download('./CHANGELOG.md').then(async (res) => (await caches.open(CACHE_NAME)).put('./CHANGELOG.md', res));
  return Promise.race([stored, new Promise((resolve) => setTimeout(resolve, 5000))]).catch(() => {});
}

self.addEventListener('install', (event) => {
  event.waitUntil(precache().then(storeChangelog));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).catch(() => {})
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  // Only the app's own files. Requests to the server and to Google always go straight to the network.
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  // The update check (updates.js) asks the server itself: an answer from the cache would be wrong
  if (event.request.cache === 'no-store') return;
  // A page opened with parameters (a shared link) is the same index.html
  const ignoreSearch = event.request.mode === 'navigate';
  // Only this version's cache: an older one may still exist for a moment
  // A broken cache storage (BL-059) counts as "not stored": the request goes to the network
  const stored = () => caches.open(CACHE_NAME).then((cache) => cache.match(event.request, { ignoreSearch })).catch(() => undefined);
  const network = () => fetch(event.request, { cache: 'no-cache' }).then(
    // A server in trouble (404, 503) is no reason to show an error instead of the app
    async (response) => (response.status >= 400 && await stored()) || response,
    async (err) => { const hit = await stored(); if (hit) return hit; throw err; }
  );
  // A versioned address always means the same content, so the checked copy comes first: a stored page never gets
  // files of another version. Everything else, above all the page, comes from the network while there is one.
  event.respondWith(!ignoreSearch && url.searchParams.has('v') ? stored().then((hit) => hit || network()) : network());
});
