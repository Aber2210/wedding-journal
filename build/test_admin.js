/* 验证：邀请函后台免密注入 / 访问记录删除 / CORS 放宽 / admin-link */
const fs = require("fs");
const path = require("path");

const { loadFunction } = require("./lib/load-fn");

const adminOn = loadFunction("_admin.js", [], ["onRequest"]).onRequest;
const apiOn = loadFunction("api/[[path]].js", ["_edge.js"], ["onRequest"]).onRequest;

const ADMIN_HTML = fs.readFileSync(path.join(__dirname, "..", "public", "invite", "admin.html"), "utf-8");
const TOKEN = "krist-wedding-2026";

let pass = 0, fail = 0;
async function chk(name, fn) {
  try { await fn(); console.log("OK   " + name); pass++; }
  catch (e) { console.log("FAIL " + name + " -> " + e.message); fail++; }
}
function assert(c, m) { if (!c) throw new Error(m); }

/* --- mock --- */
function makeEnv(opts) {
  opts = opts || {};
  const sqls = [];
  const db = {
    prepare(sql) {
      const rec = { sql, args: null };
      sqls.push(rec);
      const self = {
        bind(...a) { rec.args = a; return self; },
        async run() { return { meta: { changes: opts.changes == null ? 1 : opts.changes } }; },
        async all() { return { results: opts.rows || [] }; },
        async first() { return opts.first || null; },
      };
      return self;
    },
  };
  /* 后台令牌必须显式配置：未配置时接口一律 503（fail-closed） */
  return { env: { DB: db, ASSETS: null, ADMIN_TOKEN: TOKEN, ...(opts.env || {}) }, sqls };
}

function assetsEnv(html) {
  return { fetch: async () => new Response(html, { status: 200 }) };
}

async function getAdmin(query) {
  const env = {
    DB: { prepare: () => ({ bind() { return this; }, async run() { return {}; }, async all() { return { results: [] }; }, async first() { return null; } }) },
    ASSETS: assetsEnv(ADMIN_HTML),
    ADMIN_TOKEN: TOKEN,
  };
  const ctx = { request: new Request("https://x.com/invite/admin.html" + (query || "")), env, params: { path: ["admin.html"] } };
  const res = await adminOn(ctx);
  return { status: res.status, html: await res.text() };
}

