import { getStore } from "@netlify/blobs";
import { createHash, randomBytes } from "node:crypto";
import { notify } from "../lib/push.mjs";

/* ================================================================
   CONFIGURAÇÃO DO CARTÃO FIDELIDADE  (edite aqui e publique)
   ================================================================ */
const CFG = {
  goal: 5,                                  // carimbos para ganhar a manutenção grátis (a 6ª é grátis)
  refReward: "10% de desconto na próxima manutenção", // prêmio de quem indica
  remindMin: 18,                            // lembrete: a partir de X dias do último atendimento...
  remindMax: 21,                            // ...até Y dias
  // {nome} = primeiro nome · {carimbos} = carimbos atuais · {faltam} = quantos faltam
  reminderMsg:
    "Oi, {nome}! Suas falhinhas já devem estar aparecendo 👀 Quer garantir seu horário de manutenção essa semana? Você tem {carimbos} carimbo(s) no seu cartão fidelidade 💕",
};
/* ================================================================ */

const J = (o, s = 200) =>
  new Response(JSON.stringify(o), {
    status: s,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const clean = (t, max) => String(t || "").replace(/\s+/g, " ").trim().slice(0, max);
const ALPHA = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const newId = () => randomBytes(16).toString("base64url");
const newCode = () => Array.from(randomBytes(6), (b) => ALPHA[b % ALPHA.length]).join("");
const normPhone = (p) => {
  let d = String(p || "").replace(/\D/g, "");
  if (d.length === 10 || d.length === 11) d = "55" + d;
  return /^55\d{10,11}$/.test(d) ? d : null;
};
const isId = (id) => /^[A-Za-z0-9_-]{22}$/.test(String(id || ""));
const UNDOABLE = ["stamp", "visit", "redeem", "use_bonus", "validate_ref"];

// visão pública do cartão (nunca mostra telefone nem histórico completo)
const pub = (c) => ({
  name: c.name, code: c.code, stamps: c.stamps, bonus: c.bonus, cycles: c.cycles,
  lastVisit: c.lastVisit, refCount: c.refCount || 0, createdAt: c.createdAt,
});

export default async (req, context) => {
  const store = getStore({ name: "marina", consistency: "strong" });
  const url = new URL(req.url);
  const pin = (await store.get("pin")) || "1234";
  const getC = (id) => store.get("fid/c/" + id, { type: "json" });
  const putC = (c) => store.set("fid/c/" + c.id, JSON.stringify(c));
  const audit = (action, c, extra = {}) =>
    store.set(
      "fid/log/" + new Date().toISOString() + "-" + randomBytes(3).toString("hex"),
      JSON.stringify({ at: new Date().toISOString(), action, client: c && c.id, name: c && c.name, ...extra })
    );

  /* ---------- GET ---------- */
  if (req.method === "GET") {
    // manifesto para "adicionar à tela inicial" abrir direto no cartão da cliente
    const man = url.searchParams.get("manifest");
    if (man) {
      if (!isId(man)) return new Response("not found", { status: 404 });
      return new Response(
        JSON.stringify({
          name: "Cartão Fidelidade · Marina", short_name: "Meu cartão",
          start_url: "/c/" + man, scope: "/", display: "standalone",
          background_color: "#F3EEEA", theme_color: "#F3EEEA",
          icons: [
            { src: "/img/icon-192.png", sizes: "192x192", type: "image/png" },
            { src: "/img/icon-512.png", sizes: "512x512", type: "image/png" },
          ],
        }),
        { headers: { "content-type": "application/manifest+json", "cache-control": "public, max-age=3600" } }
      );
    }

    // regras públicas (para os textos do site)
    if (url.searchParams.get("cfg")) return J({ cfg: { goal: CFG.goal, refReward: CFG.refReward } });

    // cartão público da cliente
    const card = url.searchParams.get("card");
    if (card) {
      if (!isId(card)) return J({ error: "nao-encontrado" }, 404);
      const c = await getC(card);
      if (!c) return J({ error: "nao-encontrado" }, 404);
      return J({ card: pub(c), cfg: { goal: CFG.goal, refReward: CFG.refReward } });
    }

    // daqui pra baixo: só a Marina
    if (req.headers.get("x-pin") !== pin) { await wait(800); return J({ error: "senha" }, 401); }

    if (url.searchParams.get("audit")) {
      const { blobs } = await store.list({ prefix: "fid/log/" });
      const keys = blobs.map((b) => b.key).sort().reverse().slice(0, 100);
      const items = await Promise.all(keys.map((k) => store.get(k, { type: "json" })));
      return J({ audit: items.filter(Boolean) });
    }

    const { blobs } = await store.list({ prefix: "fid/c/" });
    const out = [];
    for (let i = 0; i < blobs.length; i += 25) {
      const part = await Promise.all(blobs.slice(i, i + 25).map((b) => store.get(b.key, { type: "json" })));
      out.push(...part.filter(Boolean));
    }
    return J({ clients: out, cfg: CFG });
  }

  if (req.method !== "POST") return J({ error: "metodo" }, 405);
  let b;
  try { b = await req.json(); } catch { return J({ error: "json" }, 400); }

  /* ---------- cadastro público ---------- */
  if (b.action === "signup") {
    if (b.website) return J({ ok: true, id: null }); // robô
    const name = clean(b.name, 60), phone = normPhone(b.phone);
    if (name.length < 2) return J({ error: "nome" }, 400);
    if (!phone) return J({ error: "telefone" }, 400);
    if (!b.consent) return J({ error: "consentimento" }, 400);

    const ip = (context && context.ip) || "x";
    const rk = "fid/rl/" + createHash("sha256").update(ip).digest("hex").slice(0, 24);
    const last = Number(await store.get(rk)) || 0;
    if (Date.now() - last < 20_000) return J({ error: "espere" }, 429);
    await store.set(rk, String(Date.now()));

    if (await store.get("fid/tel/" + phone)) return J({ error: "ja-cadastrado" }, 409);

    let code = newCode();
    for (let k = 0; k < 5 && (await store.get("fid/code/" + code)); k++) code = newCode();

    let refBy = null, refByName = null;
    const rc = clean(b.ref, 12).toUpperCase();
    if (rc) {
      const rid = await store.get("fid/code/" + rc);
      const rcli = rid && (await getC(rid));
      if (rcli) { refBy = rcli.id; refByName = rcli.name; }
    }
    const now = new Date().toISOString();
    const c = {
      id: newId(), code, name, phone, optin: !!b.optin, consentAt: now, createdAt: now,
      refBy, refByName, refStatus: refBy ? "pending" : null, refCount: 0,
      stamps: 0, bonus: 0, visits: 0, cycles: 0, lastVisit: null,
      hist: [{ type: "signup", at: now }],
    };
    await putC(c);
    await store.set("fid/tel/" + phone, c.id);
    await store.set("fid/code/" + code, c.id);
    await audit("signup", c, { refBy });
    await notify(store, "💕 Nova cliente no cartão fidelidade", name + (refByName ? " (indicada por " + refByName + ")" : ""), "/?admin=fid");
    return J({ ok: true, id: c.id });
  }

  /* ---------- ações da Marina (exigem senha) ---------- */
  if (String(b.pin) !== pin) { await wait(800); return J({ error: "senha" }, 401); }
  if (!isId(b.id)) return J({ error: "cliente" }, 400);
  const c = await getC(b.id);
  if (!c) return J({ error: "nao-encontrado" }, 404);
  const rid = clean(b.rid, 40);
  if (!rid) return J({ error: "rid" }, 400);
  // idempotência: o mesmo toque (rid) nunca é lançado duas vezes
  if (c.hist.some((h) => h.rid === rid)) return J({ ok: true, dup: true, client: c });

  const now = new Date().toISOString();
  const snap = () => ({ stamps: c.stamps, bonus: c.bonus, visits: c.visits, lastVisit: c.lastVisit, cycles: c.cycles, refStatus: c.refStatus });
  const tech = clean(b.tech, 40);
  const push = (type, prev, extra = {}) => c.hist.push({ rid, type, at: now, prev, ...extra });

  switch (b.action) {
    case "stamp": { // manutenção paga = 1 carimbo
      if (c.stamps >= CFG.goal) return J({ error: "cartao-cheio" }, 409);
      const prev = snap();
      c.stamps++; c.visits++; c.lastVisit = now;
      push("stamp", prev, { tech });
      break;
    }
    case "visit": { // outro atendimento pago (ex.: aplicação) — conta para indicação e lembrete
      const prev = snap();
      c.visits++; c.lastVisit = now;
      push("visit", prev, { tech });
      break;
    }
    case "redeem": { // manutenção grátis
      if (c.stamps < CFG.goal) return J({ error: "faltam-carimbos" }, 409);
      const prev = snap();
      c.stamps -= CFG.goal; c.cycles++; c.lastVisit = now;
      push("redeem", prev, { tech });
      break;
    }
    case "use_bonus": {
      if (c.bonus < 1) return J({ error: "sem-bonus" }, 409);
      const prev = snap();
      c.bonus--;
      push("use_bonus", prev);
      break;
    }
    case "validate_ref": { // a amiga indicada fez o 1º atendimento pago
      if (c.refStatus !== "pending" || !c.refBy) return J({ error: "sem-indicacao" }, 409);
      if (c.visits < 1) return J({ error: "sem-atendimento" }, 409);
      const r = await getC(c.refBy);
      const prev = snap();
      c.refStatus = "ok";
      push("validate_ref", prev, { refBy: c.refBy });
      if (r) {
        r.bonus++; r.refCount = (r.refCount || 0) + 1;
        r.hist.push({ rid: rid + "-r", type: "ref_bonus", at: now, from: c.name, fromId: c.id });
        await putC(r);
      }
      break;
    }
    case "undo": { // desfaz o último lançamento
      const h = [...c.hist].reverse().find((x) => UNDOABLE.includes(x.type) && !x.undone);
      if (!h) return J({ error: "nada-para-desfazer" }, 409);
      Object.assign(c, h.prev);
      h.undone = now;
      if (h.type === "validate_ref" && h.refBy) {
        const r = await getC(h.refBy);
        if (r) {
          r.bonus = Math.max(0, r.bonus - 1); r.refCount = Math.max(0, (r.refCount || 0) - 1);
          r.hist.push({ rid: rid + "-r", type: "ref_bonus_undo", at: now, from: c.name });
          await putC(r);
        }
      }
      c.hist.push({ rid, type: "undo", at: now, of: h.type });
      break;
    }
    case "optin": {
      c.optin = !!b.value;
      c.hist.push({ rid, type: "optin", at: now, value: c.optin });
      break;
    }
    case "delete": { // LGPD: apagar o cadastro
      await store.delete("fid/c/" + c.id);
      await store.delete("fid/tel/" + c.phone);
      await store.delete("fid/code/" + c.code);
      await audit("delete", c);
      return J({ ok: true, deleted: true });
    }
    default:
      return J({ error: "acao" }, 400);
  }
  if (c.hist.length > 400) c.hist = c.hist.slice(-400);
  await putC(c);
  await audit(b.action, c, { tech: tech || undefined });
  return J({ ok: true, client: c });
};

export const config = { path: "/api/fid" };
