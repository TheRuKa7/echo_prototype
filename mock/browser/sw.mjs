// Demo service worker: answers the app's API calls with the local mock, in the browser.
// Data lives in memory, so it resets when the browser stops the worker or the page is reloaded after a while.
import { Buffer } from 'buffer';
import { handler } from '../server.mjs';

const scope = new URL(self.registration.scope).pathname;
const BASES = [
  { prefix: `${scope}__mock/api`, serve: handler(8090) },
  { prefix: `${scope}__mock/rtc`, serve: handler(8080) },
];

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return;
  const base = BASES.find((b) => url.pathname.startsWith(b.prefix));
  if (base) return e.respondWith(answer(e.request, url, base));
  // App routes load the app shell, so deep links and reloads answer 200 instead of the 404 page.
  // Old links to the next/ folder: the prototype now lives at the root.
  if (e.request.mode === 'navigate' && url.pathname.startsWith(`${scope}next/`)) return e.respondWith(Response.redirect(scope + url.pathname.slice(scope.length + 5) + url.search, 301));
  if (e.request.mode === 'navigate' && url.pathname.startsWith(scope) && !/\.[a-z0-9]+$/i.test(url.pathname)) e.respondWith(fetch(`${scope}index.html`));
});

async function answer(request, url, base) {
  const body = Buffer.from(await request.arrayBuffer());
  const headers = Object.fromEntries(request.headers.entries());
  return new Promise((resolve) => {
    let settled = false;
    const finish = (response) => {
      if (settled) return;
      settled = true;
      resolve(response);
    };
    const listeners = {};
    const req = { method: request.method, url: url.pathname.slice(base.prefix.length) + url.search, headers, on: (ev, fn) => { listeners[ev] = fn; } };
    let status = 200, head = {};
    const res = {
      writeHead: (s, h = {}) => { status = s; head = h; },
      setHeader: (k, v) => { head[k] = v; },
      end: (b) => finish(new Response(status === 204 || b === undefined ? null : b, { status, headers: head })),
    };
    try {
      Promise.resolve(base.serve(req, res)).catch((err) => {
        finish(new Response(JSON.stringify({ error: err?.message || 'Mock worker error' }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        }));
      });
      if (body.length) listeners.data?.(body);
      listeners.end?.();
    } catch (err) {
      finish(new Response(JSON.stringify({ error: err?.message || 'Mock worker error' }), {
        status: 500,
        headers: { 'content-type': 'application/json' },
      }));
    }
  });
}