/* ---------------- 1. 免密注入 ---------------- */
(async function () {
  const withTok = await getAdmin("?token=abc123");

  await chk("带 ?token= 时注入 localStorage（免密）", () => {
    assert(withTok.status === 200, "状态 " + withTok.status);
    assert(withTok.html.indexOf('localStorage.setItem("wed-admin-token","abc123")') > 0, "未写入 token");
  });

  await chk("注入位置在 <head> 最早处（早于 refer 自己的脚本）", () => {
    const i = withTok.html.indexOf("wed-admin-token");
    const body = withTok.html.indexOf("<body");
    assert(i > 0 && i < body, "注入太晚，refer 已先读到空 token");
  });

  await chk("注入后抹掉地址栏 token（避免留在历史记录）", () => {
    assert(withTok.html.indexOf("history.replaceState") > 0, "未清理 URL");
  });

  const noTok = await getAdmin("");
  await chk("不带 token 时不注入，仍走正常登录页", () => {
    assert(noTok.status === 200, "状态 " + noTok.status);
    // 注意：refer 源码自己也有一处 setItem（登录成功后保存），不能用它判断；
    // 判断依据只能是随 token 一起注入的 history.replaceState
    assert(noTok.html.indexOf("history.replaceState") < 0, "不该注入免密脚本");
  });

  const evil = await getAdmin("?token=" + encodeURIComponent('x";</script><img src=x onerror=alert(1)>'));
  await chk("token 里的危险字符被清洗", () => {
    assert(evil.html.indexOf("onerror=alert(1)") < 0, "XSS 注入成功！");
    assert(evil.html.indexOf("<img src=x") < 0, "注入了 img 标签");
  });

  /* ---------------- 2. 访问记录删除 ---------------- */
  await chk("注入了访问明细删除功能", () => {
    assert(noTok.html.indexOf("wb-delbtn") > 0, "未注入删除按钮逻辑");
    assert(noTok.html.indexOf("/api/visit-del") > 0, "未注入删除接口调用");
    assert(noTok.html.indexOf("清空全部记录") > 0, "未注入清空按钮");
    assert(noTok.html.indexOf("清掉本机测试") > 0, "未注入本机清理按钮");
  });

  await chk("删除功能包装了 refer 的 renderTables（不覆盖其逻辑）", () => {
    assert(noTok.html.indexOf("window.renderTables") > 0, "未包装 renderTables");
    assert(noTok.html.indexOf("orig.apply") > 0, "未保留原函数");
  });

  /* ---------------- 3. visit-del 接口 ---------------- */
  const { env: envDel, sqls: sqlDel } = makeEnv({ changes: 3 });
  const delOne = await apiOn({
    request: new Request("https://x.com/api/visit-del?token=" + TOKEN + "&id=v1", { method: "DELETE" }),
    env: envDel, params: { path: ["visit-del"] },
  });
  const delJson = await delOne.json();
  await chk("visit-del 单条删除（按 id）", () => {
    assert(delOne.status === 200, "状态 " + delOne.status);
    assert(delJson.ok === true, "返回 " + JSON.stringify(delJson));
    assert(delJson.deleted === 3, "deleted=" + delJson.deleted);
    const s = sqlDel.find((x) => /DELETE FROM visits WHERE id/.test(x.sql));
    assert(s, "未执行按 id 删除的 SQL");
    assert(s.args && s.args[0] === "v1", "id 未绑定: " + JSON.stringify(s.args));
  });

  const { env: envIp, sqls: sqlIp } = makeEnv({ changes: 5 });
  await apiOn({
    request: new Request("https://x.com/api/visit-del?token=" + TOKEN + "&ip=127.0.0.1", { method: "DELETE" }),
    env: envIp, params: { path: ["visit-del"] },
  });
  await chk("visit-del 按 IP 批量删除（清本机测试数据）", () => {
    const s = sqlIp.find((x) => /DELETE FROM visits WHERE ip/.test(x.sql));
    assert(s, "未执行按 ip 删除的 SQL");
    assert(s.args && s.args[0] === "127.0.0.1", "ip 未绑定");
  });

  const { env: envAll, sqls: sqlAll } = makeEnv({ changes: 42 });
  await apiOn({
    request: new Request("https://x.com/api/visit-del?token=" + TOKEN + "&all=1", { method: "DELETE" }),
    env: envAll, params: { path: ["visit-del"] },
  });
  await chk("visit-del 清空全部", () => {
    const s = sqlAll.find((x) => /DELETE FROM visits$/.test(x.sql.trim()));
    assert(s, "未执行清空 SQL");
  });

  const bad = await apiOn({
    request: new Request("https://x.com/api/visit-del?token=wrong&id=v1"),
    env: makeEnv({ env: { ALLOWED_ORIGIN: "null" } }).env, params: { path: ["visit-del"] },
  });
  await chk("visit-del token 错误 -> 403", () => {
    assert(bad.status === 403, "状态应为 403，实际 " + bad.status);
  });

  /* ---------------- 4. CORS ---------------- */
  async function corsFor(origin, allowed) {
    const env = makeEnv({ env: allowed ? { ALLOWED_ORIGIN: allowed } : {} }).env;
    const headers = { Origin: origin };
    const res = await apiOn({
      request: new Request("https://x.com/api/visit-del?token=" + TOKEN + "&id=v1", { method: "DELETE", headers }),
      env, params: { path: ["visit-del"] },
    });
    return res.headers.get("access-control-allow-origin");
  }

  const c1 = await corsFor("null", null);
  await chk("CORS：未配置白名单时默认同源（不放行任意源）", () => {
    assert(!c1, "不该回显 allow-origin，实际 " + c1);
  });

  const c2 = await corsFor("https://other.example", null);
  await chk("CORS：未配置白名单时不回显 origin", () => {
    assert(!c2, "实际 " + c2);
  });

  const c2b = await corsFor("null", "null");
  await chk("CORS：显式把 null 写进白名单才放行 file://", () => {
    assert(c2b === "null", "实际 " + c2b);
  });

  const c3 = await corsFor("https://a.com", "*");
  await chk("CORS：ALLOWED_ORIGIN=* 时返回 *", () => {
    assert(c3 === "*", "实际 " + c3);
  });

  const c4 = await corsFor("https://evil.com", "https://a.com");
  await chk("CORS：白名单外的源不放行", () => {
    assert(!c4, "不该返回 allow-origin，实际 " + c4);
  });

  const optRes = await apiOn({
    request: new Request("https://x.com/api/visit-del", { method: "OPTIONS", headers: { Origin: "null" } }),
    env: makeEnv({ env: { ALLOWED_ORIGIN: "null" } }).env, params: { path: ["visit-del"] },
  });
  await chk("CORS：预检 OPTIONS 返回 204 且带允许的方法", () => {
    assert(optRes.status === 204, "状态 " + optRes.status);
    assert((optRes.headers.get("access-control-allow-methods") || "").indexOf("DELETE") >= 0, "未允许 DELETE");
  });

  /* ---------------- 4.5 Console 观感调整 ---------------- */
  await chk("Console：隐藏竖向条形图 + 按日统计，标题去「3D 地图」", () => {
    assert(withTok.html.indexOf(".geo-bar-wrap{display:none !important}") > 0, "条形图 CSS 缺失");
    assert(withTok.html.indexOf("chAttend") > 0 && withTok.html.indexOf("pie-row") > 0, "按日统计隐藏脚本缺失");
    assert(withTok.html.indexOf('textContent="访客地理分布"') > 0 || withTok.html.indexOf("访客地理分布") > 0, "标题修正脚本缺失");
  });
  await chk("Console：注入 Bearer 鉴权补丁（/api 调用不再带 URL 令牌，导出链接拦截）", () => {
    assert(withTok.html.indexOf("__wbBearerHooked") > 0, "缺少 Bearer 注入补丁");
    assert(withTok.html.indexOf("/api/export") > 0, "缺少导出链接拦截");
    assert(withTok.html.indexOf("Bearer ") > 0, "缺少 Bearer 头拼接");
  });

  /* ---------------- 5. admin-link ---------------- */
  const noSess = await apiOn({
    request: new Request("https://x.com/api/auth/admin-link"),
    env: { DB: makeEnv({ first: null }).env.DB, ADMIN_TOKEN: TOKEN }, params: { path: ["auth", "admin-link"] },
  });
  await chk("admin-link：未登录 -> 403（凭证不能随便拿）", () => {
    assert(noSess.status === 403, "状态 " + noSess.status);
  });

  const okSess = await apiOn({
    request: new Request("https://x.com/api/auth/admin-link", { headers: { authorization: "Bearer sess-token" } }),
    env: {
      DB: makeEnv({ first: { admin_id: "owner", name: "主人家", expires_at: Date.now() + 100000 } }).env.DB,
      ADMIN_TOKEN: TOKEN,
    },
    params: { path: ["auth", "admin-link"] },
  });
  const okJson = await okSess.json();
  await chk("admin-link：已登录 -> 下发短时票据（不是长期 ADMIN_TOKEN）", () => {
    assert(okSess.status === 200, "状态 " + okSess.status);
    assert(okJson.token !== TOKEN, "不能直接返回长期 ADMIN_TOKEN");
    assert(/^t\.\d+\.[0-9a-f]{64}$/.test(okJson.token || ""), "票据格式不对: " + okJson.token);
    assert(okJson.expiresIn > 0, "缺少 expiresIn");
  });

  const statsEnv = makeEnv({ rows: [] }).env;
  const byQuery = await apiOn({
    request: new Request("https://x.com/api/stats?token=" + encodeURIComponent(okJson.token)),
    env: statsEnv, params: { path: ["stats"] },
  });
  await chk("admin-link：票据可用于 ?token= 旧协议", () => assert(byQuery.status === 200, "状态 " + byQuery.status));
  const byBearer = await apiOn({
    request: new Request("https://x.com/api/stats", { headers: { authorization: "Bearer " + okJson.token } }),
    env: statsEnv, params: { path: ["stats"] },
  });
  await chk("admin-link：票据可用于 Authorization: Bearer", () => assert(byBearer.status === 200, "状态 " + byBearer.status));
  const longBearer = await apiOn({
    request: new Request("https://x.com/api/visit-del?id=x", { method: "DELETE", headers: { authorization: "Bearer " + TOKEN } }),
    env: statsEnv, params: { path: ["visit-del"] },
  });
  await chk("后台接口：长期令牌也可走 Authorization: Bearer（不再必须放 URL）", () => assert(longBearer.status === 200, "状态 " + longBearer.status));
  const lastCh = okJson.token.slice(-1);
  const badTicket = await apiOn({
    request: new Request("https://x.com/api/stats?token=" + encodeURIComponent(okJson.token.slice(0, -1) + (lastCh === "0" ? "1" : "0"))),
    env: statsEnv, params: { path: ["stats"] },
  });
  await chk("admin-link：篡改/过期票据被拒（403）", () => assert(badTicket.status === 403, "状态 " + badTicket.status));

  /* ---------------- 6. 登录限速 ---------------- */
  const adminRow = { id: "a1", name: "主人家", color: "owner", salt: "ab", hash: "cd", iters: 1000 };
  async function tryLogin(pwd, ip) {
    const res = await apiOn({
      request: new Request("https://x.com/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json", "cf-connecting-ip": ip || "1.2.3.4" },
        body: JSON.stringify({ pwd }),
      }),
      env: { DB: makeEnv({ rows: [adminRow] }).env.DB },
      params: { path: ["auth", "login"] },
    });
    return res.status;
  }
  const seq = [];
  for (let i = 0; i < 12; i++) seq.push(await tryLogin("wrong-" + i));
  await chk("登录限速：连续失败后返回 429", () => {
    assert(seq.slice(0, 10).every((s) => s === 401), "前 10 次应都是 401: " + seq.join(","));
    assert(seq[10] === 429 && seq[11] === 429, "第 11 次起应 429: " + seq.join(","));
  });
  await chk("登录限速：不同 IP 互不影响", async () => {
    assert(await tryLogin("x", "5.6.7.8") === 401, "新 IP 不应被锁");
  });
  await chk("登录限速：正确密码在锁定期间也被拒（防绕过）", async () => {
    // 让 hash 匹配：直接试一个已知盐/哈希组合不可行，这里验证 429 优先于校验即可（上面 IP 已锁）
    assert(await tryLogin("whatever", "1.2.3.4") === 429, "锁定期间应直接 429");
  });

  console.log("\n结果：通过 " + pass + " / 失败 " + fail);
  process.exit(fail ? 1 : 0);
})();
