const CACHE_NAME = 'classroom-toolkit-pwa-v131';
const APP_FILES = [
    './index_20261126.html',
    './manifest.webmanifest',
    './icons/icon.svg',
    './icons/icon-180.png',
    './icons/icon-192.png',
    './icons/icon-512.png',
    './wheel.html',
    './seating.html',
    './behavior.html',
    './homework.html',
    './academic-medals.html',
    '../app.css',
    '../js/students.js',
    '../js/student-display.js',
    '../js/supabase-config.js',
    '../js/supabase-cloud.js',
    '../js/app-core.js',
    '../js/cloud-sync.js',
    '../js/homework.js',
    '../js/academic-medals.js'
];

const REMOTE_ASSETS = [
    'https://cdn.tailwindcss.com',
    'https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.0/css/all.min.css',
    'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2',
    'https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700;900&family=Noto+Sans+TC:wght@400;500;700;900&display=swap'
];

self.addEventListener('install', event => {
    event.waitUntil((async () => {
        const cache = await caches.open(CACHE_NAME);
        await cache.addAll(APP_FILES.map(path => new Request(new URL(path, self.registration.scope))));
        await Promise.all(REMOTE_ASSETS.map(async asset => {
            try {
                const request = new Request(asset, { mode: 'no-cors' });
                const response = await fetch(request);
                await cache.put(request, response);
            } catch (error) {
                // The app itself remains installable even if a CDN is temporarily unavailable.
            }
        }));
        await self.skipWaiting();
    })());
});

self.addEventListener('activate', event => {
    event.waitUntil((async () => {
        const names = await caches.keys();
        await Promise.all(names.filter(name => name.startsWith('classroom-toolkit-pwa-') && name !== CACHE_NAME)
            .map(name => caches.delete(name)));
        await self.clients.claim();
    })());
});

self.addEventListener('fetch', event => {
    const request = event.request;
    if (request.method !== 'GET') return;
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) return;

    event.respondWith((async () => {
        const cache = await caches.open(CACHE_NAME);
        const sameOrigin = url.origin === self.location.origin;
        const cached = await cache.match(request, { ignoreSearch: sameOrigin });
        if (cached) return cached;

        try {
            const response = await fetch(request);
            const knownCDN = ['cdn.tailwindcss.com', 'cdnjs.cloudflare.com', 'fonts.googleapis.com', 'fonts.gstatic.com'].includes(url.hostname);
            if (response && (response.ok || response.type === 'opaque') && (sameOrigin || knownCDN)) {
                await cache.put(request, response.clone());
            }
            return response;
        } catch (error) {
            if (request.mode === 'navigate') {
                return (await cache.match('./index_20261126.html')) || Response.error();
            }
            return Response.error();
        }
    })());
});
