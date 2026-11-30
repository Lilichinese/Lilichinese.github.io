// Cloudflare Worker: запускает Telegram-бота на GitHub.
// 1) сразу — когда сайт присылает «звонок» после записи/отмены/переноса;
// 2) по таймеру (Cron Trigger, каждые 10 минут) — для напоминаний.
// Секрет в настройках воркера: GITHUB_TOKEN (fine-grained токен, право Actions: Read and write).
const SITE = "https://lilichinese.github.io";
const DISPATCH = "https://api.github.com/repos/Lilichinese/lilichinese.github.io/actions/workflows/telegram-bot.yml/dispatches";
let last = 0;

async function startBot(env) {
  const r = await fetch(DISPATCH, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "support-bot-ping"
    },
    body: JSON.stringify({ ref: "main" })
  });
  if (!r.ok) console.log("GitHub ответил", r.status, await r.text());
  return r;
}

export default {
  async fetch(req, env) {
    const cors = {
      "Access-Control-Allow-Origin": SITE,
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "content-type"
    };
    if (req.method === "OPTIONS") return new Response(null, { headers: cors });
    if (req.method !== "POST") return new Response("Support bot ping: ok", { headers: cors });
    if (req.headers.get("Origin") !== SITE) return new Response("forbidden", { status: 403 });
    if (!env.GITHUB_TOKEN) { console.log("Нет секрета GITHUB_TOKEN"); return new Response("no GITHUB_TOKEN", { status: 500, headers: cors }); }

    const now = Date.now();
    if (now - last < 3000) return new Response("skip", { headers: cors });
    last = now;

    const r = await startBot(env);
    return new Response(r.ok ? "started" : "github " + r.status, { status: r.ok ? 200 : 502, headers: cors });
  },

  async scheduled(event, env, ctx) {
    if (env.GITHUB_TOKEN) ctx.waitUntil(startBot(env));
  }
};
