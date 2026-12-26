const V="carnet-v481",SHELL=["./","index.html","manifest.webmanifest","icon-192.png","icon-512.png"];
self.addEventListener("install",e=>{e.waitUntil(caches.open(V).then(c=>c.addAll(SHELL)).then(()=>self.skipWaiting()))});
self.addEventListener("activate",e=>{e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==V).map(x=>caches.delete(x)))).then(()=>self.clients.claim()))});
const store=(req,r)=>{if(r&&r.ok&&(r.type==="basic"||r.type==="cors")){const c=r.clone();caches.open(V).then(x=>x.put(req,c))}return r};
/* Fichiers lourds ou qui ne changent pas (modèle caméra, icônes, polices) : cache d'abord. Le reste : réseau d'abord, avec repli sur le cache après 3 s ou hors ligne. */
self.addEventListener("fetch",e=>{
 const q=e.request;if(q.method!=="GET")return;
 const u=new URL(q.url),same=u.origin===location.origin,heavy=!same||/\/mp\/|\.(png|ico|wasm|data|tflite|woff2?)$/.test(u.pathname);
 if(heavy){e.respondWith(caches.match(q).then(m=>m||fetch(q).then(r=>store(q,r))));return}
 e.respondWith(new Promise(res=>{
  let done=false;const fb=()=>caches.match(q).then(m=>m||caches.match("index.html"));
  const t=setTimeout(()=>fb().then(m=>{if(m&&!done){done=true;res(m)}}),3000);
  fetch(q).then(r=>{clearTimeout(t);if(!done){done=true;res(store(q,r))}else store(q,r)}).catch(()=>{clearTimeout(t);if(!done){done=true;fb().then(m=>res(m||Response.error()))}});
 }))});
