// Telegram-бот записи к Support Teacher.
// Запускается GitHub Actions каждые ~5–15 минут: принимает /start, рассылает
// уведомления о новых записях, отменах и переносах и напоминает за час до занятия.
import { initializeApp, cert } from "firebase-admin/app";
import { getFirestore, FieldValue } from "firebase-admin/firestore";

const { FIREBASE_SA, TELEGRAM_TOKEN } = process.env;
if (!FIREBASE_SA || !TELEGRAM_TOKEN) {
  console.log("Секреты FIREBASE_SA и TELEGRAM_TOKEN ещё не добавлены — пропускаю запуск.");
  process.exit(0);
}

// Ключ мог скопироваться без фигурных скобок или с лишними символами — чиним
function parseKey(raw) {
  let t = String(raw).replace(/^\uFEFF/, "").trim();
  const tries = [t, "{" + t.replace(/^[{,\s]+|[},\s]+$/g, "") + "}"];
  for (const x of tries) { try { const j = JSON.parse(x); if (j && j.private_key) return j; } catch (e) {} }
  throw new Error("FIREBASE_SA: не удалось прочитать ключ. Скопируйте весь текст .json файла, от { до }.");
}
initializeApp({ credential: cert(parseKey(FIREBASE_SA)) });
const db = getFirestore();
const SITE = "https://lilichinese.github.io";
const TZ_MS = 5 * 3600 * 1000; // Ташкент, UTC+5
const REMIND_MIN = 60;

const esc = v => String(v ?? "").replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
const pad = n => String(n).padStart(2, "0");
const localNow = () => new Date(Date.now() + TZ_MS);
const todayStr = () => { const d = localNow(); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; };
const startMs = (date, time) => { const [y, m, d] = date.split("-").map(Number); const [hh, mm] = time.slice(0, 5).split(":").map(Number); return Date.UTC(y, m - 1, d, hh, mm) - TZ_MS; };
const fd = date => { const [, m, d] = date.split("-"); return `${d}.${m}`; };
const ft = time => time.replace("-", "–");
const phone = p => { const d = String(p || "").replace(/\D/g, ""); return d.length === 12 ? `+998 ${d.slice(3, 5)} ${d.slice(5, 8)}-${d.slice(8, 10)}-${d.slice(10)}` : "+" + d; };

const TX = {
  ru: {
    br: { ch: "Чиланзар", be: "Беруний" },
    linked: "✅ Telegram подключён. Сюда будут приходить уведомления о записях к Support Teacher.",
    booked: (d, t) => `✅ Вы записаны к Support Teacher: <b>${d}, ${t}</b>`,
    canceled: (d, t) => `❌ Ваша запись на <b>${d}, ${t}</b> отменена.`,
    moved: (a, b) => `🔁 Ваша запись перенесена: ${a} → <b>${b}</b>`,
    remind: t => `⏰ Напоминание: сегодня в <b>${t}</b> занятие с Support Teacher.`,
    tNew: (who, d, t) => `🆕 Новая запись: <b>${d}, ${t}</b>\n${who}`,
    tCancel: (who, d, t) => `❌ Отмена записи: ${d}, ${t}\n${who}`,
    tMove: (who, a, b) => `🔁 Перенос: ${a} → <b>${b}</b>\n${who}`
  },
  uz: {
    br: { ch: "Chilonzor", be: "Beruniy" },
    linked: "✅ Telegram ulandi. Support Teacher’ga yozilish haqidagi bildirishnomalar shu yerga keladi.",
    booked: (d, t) => `✅ Siz Support Teacher’ga yozildingiz: <b>${d}, ${t}</b>`,
    canceled: (d, t) => `❌ <b>${d}, ${t}</b> dagi yozuvingiz bekor qilindi.`,
    moved: (a, b) => `🔁 Yozuvingiz ko‘chirildi: ${a} → <b>${b}</b>`,
    remind: t => `⏰ Eslatma: bugun soat <b>${t}</b> da Support Teacher bilan dars.`,
    tNew: (who, d, t) => `🆕 Yangi yozuv: <b>${d}, ${t}</b>\n${who}`,
    tCancel: (who, d, t) => `❌ Yozuv bekor qilindi: ${d}, ${t}\n${who}`,
    tMove: (who, a, b) => `🔁 Ko‘chirildi: ${a} → <b>${b}</b>\n${who}`
  }
};
const HELLO = `Здравствуйте! Чтобы получать уведомления, откройте сайт и нажмите «Подключить Telegram».\n\nAssalomu alaykum! Bildirishnomalarni olish uchun saytni oching va «Telegram’ni ulash» tugmasini bosing.\n\n${SITE}`;
const BAD = `Ссылка устарела — нажмите «Подключить Telegram» на сайте ещё раз.\nHavola eskirgan — saytda «Telegram’ni ulash» tugmasini yana bosing.\n\n${SITE}`;

