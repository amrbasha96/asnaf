const CACHE='asnaf-v12';
const SHELL=['./','./index.html','./manifest.webmanifest','./4-icon-32.png','./5-icon-180.png','./6-icon-192.png','./7-icon-512.png','./8-icon-maskable-512.png'];
self.addEventListener('install',e=>{e.waitUntil(caches.open(CACHE).then(c=>c.addAll(SHELL)).then(()=>self.skipWaiting()).catch(()=>self.skipWaiting()))});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==CACHE).map(x=>caches.delete(x)))).then(()=>self.clients.claim()))});
self.addEventListener('fetch',e=>{const r=e.request;if(r.method!=='GET')return;e.respondWith(caches.match(r).then(h=>h||fetch(r).then(res=>{if(res&&res.ok&&new URL(r.url).origin===self.location.origin){const c=res.clone();caches.open(CACHE).then(x=>x.put(r,c)).catch(()=>{})}return res}).catch(()=>caches.match('./index.html'))))});
