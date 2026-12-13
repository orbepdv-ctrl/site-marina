import { getStore } from "@netlify/blobs";
import { createHash, randomBytes } from "node:crypto";
import { notify } from "../lib/push.mjs";

/* ================================================================
   CONFIGURAÇÃO DO VALE-PRESENTE  (edite aqui e publique)
   ================================================================ */
const CFG = {
  pix: {
    chave: "+5593991231206",   // chave Pix (celular no formato +55DDDNÚMERO)
    nome: "MARINA SILVEIRA",   // nome do recebedor (até 25 letras, sem acento)
    cidade: "BRASIL",          // PREENCHER: cidade do recebedor (até 15 letras, sem acento)
  },
  valorMin: 50,                // valor livre: mínimo
  valorMax: 2000,              // valor livre: máximo
};
/* ================================================================ */

const J = (o, s = 200) =>
  new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const clean = (t, max) => String(t || "").replace(/\s+/g, " ").trim().slice(0, max);
const ALPHA = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const newId = () => randomBytes(16).toString("base64url");
const newCode = () => "VP" + Array.from(randomBytes(5), (b) => ALPHA[b % ALPHA.length]).join("");
const isId = (id) => /^[A-Za-z0-9_-]{22}$/.test(String(id || ""));
const normPhone = (p) => {
  let d = String(p || "").replace(/\D/g, "");
  if (d.length === 10 || d.length === 11) d = "55" + d;
  return /^55\d{10,11}$/.test(d) ? d : null;
};
// o que a página pública pode ver (sem telefones)
const pub = (g) => ({
  code: g.code, status: g.status, value: g.value, item: g.item, buyerName: g.buyerName, toName: g.toName,
  message: g.message, createdAt: g.createdAt, paidAt: g.paidAt, usedAt: g.usedAt,
  claimed: !!g.friend, friendName: g.friend ? g.friend.name : null,
});