async function tg(method, body) {
  const r = await fetch(`https://api.telegram.org/bot${TELEGRAM_TOKEN}/${method}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body)
  });
  const j = await r.json().catch(() => ({ ok: false, description: "bad json" }));
  if (!j.ok) console.log(`Telegram ${method}: ${j.description}`);
  return j;
}
const send = (chat_id, text) => tg("sendMessage", { chat_id, text, parse_mode: "HTML", disable_web_page_preview: true });
const tx = u => TX[u && u.lang === "uz" ? "uz" : "ru"];

// Филиал по дню недели (настраивается в админке сайта)
const cfgSnap = await db.doc("config/settings").get();
const BRANCHES = { "0": "off", "1": "ch", "2": "be", "3": "ch", "4": "be", "5": "ch", "6": "be", ...((cfgSnap.exists && cfgSnap.data().branches) || {}) };
const brS = (x, date) => { const [y, m, d] = date.split("-").map(Number); const k = BRANCHES[String(new Date(Date.UTC(y, m - 1, d)).getUTCDay())]; return x.br[k] ? ` · 📍 ${x.br[k]}` : ""; };

const stateRef = db.doc("bot/state");
const stSnap = await stateRef.get();
const state = stSnap.exists ? stSnap.data() : {};
let offset = state.offset || 0;

// 1) Сообщения боту: /start <код> привязывает чат к аккаунту на сайте
const up = await tg("getUpdates", { offset, timeout: 0, allowed_updates: ["message"] });
for (const u of up.result || []) {
  offset = u.update_id + 1;
  const m = u.message;
  if (!m || !m.text || m.chat.type !== "private") continue;
  const code = (m.text.match(/^\/start\s+([A-Za-z0-9_-]{8,64})/) || [])[1];
  if (!code) { await send(m.chat.id, HELLO); continue; }
  const q = await db.collection("users").where("tgCode", "==", code).limit(1).get();
  if (q.empty) { await send(m.chat.id, BAD); continue; }
  const doc = q.docs[0];
  await doc.ref.update({ tgChatId: m.chat.id, tgCode: FieldValue.delete() });
  await send(m.chat.id, tx(doc.data()).linked);
  console.log("Привязан чат для пользователя", doc.id);
}

// 2) Текущие записи (с сегодняшнего дня)
const today = todayStr();
const snap = await db.collection("slots").where("date", ">=", today).get();
const cur = {};
snap.forEach(d => { const v = d.data(); if (v.uid && v.date && v.time) cur[d.id] = { uid: v.uid, date: v.date, time: v.time }; });
const firstRun = !state.known;
const known = state.known || {};

const added = Object.keys(cur).filter(id => !known[id]);
const removed = Object.keys(known).filter(id => !cur[id] && known[id].date >= today && startMs(known[id].date, known[id].time) > Date.now());

// Перенос = у одного ученика одна запись пропала и одна появилась
const moves = [];
for (const uid of new Set(added.map(id => cur[id].uid))) {
  const a = added.filter(id => cur[id].uid === uid), r = removed.filter(id => known[id].uid === uid);
  if (a.length === 1 && r.length === 1) moves.push({ uid, from: known[r[0]], to: cur[a[0]], aid: a[0], rid: r[0] });
}
const movedA = new Set(moves.map(x => x.aid)), movedR = new Set(moves.map(x => x.rid));

if (!firstRun && (added.length || removed.length)) {
  const staffQ = await db.collection("users").where("role", "in", ["teacher", "admin"]).get();
  const staff = staffQ.docs.map(d => ({ id: d.id, ...d.data() })).filter(s => s.tgChatId);
  const uids = [...new Set([...added.map(id => cur[id].uid), ...removed.map(id => known[id].uid)])];
  const refs = uids.map(u => db.doc(`users/${u}`));
  const people = {};
  if (refs.length) (await db.getAll(...refs)).forEach(d => { if (d.exists) people[d.id] = d.data(); });
  const who = (uid, x) => { const p = people[uid]; return p ? `${esc(p.name)}, ${phone(p.phone)}${x.br[p.branch] ? ` · 🎓 ${x.br[p.branch]}` : ""}` : "—"; };
  const toStaff = async (fn, exceptUid) => { for (const s of staff) if (s.id !== exceptUid) await send(s.tgChatId, fn(tx(s))); };
  const toStudent = async (uid, fn) => { const p = people[uid]; if (p && p.tgChatId) await send(p.tgChatId, fn(tx(p))); };

  for (const id of added.filter(id => !movedA.has(id))) {
    const s = cur[id], d = fd(s.date), t = ft(s.time);
    await toStudent(s.uid, x => x.booked(d, t + brS(x, s.date)));
    await toStaff(x => x.tNew(who(s.uid, x), d, t + brS(x, s.date)), s.uid);
  }
  for (const id of removed.filter(id => !movedR.has(id))) {
    const s = known[id], d = fd(s.date), t = ft(s.time);
    await toStudent(s.uid, x => x.canceled(d, t + brS(x, s.date)));
    await toStaff(x => x.tCancel(who(s.uid, x), d, t + brS(x, s.date)), s.uid);
  }
  for (const mv of moves) {
    const a = x => `${fd(mv.from.date)}, ${ft(mv.from.time)}${brS(x, mv.from.date)}`, b = x => `${fd(mv.to.date)}, ${ft(mv.to.time)}${brS(x, mv.to.date)}`;
    await toStudent(mv.uid, x => x.moved(a(x), b(x)));
    await toStaff(x => x.tMove(who(mv.uid, x), a(x), b(x)), mv.uid);
  }
}

// 3) Напоминания за час
const next = {};
for (const [id, s] of Object.entries(cur)) {
  let reminded = !!(known[id] && known[id].reminded);
  const left = startMs(s.date, s.time) - Date.now();
  if (!reminded && left > 0 && left <= REMIND_MIN * 60000) {
    const p = (await db.doc(`users/${s.uid}`).get()).data();
    if (p && p.tgChatId) await send(p.tgChatId, tx(p).remind(ft(s.time).slice(0, 5) + brS(tx(p), s.date)));
    reminded = true;
  }
  next[id] = { ...s, reminded };
}

await stateRef.set({ offset, known: next, updatedAt: new Date().toISOString() });
console.log("Слоты:", Object.keys(cur).join(", ") || "—", "| в прошлый раз:", Object.keys(known).join(", ") || "—");
console.log(`Готово: записей ${Object.keys(cur).length}, новых ${added.length}, отмен ${removed.length}, переносов ${moves.length}${firstRun ? " (первый запуск, без рассылки)" : ""}`);
