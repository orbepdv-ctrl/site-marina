import * as wpns from "web-push";
const webpush = wpns.default || wpns;
// chaves de aviso geradas uma única vez e guardadas no Netlify Blobs (nunca vão para o navegador, só a pública)
export async function vapid(store) {
  let v = await store.get("push/vapid", { type: "json" });
  if (!v) { v = webpush.generateVAPIDKeys(); await store.set("push/vapid", JSON.stringify(v)); }
  return v;
}
// envia um aviso para todos os celulares da Marina cadastrados
export async function notify(store, title, body, url) {
  try {
    const v = await vapid(store);
    webpush.setVapidDetails("https://marinasilveira.netlify.app", v.publicKey, v.privateKey);
    const { blobs } = await store.list({ prefix: "push/sub/" });
    await Promise.all(blobs.map(async (b) => {
      const s = await store.get(b.key, { type: "json" });
      try { await webpush.sendNotification(s, JSON.stringify({ title, body, url: url || "/?admin=1" })); }
      catch (e) { if (e.statusCode === 404 || e.statusCode === 410) await store.delete(b.key); }
    }));
  } catch (e) { /* aviso nunca pode quebrar a ação principal */ }
}