export default async (req, context) => {
  const store = getStore({ name: "marina", consistency: "strong" });
  const url = new URL(req.url);
  const pin = (await store.get("pin")) || "1234";
  const getG = (id) => store.get("gift/g/" + id, { type: "json" });
  const putG = (g) => store.set("gift/g/" + g.id, JSON.stringify(g));
  const log = (action, g) => store.set("gift/log/" + new Date().toISOString() + "-" + randomBytes(3).toString("hex"),
    JSON.stringify({ at: new Date().toISOString(), action, code: g.code, value: g.value }));

  if (req.method === "GET") {
    if (url.searchParams.get("cfg")) return J({ pix: CFG.pix, valorMin: CFG.valorMin, valorMax: CFG.valorMax });
    const id = url.searchParams.get("id");
    if (id) {
      if (!isId(id)) return J({ error: "nao-encontrado" }, 404);
      const g = await getG(id);
      if (!g) return J({ error: "nao-encontrado" }, 404);
      return J({ gift: pub(g), pix: CFG.pix });
    }
    if (req.headers.get("x-pin") !== pin) { await wait(800); return J({ error: "senha" }, 401); }
    const { blobs } = await store.list({ prefix: "gift/g/" });
    const out = [];
    for (let i = 0; i < blobs.length; i += 25) {
      const part = await Promise.all(blobs.slice(i, i + 25).map((b) => store.get(b.key, { type: "json" })));
      out.push(...part.filter(Boolean));
    }
    return J({ gifts: out.sort((a, b) => b.createdAt.localeCompare(a.createdAt)), pix: CFG.pix });
  }

  if (req.method !== "POST") return J({ error: "metodo" }, 405);
  let b;
  try { b = await req.json(); } catch { return J({ error: "json" }, 400); }

  /* ---- cliente cria o pedido do vale ---- */
  if (b.action === "create") {
    if (b.website) return J({ ok: true, id: null });
    const buyerName = clean(b.buyerName, 60), buyerPhone = normPhone(b.buyerPhone), toName = clean(b.toName, 60), message = clean(b.message, 300);
    if (buyerName.length < 2) return J({ error: "nome" }, 400);
    if (!buyerPhone) return J({ error: "telefone" }, 400);
    if (toName.length < 2) return J({ error: "amiga" }, 400);
    let item, value;
    if (b.kind === "tecnica") {
      const cat = (await store.get("catalog", { type: "json" })) || {};
      const m = (cat.models || []).find((x) => x.id === b.modelId);
      if (!m || !(m.apl > 0)) return J({ error: "tecnica" }, 400);
      item = { type: "tecnica", name: m.name, service: "Aplicação" }; value = Number(m.apl);
    } else {
      value = Math.round(Number(b.value) * 100) / 100;
      if (!(value >= CFG.valorMin && value <= CFG.valorMax)) return J({ error: "valor", min: CFG.valorMin, max: CFG.valorMax }, 400);
      item = { type: "valor" };
    }
    const ip = (context && context.ip) || "x";
    const rk = "gift/rl/" + createHash("sha256").update(ip).digest("hex").slice(0, 24);
    const last = Number(await store.get(rk)) || 0;
    if (Date.now() - last < 20_000) return J({ error: "espere" }, 429);
    await store.set(rk, String(Date.now()));
    const now = new Date().toISOString();
    const g = { id: newId(), code: newCode(), buyerName, buyerPhone, toName, message, item, value,
      status: "aguardando", createdAt: now, paidAt: null, usedAt: null, friend: null, hist: [{ type: "criado", at: now }] };
    await putG(g);
    await log("criado", g);
    await notify(store, "🎁 Novo vale-presente", buyerName + " → " + toName + " · R$ " + value.toFixed(2).replace(".", ",") + " · aguardando Pix", "/?admin=gift");
    return J({ ok: true, id: g.id, gift: pub(g), pix: CFG.pix });
  }

  /* ---- a amiga presenteada se cadastra ---- */
  if (b.action === "claim") {
    if (!isId(b.id)) return J({ error: "nao-encontrado" }, 404);
    const g = await getG(b.id);
    if (!g) return J({ error: "nao-encontrado" }, 404);
    if (g.status !== "pago") return J({ error: "nao-ativo" }, 409);
    if (g.friend) return J({ ok: true, gift: pub(g) }); // já cadastrada
    const name = clean(b.name, 60), phone = normPhone(b.phone);
    if (name.length < 2) return J({ error: "nome" }, 400);
    if (!phone) return J({ error: "telefone" }, 400);
    const now = new Date().toISOString();
    g.friend = { name, phone, at: now };
    g.hist.push({ type: "cadastro-amiga", at: now });
    await putG(g);
    await log("cadastro-amiga", g);
    await notify(store, "✨ Vale-presente " + g.code, name + " se cadastrou e vai agendar", "/?admin=gift");
    return J({ ok: true, gift: pub(g) });
  }

  /* ---- ações da Marina (exigem senha) ---- */
  if (String(b.pin) !== pin) { await wait(800); return J({ error: "senha" }, 401); }
  if (!isId(b.id)) return J({ error: "vale" }, 400);
  const g = await getG(b.id);
  if (!g) return J({ error: "nao-encontrado" }, 404);
  const rid = clean(b.rid, 40);
  if (!rid) return J({ error: "rid" }, 400);
  if (g.hist.some((h) => h.rid === rid)) return J({ ok: true, dup: true, gift: g });
  const now = new Date().toISOString();
  const to = { pago: ["aguardando"], usado: ["pago"], cancelado: ["aguardando", "pago"] };
  if (b.action === "undo") {
    const h = [...g.hist].reverse().find((x) => x.prev && !x.undone);
    if (!h) return J({ error: "nada-para-desfazer" }, 409);
    g.status = h.prev.status; g.paidAt = h.prev.paidAt; g.usedAt = h.prev.usedAt; h.undone = now;
    g.hist.push({ rid, type: "desfeito", at: now, of: h.type });
  } else if (to[b.action]) {
    if (!to[b.action].includes(g.status)) return J({ error: "status" }, 409);
    const prev = { status: g.status, paidAt: g.paidAt, usedAt: g.usedAt };
    g.status = b.action;
    if (b.action === "pago") g.paidAt = now;
    if (b.action === "usado") g.usedAt = now;
    g.hist.push({ rid, type: b.action, at: now, prev });
  } else return J({ error: "acao" }, 400);
  await putG(g);
  await log(b.action, g);
  return J({ ok: true, gift: g });
};

export const config = { path: "/api/gift" };
