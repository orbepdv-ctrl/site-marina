import { getStore } from "@netlify/blobs";
import { createHash } from "node:crypto";
import { vapid, notify } from "../lib/push.mjs";

const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const clean = (t, max) => String(t || "").replace(/\s+/g, " ").trim().slice(0, max);

export default async (req, context) => {
  const store = getStore({ name: "marina", consistency: "strong" });
  if (req.method === "GET") return J({ key: (await vapid(store)).publicKey });
  if (req.method !== "POST") return J({ error: "metodo" }, 405);
  let b; try { b = await req.json(); } catch { return J({ error: "json" }, 400); }

  // aviso público: pedido de agendamento enviado pelo site (com limite por aparelho)
  if (b.action === "booking") {
    const ip = (context && context.ip) || "x";
    const rk = "push/rl/" + createHash("sha256").update(ip).digest("hex").slice(0, 24);
    if (Date.now() - (Number(await store.get(rk)) || 0) < 30_000) return J({ ok: true });
    await store.set(rk, String(Date.now()));
    await notify(store, "📅 Pedido de agendamento", clean(b.text, 160), "/");
    return J({ ok: true });
  }

  const pin = (await store.get("pin")) || "1234";
  if (String(b.pin) !== pin) { await wait(800); return J({ error: "senha" }, 401); }
  if (b.action === "subscribe") {
    const s = b.sub;
    if (!s || !s.endpoint || !/^https:\/\//.test(s.endpoint)) return J({ error: "assinatura" }, 400);
    await store.set("push/sub/" + createHash("sha256").update(s.endpoint).digest("hex").slice(0, 32), JSON.stringify(s));
    await notify(store, "🔔 Avisos ativados!", "Você vai receber aqui os avisos do site da Marina.", "/?admin=1");
    return J({ ok: true });
  }
  if (b.action === "test") { await notify(store, "🔔 Teste de aviso", "Os avisos estão funcionando 💕", "/?admin=1"); return J({ ok: true }); }
  return J({ error: "acao" }, 400);
};

export const config = { path: "/api/push" };
