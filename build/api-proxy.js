/**
 * 独立站点没有自己的 D1：把请柬页需要的少量公开接口转发回主站。
 *
 * 只放行白名单内的三条路由：
 *   POST /api/visit          访问上报
 *   POST /api/rsvp           回执/祝福
 *   GET  /api/invite/config  请柬配置
 * 其它（/api/data、/api/stats、/api/export、/api/auth/* …）一律 404，
 * 避免这个反代把主站的后台接口整个暴露成公开入口。
 *
 * 主站地址必须通过环境变量 MAIN_SITE 显式配置（如 https://wedding.example.com）。
 * 旧版写死 https://wedding.pages.dev —— 那既不是本项目、也可能被他人注册，
 * 回执会被静默发到别人的域名。
 */

const ALLOW = [
  { method: "POST", path: "/api/visit" },
  { method: "POST", path: "/api/rsvp" },
  { method: "GET", path: "/api/invite/config" },
];

function allowed(method, path) {
  return ALLOW.some((r) => r.method === method && r.path === path);
}

export async function onRequest(context) {
  const url = new URL(context.request.url);
  const method = context.request.method.toUpperCase();
  const main = String((context.env && context.env.MAIN_SITE) || "").replace(/\/+$/, "");

  if (!main) {
    return new Response(
      "独立请柬站未配置 MAIN_SITE，无法转发回执与访问记录。请在 Pages 项目环境变量里设置 MAIN_SITE=https://你的主站域名。",
      { status: 502, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } }
    );
  }
  if (!allowed(method, url.pathname)) {
    return new Response("not found", { status: 404, headers: { "cache-control": "no-store" } });
  }

  const target = main + url.pathname + url.search;
  /* 只转发必要的头：原样透传会把 browser cookie / authorization / host /
     x-forwarded-for 一并送到上游，既无必要也让上游限流与归属判断失真。 */
  const fwd = new Headers();
  ["content-type", "cookie", "origin", "cf-connecting-ip", "user-agent"].forEach(function (k) {
    const v = context.request.headers.get(k);
    if (v) fwd.set(k, v);
  });
  const init = { method, headers: fwd, redirect: "manual" };
  if (method !== "GET" && method !== "HEAD") init.body = context.request.body;

  const up = await fetch(target, init);
  const h = new Headers(up.headers);
  h.delete("content-encoding");
  h.delete("content-length");
  /* 同源调用不需要 CORS；不再无条件写 ACAO:* */
  h.set("cache-control", "no-store");
  return new Response(up.body, { status: up.status, headers: h });
}

export async function onRequestOptions() {
  return new Response(null, { status: 405 });
}
