/* 安全与数据层回归测试（不依赖 jsdom）
   覆盖：字段级合并（ENG-01）、鉴权 fail-closed（SEC-01/02）、CORS 默认同源（SEC-05）、
        CSV 公式注入（SEC-07）、回执枚举与人数上限（PM-11/PM-21）、注入面白名单（SEC-06）。
   用 Node 内置 node:sqlite 跑真实 SQL：旧测试的 mock 无论什么 SQL 都返回同一份 rows，
   结构上不可能发现 PUT 覆盖整行这类缺陷。 */
const fs = require("fs");
const path = require("path");
const { DatabaseSync } = require("node:sqlite");
const nodeCrypto = require("crypto");
function sha256(s) { return nodeCrypto.createHash("sha256").update(String(s)).digest("hex"); }

const ROOT = path.join(__dirname, "..");
const SCHEMA = fs.readFileSync(path.join(ROOT, "schema.sql"), "utf-8");

const { loadFunction } = require("./lib/load-fn");
const apiOn = loadFunction("api/[[path]].js", ["_edge.js"], ["onRequest"]).onRequest;
const inviteOn = loadFunction("_invite.js", ["_edge.js", "_gufeng_css.js"], ["onRequest"]).onRequest;

let pass = 0, fail = 0;
async function chk(name, fn) {
  try { await fn(); console.log("OK   " + name); pass++; }
  catch (e) { console.log("FAIL " + name + " -> " + e.message); fail++; }
}
function assert(c, m) { if (!c) throw new Error(m); }

/* D1 兼容适配器：把 prepare/bind/first/all/run 映射到 node:sqlite */
function makeD1() {
  const db = new DatabaseSync(":memory:");
  db.exec(SCHEMA);
  return {
    _raw: db,
    prepare(sql) {
      let args = [];
      const self = {
        bind(...a) { args = a; return self; },
        async run() { const r = db.prepare(sql).run(...args); return { meta: { changes: Number(r.changes) } }; },
        async all() { return { results: db.prepare(sql).all(...args) }; },
        async first() { return db.prepare(sql).get(...args) || null; },
      };
      return self;
    },
    /* D1 batch：顺序执行全部语句并返回各自结果（transactional 语义的简化模拟） */
    async batch(stmts) {
      const out = [];
      for (const st of stmts) out.push(await st.run());
      return out;
    },
  };
}

const BOOT = "bootstrap-token-0123456789";
const ADMIN = "admin-token-0123456789";

function ctx(db, url, opts) {
  opts = opts || {};
  return {
    request: new Request(url, { method: opts.method || "GET", headers: opts.headers || {}, body: opts.body }),
    env: Object.assign({ DB: db }, opts.env || {}),
    params: { path: opts.path || new URL(url).pathname.replace(/^\/api\/?/, "").split("/").filter(Boolean) },
  };
}
async function call(db, url, opts) {
  const res = await apiOn(ctx(db, url, opts));
  let body = null;
  const txt = await res.text();
  try { body = JSON.parse(txt); } catch (e) { body = txt; }
  return { status: res.status, body, headers: res.headers };
}

(async function () {
  const db = makeD1();
  const base = "https://x.com";
  let session = "";

  /* ---------- 初始化 fail-closed ---------- */
  let r = await call(db, base + "/api/auth/init", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "主人", pwd: "password123" }),
  });
  await chk("init：未配置 BOOTSTRAP_TOKEN 时返回 503", () => assert(r.status === 503, "实际 " + r.status));

  r = await call(db, base + "/api/auth/init", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: "wrong", name: "主人", pwd: "password123" }),
    env: { BOOTSTRAP_TOKEN: BOOT },
  });
  await chk("init：bootstrap token 错误返回 403", () => assert(r.status === 403, "实际 " + r.status));

  r = await call(db, base + "/api/auth/init", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: BOOT, name: "主人", pwd: "1234" }),
    env: { BOOTSTRAP_TOKEN: BOOT },
  });
  await chk("init：弱口令（4 位）被拒", () => assert(r.status === 400, "实际 " + r.status));

  r = await call(db, base + "/api/auth/init", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: BOOT, name: "主人", pwd: "password123" }),
    env: { BOOTSTRAP_TOKEN: BOOT },
  });
  await chk("init：正确 token 建号成功", () => assert(r.status === 200 && r.body.ok, JSON.stringify(r.body)));

  r = await call(db, base + "/api/auth/init", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: BOOT, name: "第二人", pwd: "password456" }),
    env: { BOOTSTRAP_TOKEN: BOOT },
  });
  await chk("init：已初始化后再调用返回 409", () => assert(r.status === 409, "实际 " + r.status));

  /* ---------- 登录与会话 ---------- */
  r = await call(db, base + "/api/auth/login", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ pwd: "password123" }),
  });
  session = (r.body && r.body.token) || "";
  await chk("登录：正确口令下发会话", () => assert(r.status === 200 && session.length > 20, JSON.stringify(r.body)));

  /* ---------- 数据层：字段级合并（ENG-01 P0 回归） ---------- */
  r = await call(db, base + "/api/data", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + session },
    body: JSON.stringify({ tbl: "tasks", id: "t1", data: { 标题: "订酒店", 状态: "待办", 截止日期: "2026-10-01", 负责人: "新郎" } }),
  });
  await chk("数据：新增任务成功", () => assert(r.status === 200, JSON.stringify(r.body)));

  r = await call(db, base + "/api/data", {
    method: "PUT",
    headers: { "content-type": "application/json", authorization: "Bearer " + session },
    body: JSON.stringify({ tbl: "tasks", id: "t1", data: { 状态: "已完成" } }),
  });
  await chk("数据：局部更新返回 200", () => assert(r.status === 200, JSON.stringify(r.body)));

  r = await call(db, base + "/api/data?tbl=tasks", { headers: { authorization: "Bearer " + session } });
  const row = (r.body.rows || [])[0] || {};
  await chk("数据（P0 回归）：只改状态后其余字段仍在", () => {
    assert(row["标题"] === "订酒店", "标题被抹掉了: " + JSON.stringify(row));
    assert(row["截止日期"] === "2026-10-01", "截止日期被抹掉了");
    assert(row["负责人"] === "新郎", "负责人被抹掉了");
    assert(row["状态"] === "已完成", "状态未更新");
  });

  /* 原子合并语义（json_set）：null 作为值写入而非删键；含点/引号的键按字面键名存储 */
  r = await call(db, base + "/api/data", {
    method: "PUT",
    headers: { "content-type": "application/json", authorization: "Bearer " + session },
    body: JSON.stringify({ tbl: "tasks", id: "t1", data: { 备注: null, "a.b": "dot", "a'b": "quote", 状态: "x" } }),
  });
  await chk("数据：原子合并保留 null 值、特殊键名字面存储且不动其它字段", () => {
    assert(r.status === 200, "状态 " + r.status);
    const got = db._raw.prepare("SELECT data FROM records WHERE id = 't1'").get();
    const o = JSON.parse(got.data);
    assert(o["备注"] === null, "null 被当成删键: " + got.data);
    assert(o["a.b"] === "dot" && o["a'b"] === "quote", "特殊键名被拆解: " + got.data);
    assert(o["标题"] === "订酒店" && o["负责人"] === "新郎", "其它字段丢失: " + got.data);
    assert(o["状态"] === "x", "传入字段未更新");
  });

  /* 历史脏行（非对象 JSON）走兼容兜底，PUT 后仍是对象 */
  await db._raw.prepare("INSERT INTO records (id, tbl, data, sort, updated_at) VALUES ('dirty2','tasks','\"oops\"',0,0)").run();
  r = await call(db, base + "/api/data", {
    method: "PUT",
    headers: { "content-type": "application/json", authorization: "Bearer " + session },
    body: JSON.stringify({ tbl: "tasks", id: "dirty2", data: { 标题: "修复" } }),
  });
  await chk("数据：脏行 PUT 走兜底并写回对象", () => {
    assert(r.status === 200, "状态 " + r.status);
    const got = db._raw.prepare("SELECT data FROM records WHERE id = 'dirty2'").get();
    const o = JSON.parse(got.data);
    assert(o["标题"] === "修复" && typeof o === "object" && !Array.isArray(o), got.data);
  });

  r = await call(db, base + "/api/data", {
    method: "PUT",
    headers: { "content-type": "application/json", authorization: "Bearer " + session },
    body: JSON.stringify({ tbl: "tasks", id: "nope", data: { 状态: "x" } }),
  });
  await chk("数据：更新不存在的 id 返回 404", () => assert(r.status === 404, "实际 " + r.status));

  r = await call(db, base + "/api/data", {
    method: "PUT",
    headers: { "content-type": "application/json", authorization: "Bearer " + session },
    body: JSON.stringify({ tbl: "goods", id: "t1", data: { 名称: "x" } }),
  });
  await chk("数据：跨表 id 写入被拒（409）", () => assert(r.status === 409, "实际 " + r.status));

  r = await call(db, base + "/api/data?tbl=tasks&id=nope", { method: "DELETE", headers: { authorization: "Bearer " + session } });
  await chk("数据：删除不存在的行返回 404", () => assert(r.status === 404, "实际 " + r.status));

  r = await call(db, base + "/api/data?tbl=tasks");
  await chk("数据：未登录读取返回 403", () => assert(r.status === 403, "实际 " + r.status));

  /* ---------- 请求体上限 ---------- */
  const bigBody = JSON.stringify({ name: "x".repeat(70 * 1024) });
  r = await call(db, base + "/api/rsvp", {
    method: "POST",
    headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(bigBody)) },
    body: bigBody,
  });
  await chk("请求体超 64KB 返回 413", () => assert(r.status === 413, "实际 " + r.status));

  /* ---------- 回执枚举与人数上限 ---------- */
  r = await call(db, base + "/api/rsvp", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "张三", count: 25, attend: "no", msg: "=HYPERLINK(\"http://evil\")" }),
  });
  await chk("回执：提交成功", () => assert(r.status === 200, JSON.stringify(r.body)));

  r = await call(db, base + "/api/data?tbl=rsvp", { headers: { authorization: "Bearer " + session } });
  const rs = (r.body.rows || []).filter(function (x) { return x["姓名"] === "张三"; })[0] || {};
  await chk("回执：不出席统一写为「缺席」", () => assert(rs["出席"] === "缺席", "实际 " + rs["出席"]));
  await chk("回执：人数上限钳到 20", () => assert(Number(rs["人数"]) === 20, "实际 " + rs["人数"]));

  /* ---------- 后台令牌 fail-closed ---------- */
  r = await call(db, base + "/api/stats?token=" + ADMIN);
  await chk("后台：未配置 ADMIN_TOKEN 时返回 503", () => assert(r.status === 503, "实际 " + r.status));

  r = await call(db, base + "/api/stats?token=krist-wedding-2026", { env: { ADMIN_TOKEN: ADMIN } });
  await chk("后台：旧的默认令牌不再可用", () => assert(r.status === 403, "实际 " + r.status));

  r = await call(db, base + "/api/stats?token=short", { env: { ADMIN_TOKEN: "short" } });
  await chk("后台：令牌短于 16 位时拒绝（503）", () => assert(r.status === 503, "实际 " + r.status));

  r = await call(db, base + "/api/stats?token=" + ADMIN, { env: { ADMIN_TOKEN: ADMIN } });
  await chk("后台：正确令牌可读统计且字段与看板一致", () => {
    assert(r.status === 200, "实际 " + r.status);
    const s = r.body.summary || {};
    assert(s.total !== undefined && s.uniqueIps !== undefined && s.attendCount !== undefined && s.guests !== undefined,
      "缺少看板字段: " + JSON.stringify(s));
    assert(r.body.rsvps.filter(function (x) { return x.name === "张三"; }).length === 1, "回执未归一化为 name 字段");
  });

  r = await call(db, base + "/api/stats?token=" + ADMIN, { env: { ADMIN_TOKEN: ADMIN } });
  await chk("后台：rsvp 归一化后 attend 为 yes/no", () => {
    const a = (r.body.rsvps.filter(function (x) { return x.name === "张三"; })[0] || {}).attend;
    assert(a === "no", "实际 " + a);
  });

  /* ---------- CSV 公式注入 ---------- */
  const csvRes = await apiOn(ctx(db, base + "/api/export?t=rsvp&token=" + ADMIN, { env: { ADMIN_TOKEN: ADMIN } }));
  const csv = await csvRes.text();
  await chk("导出：CSV 单元格阻断公式注入", () => {
    assert(csv.indexOf('"\'=HYPERLINK') >= 0, "公式未被转义: " + csv.slice(0, 200));
  });
  await chk("导出：带 attachment 头", () => {
    assert(String(csvRes.headers.get("content-disposition") || "").indexOf("attachment") >= 0, "缺少 content-disposition");
  });

  /* ---------- visit-del 方法限制 ---------- */
  r = await call(db, base + "/api/visit-del?all=1&token=" + ADMIN, { env: { ADMIN_TOKEN: ADMIN } });
  await chk("后台：visit-del 只接受 DELETE（GET 返回 405）", () => assert(r.status === 405, "实际 " + r.status));

  /* ---------- CORS 默认同源 ---------- */
  const cor = await apiOn(ctx(db, base + "/api/invite/config", { headers: { Origin: "https://evil.example" } }));
  await chk("CORS：未配置白名单时不回显任何源", () => {
    assert(!cor.headers.get("access-control-allow-origin"), "不该有 allow-origin");
  });
  const cor2 = await apiOn(ctx(db, base + "/api/invite/config", {
    headers: { Origin: "https://a.com" }, env: { ALLOWED_ORIGIN: "https://a.com" },
  }));
  await chk("CORS：白名单内的源被放行", () => {
    assert(cor2.headers.get("access-control-allow-origin") === "https://a.com", "未放行");
  });

  /* ---------- 注入面：gufeng.color ---------- */
  const refer = fs.readFileSync(path.join(ROOT, "public", "invite", "index.html"), "utf-8");
  const invEnv = {
    INVITE_DEBUG: "1",
    ASSETS: { fetch: async () => new Response(refer, { status: 200 }) },
    DB: {
      prepare: () => ({
        first: async () => ({
          value: JSON.stringify({
            style: { albumGufeng: "on" },
            gufeng: { main: "测试", sub: "副句", seal: "囍", sealWorn: 99, size: 9999, color: "red}</style><script>alert(1)</script><style>{" },
          }),
        }),
      }),
    },
  };
  const invRes = await inviteOn({ request: new Request("https://x.com/invite/"), env: invEnv, params: { path: [] } });
  const invHtml = await invRes.text();
  await chk("注入（SEC-06）：古风颜色被白名单拦下", () => {
    assert(invHtml.indexOf("</style><script>alert(1)</script>") < 0, "存储型 XSS 注入成功");
    assert(invHtml.indexOf("#FFF9F0") > 0, "颜色未回退到默认值");
  });
  await chk("注入：锚点自检头存在", () => {
    assert((invRes.headers.get("x-wb-inject") || "").indexOf("head") >= 0, "缺少 x-wb-inject");
  });

  /* ---------- 访问码门禁（PM-02 / SEC-20） ---------- */
  await db.prepare("INSERT INTO invite_config (key, value, updated_at) VALUES ('inviteConfig', ?, ?)")
    .bind(JSON.stringify({ couple: { a: "甲某", b: "乙某" }, accessCode: "8899" }), Date.now()).run();
  const gateEnv = { ASSETS: { fetch: async () => new Response(refer, { status: 200 }) }, DB: db };

  const g1 = await inviteOn({ request: new Request("https://x.com/invite/"), env: gateEnv, params: { path: [] } });
  const g1html = await g1.text();
  await chk("访问码：无码访问返回 401 门禁页且不含新人姓名", () => {
    assert(g1.status === 401, "实际 " + g1.status);
    assert(g1html.indexOf("甲某") < 0, "门禁页泄露了请柬内容");
    assert(g1html.indexOf('name="code"') >= 0 && g1html.indexOf("WEDDING GATE") >= 0, "缺少访问码输入页");
  });

  const g2 = await inviteOn({ request: new Request("https://x.com/invite/?code=8899"), env: gateEnv, params: { path: [] } });
  const setCookie = g2.headers.get("set-cookie") || "";
  await chk("访问码：正确码 -> 302 去掉 code 并下发 HttpOnly+Secure cookie", () => {
    assert(g2.status === 302, "实际 " + g2.status);
    assert(String(g2.headers.get("location") || "").indexOf("code") < 0, "Location 仍带 code");
    assert(setCookie.indexOf("wb_inv=") === 0 && setCookie.indexOf("HttpOnly") > 0, "cookie 未设置: " + setCookie);
    assert(setCookie.indexOf("Secure") > 0, "cookie 缺少 Secure");
  });

  const cookie = setCookie.split(";")[0];
  const g3 = await inviteOn({
    request: new Request("https://x.com/invite/", { headers: { cookie } }),
    env: gateEnv, params: { path: [] },
  });
  const g3html = await g3.text();
  await chk("访问码：持 cookie 可正常查看，且页面源码不含访问码", () => {
    assert(g3.status === 200, "实际 " + g3.status);
    assert(g3html.indexOf("甲某") >= 0, "未渲染请柬内容");
    assert(g3html.indexOf("8899") < 0, "页面源码泄露了访问码");
  });

  /* ---------- 门禁票据：过期 / 篡改拒绝，旧版静态 cookie 宽限期内放行并换发 ---------- */
  const futureExp = Date.now() + 60 * 60 * 1000;
  const goodSig = sha256("8899|wb-inv|v2|" + futureExp);
  const expiredExp = Date.now() - 1000;
  const expiredSig = sha256("8899|wb-inv|v2|" + expiredExp);
  const legacyCookie = sha256("8899|wb-inv");
  const gateCookie = function (val) {
    return inviteOn({
      request: new Request("https://x.com/invite/", { headers: { cookie: "wb_inv=" + val } }),
      env: gateEnv, params: { path: [] },
    });
  };
  await chk("访问码：v2 票据过期后被拒（401）", async () => {
    const r = await gateCookie("v2." + expiredExp + "." + expiredSig);
    assert(r.status === 401, "实际 " + r.status);
  });
  await chk("访问码：v2 票据被篡改（换过期时间）后被拒", async () => {
    const r = await gateCookie("v2." + futureExp + "." + expiredSig);
    assert(r.status === 401, "实际 " + r.status);
  });
  await chk("访问码：未过期合法 v2 票据放行", async () => {
    const r = await gateCookie("v2." + futureExp + "." + goodSig);
    assert(r.status === 200, "实际 " + r.status);
  });
  await chk("访问码：旧版静态 cookie 宽限期内放行并换发 v2 票据", async () => {
    const r = await gateCookie(legacyCookie);
    assert(r.status === 200, "实际 " + r.status);
    const sc = r.headers.get("set-cookie") || "";
    assert(sc.indexOf("wb_inv=v2.") === 0, "未换发 v2 票据: " + sc);
  });

  const postOk = await inviteOn({
    request: new Request("https://x.com/invite/", {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "cf-connecting-ip": "203.0.113.55" }, body: "code=8899",
    }),
    env: gateEnv, params: { path: [] },
  });
  await chk("访问码：POST 表单提交正确码 -> 303 且种 cookie（码不进 URL）", () => {
    assert(postOk.status === 303, "实际 " + postOk.status);
    assert(String(postOk.headers.get("location") || "").indexOf("code") < 0, "Location 不应带 code");
    assert(String(postOk.headers.get("set-cookie") || "").indexOf("wb_inv=v2.") === 0, "未种 v2 cookie");
  });
  const postBad = await inviteOn({
    request: new Request("https://x.com/invite/", {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "cf-connecting-ip": "203.0.113.56" }, body: "code=0000",
    }),
    env: gateEnv, params: { path: [] },
  });
  const postBadHtml = await postBad.text();
  await chk("门禁页表单改 POST，错误码 401 且不再用 GET 提交访问码", () => {
    assert(postBad.status === 401, "实际 " + postBad.status);
    assert(postBadHtml.indexOf('method="post"') > 0 && postBadHtml.indexOf('method="get"') < 0, "表单方法不对");
  });

  r = await call(db, base + "/api/invite/config");
  await chk("访问码：匿名读配置不含 accessCode（否则门禁可被绕过）", () => {
    assert(r.status === 200, "实际 " + r.status);
    assert(!("accessCode" in (r.body.config || {})), "响应体仍含 accessCode");
    assert(r.body.config.hasAccessCode === true, "应返回 hasAccessCode 标记");
  });

  r = await call(db, base + "/api/rsvp", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "无码访客", count: 1, attend: "yes" }),
  });
  await chk("访问码：未通过门禁的回执被拒（403）", () => assert(r.status === 403, "实际 " + r.status));

  r = await call(db, base + "/api/rsvp", {
    method: "POST", headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ name: "持码访客", count: 2, attend: "yes" }),
  });
  await chk("访问码：持 cookie 的回执可提交", () => assert(r.status === 200, "实际 " + r.status));

  /* ---------- 门禁限速 ---------- */
  let gate429 = false;
  for (let i = 0; i < 12; i++) {
    const gx = await inviteOn({ request: new Request("https://x.com/invite/?code=bad-min" + i), env: gateEnv, params: { path: [] } });
    if (gx.status === 429) { gate429 = true; break; }
  }
  await chk("访问码：连续错误码触发 429", () => assert(gate429, "12 次错误码仍未限速"));

  /* ---------- 数据层：非对象 data 必须 400 ---------- */
  r = await call(db, base + "/api/data", {
    method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + session },
    body: JSON.stringify({ tbl: "goods", data: "hello" }),
  });
  await chk("数据：data 为字符串时返回 400（避免整表读不出来）", () => assert(r.status === 400, "实际 " + r.status));

  /* ---------- 独立访客用全表 COUNT(DISTINCT) ---------- */
  /* 600 个互不相同的 IP：若实现退回「取 LIMIT 500 的明细去重」，
     结果最多 500，这条断言就会红。 */
  for (let i = 0; i < 600; i++) {
    await db.prepare("INSERT INTO visits (id, ip, ua, ref, time, extra, country, city) VALUES (?,?,?,?,?,?,?,?)")
      .bind("v" + i, "10." + Math.floor(i / 250) + "." + (i % 250) + ".0", "ua", "", new Date(Date.now() - i * 1000).toISOString(), "{}", "CN", "City").run();
  }
  r = await call(db, base + "/api/stats?token=" + ADMIN, { env: { ADMIN_TOKEN: ADMIN } });
  await chk("统计：独立访客走全表 COUNT(DISTINCT)，不受 LIMIT 500 影响", () => {
    assert(r.body.summary.uniqueIps === 600, "应为 600，实际 " + r.body.summary.uniqueIps);
    assert(r.body.summary.uniqueIps > r.body.visits.length, "uniqueIps 不应被明细 LIMIT 截断");
    assert(r.body.summary.truncated === true, "应标记 truncated");
  });

  /* 地理聚合必须带 China · 前缀，否则前端把所有城市算成海外 */
  r = await call(db, base + "/api/geo?token=" + ADMIN, { env: { ADMIN_TOKEN: ADMIN } });
  await chk("统计：国内城市带 China · 前缀", () => {
    const items = (r.body.geo && r.body.geo.items) || [];
    assert(items.length > 0, "geo 为空");
    assert(items[0].label.indexOf("China · ") === 0, "缺少前缀: " + JSON.stringify(items[0]));
  });

  /* ---------- data 类型：PUT 分支 ---------- */
  r = await call(db, base + "/api/data", {
    method: "PUT", headers: { "content-type": "application/json", authorization: "Bearer " + session },
    body: JSON.stringify({ tbl: "goods", id: "t1", data: [1, 2] }),
  });
  await chk("数据：PUT 的 data 为数组时返回 400", () => assert(r.status === 400, "实际 " + r.status));

  /* ---------- 脏数据兜底：库里已有非对象 data 时仍可读 ---------- */
  await db.prepare("INSERT INTO records (id, tbl, data, sort, updated_at) VALUES (?,?,?,?,?)")
    .bind("dirty1", "goods", JSON.stringify("oops"), 0, Date.now()).run();
  r = await call(db, base + "/api/data?tbl=goods", { headers: { authorization: "Bearer " + session } });
  await chk("数据：脏行（非对象 data）不会让整表 500", () => {
    assert(r.status === 200, "实际 " + r.status);
    const bad = (r.body.rows || []).filter(function (x) { return x.__invalid; });
    assert(bad.length === 1, "未兜底成 __invalid");
  });

  /* ---------- 流式请求体（无 Content-Length）按字节计长 ---------- */
  const bigCn = JSON.stringify({ name: "中".repeat(30000) });
  const stream = new ReadableStream({
    start(c) { c.enqueue(new TextEncoder().encode(bigCn)); c.close(); },
  });
  const chunked = await apiOn({
    request: new Request(base + "/api/auth/login", {
      method: "POST", headers: { "content-type": "application/json" },
      body: stream, duplex: "half",
    }),
    env: { DB: db }, params: { path: ["auth", "login"] },
  });
  await chk("请求体：无 Content-Length 的 90KB 中文按字节计长返回 413", () => {
    assert(chunked.status === 413, "实际 " + chunked.status);
  });

  /* ---------- body 为 JSON null 不应 500 ---------- */
  r = await call(db, base + "/api/data", {
    method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + session },
    body: "null",
  });
  await chk("请求体：JSON null 返回 400 而非 500", () => {
    assert(r.status === 400, "实际 " + r.status);
  });

  /* ---------- /invite/index.html 不能绕过门禁 ---------- */
  /* 换一个源 IP：前面的限速用例已把 10 次额度用完 */
  const g4 = await inviteOn({ request: new Request("https://x.com/invite/index.html", { headers: { "cf-connecting-ip": "203.0.113.9" } }), env: gateEnv, params: { path: ["index.html"] } });
  await chk("访问码：/invite/index.html 同样被门禁拦截", () => assert(g4.status === 401, "实际 " + g4.status));

  const noGateEnv = { INVITE_DEBUG: "1", ASSETS: { fetch: async () => new Response(refer, { status: 200 }) }, DB: { prepare: () => ({ first: async () => null }) } };
  const g5 = await inviteOn({ request: new Request("https://x.com/invite/index.html"), env: noGateEnv, params: { path: ["index.html"] } });
  const g5html = await g5.text();
  await chk("未设访问码时 /invite/index.html 走渲染而非原始模板", () => {
    assert(g5.status === 200, "实际 " + g5.status);
    assert((g5.headers.get("x-wb-inject") || "").indexOf("head") >= 0, "未走注入渲染");
    assert(g5html.indexOf("__WEDDING_CONFIG__") >= 0, "未注入配置");
  });

  const g6 = await inviteOn({ request: new Request("https://x.com/invite/"), env: noGateEnv, params: { path: [] } });
  const g6html = await g6.text();
  await chk("全新部署（无配置记录）不应显示红色错误条", () => {
    assert(g6.status === 200, "实际 " + g6.status);
    assert(g6html.indexOf("wb-inv-err") < 0, "不应出现配置错误提示");
  });

  /* ---------- 访问码可被真正清除 ---------- */
  r = await call(db, base + "/api/invite/config", {
    method: "PUT",
    headers: { "content-type": "application/json", authorization: "Bearer " + session },
    body: JSON.stringify({ config: { couple: { a: "甲某", b: "乙某" }, accessCode: "" } }),
  });
  await chk("访问码：清空后保存成功", () => assert(r.status === 200, "实际 " + r.status));

  r = await call(db, base + "/api/invite/config");
  await chk("访问码：清空后匿名配置 hasAccessCode=false", () => {
    assert(r.body.config.hasAccessCode === false, "实际 " + JSON.stringify(r.body.config.hasAccessCode));
  });

  const afterClear = await inviteOn({ request: new Request("https://x.com/invite/", { headers: { "cf-connecting-ip": "203.0.113.77" } }), env: gateEnv, params: { path: [] } });
  await chk("访问码：清空后请柬不再需要门禁", () => assert(afterClear.status === 200, "实际 " + afterClear.status));

  /* ---------- 全量恢复：服务端 batch 事务替换（F-09） ---------- */
  const restoreBody = {
    data: {
      tasks: [
        { _id: "rt1", 标题: "恢复任务", 父ID: "g1", 排序: 3 },
        { 标题: "无id任务", 排序: 9 },
      ],
      goods: [{ _id: "g1", 名称: "恢复物品" }],
    },
    cfg: { groom: "恢复新郎", bride: "恢复新娘" },
    tableNames: { "1": "主桌" },
    seeds: { tasks: true },
  };
  const restoreRes = await call(db, base + "/api/restore", {
    method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + session },
    body: JSON.stringify(restoreBody),
  });
  await chk("恢复：登录后单次事务替换全部业务表并返回条数", () => {
    assert(restoreRes.status === 200, "实际 " + restoreRes.status + " " + JSON.stringify(restoreRes.body));
    assert(restoreRes.body.restored >= 5, "restored=" + restoreRes.body.restored);
  });
  await chk("恢复：旧记录清除、原 _id 保留、data 不含 _id、排序按数组顺序落 sort", () => {
    const t = db._raw.prepare("SELECT id, tbl, data, sort FROM records WHERE id = ?").get("rt1");
    assert(t && t.tbl === "tasks", "rt1 丢失");
    const d = JSON.parse(t.data);
    assert(d["标题"] === "恢复任务" && d["父ID"] === "g1", "字段丢失: " + t.data);
    assert(!("_id" in d), "data 里不应保留 _id");
    assert(t.sort === 0, "sort=" + t.sort);
    const old = db._raw.prepare("SELECT COUNT(*) AS c FROM records WHERE id = ?").get("t1");
    assert(old.c === 0, "旧记录未清空");
    const cnt = db._raw.prepare("SELECT tbl, COUNT(*) AS c FROM records GROUP BY tbl ORDER BY tbl").all();
    const map = {}; cnt.forEach((x) => { map[x.tbl] = x.c; });
    assert(map.tasks === 2 && map.goods === 1, JSON.stringify(map));
  });
  await chk("恢复：meta(cfg/tableNames/seeds) 写入 settings 行", () => {
    const rows = db._raw.prepare("SELECT data FROM records WHERE tbl = 'settings'").all().map((x) => JSON.parse(x.data));
    const cfg = rows.find((x) => x["键"] === "cfg");
    assert(cfg && String(cfg["值"]).indexOf("恢复新郎") >= 0, "cfg 未恢复");
    assert(rows.some((x) => x["键"] === "tableNames"), "tableNames 未恢复");
    assert(rows.some((x) => x["键"] === "seeds"), "seeds 未恢复");
  });

  const dupBody = { data: { tasks: [{ _id: "dupid", 标题: "a" }], goods: [{ _id: "dupid", 名称: "b" }] } };
  r = await call(db, base + "/api/restore", {
    method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + session },
    body: JSON.stringify(dupBody),
  });
  await chk("恢复：重复 _id 返回 400 且不破坏现有数据", () => {
    assert(r.status === 400, "实际 " + r.status);
    const still = db._raw.prepare("SELECT COUNT(*) AS c FROM records WHERE id = ?").get("rt1");
    assert(still.c === 1, "400 前不应改动数据");
  });

  r = await call(db, base + "/api/restore", {
    method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + session },
    body: JSON.stringify({ data: { not_a_table: [] } }),
  });
  await chk("恢复：未知表名返回 400", () => assert(r.status === 400, "实际 " + r.status));

  r = await call(db, base + "/api/restore", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify(restoreBody),
  });
  await chk("恢复：未登录返回 403", () => assert(r.status === 403, "实际 " + r.status));

  /* ---------- 配置并发版本号 rev ---------- */
  r = await call(db, base + "/api/invite/config");
  const rv = r.body.config.rev;
  await chk("配置：GET 返回版本号 rev", () => assert(typeof rv === "number" && rv >= 1, "rev=" + rv));

  r = await call(db, base + "/api/invite/config", {
    method: "PUT",
    headers: { "content-type": "application/json", authorization: "Bearer " + session },
    body: JSON.stringify({ config: { rev: rv - 1, couple: { a: "旧" } } }),
  });
  await chk("配置：携带过期 rev -> 409（防双端互相覆盖）", () => assert(r.status === 409, "实际 " + r.status));

  r = await call(db, base + "/api/invite/config", {
    method: "PUT",
    headers: { "content-type": "application/json", authorization: "Bearer " + session },
    body: JSON.stringify({ config: { rev: rv, couple: { a: "新" } } }),
  });
  await chk("配置：携带正确 rev -> 200 且 rev+1", () => {
    assert(r.status === 200, "实际 " + r.status);
    assert(r.body.rev === rv + 1, "rev 应为 " + (rv + 1) + "，实际 " + r.body.rev);
  });

  r = await call(db, base + "/api/invite/config", {
    method: "PUT",
    headers: { "content-type": "application/json", authorization: "Bearer " + session },
    body: JSON.stringify({ config: { rev: rv, couple: { a: "并发" } } }),
  });
  await chk("配置：同一 rev 再次提交 -> 409", () => assert(r.status === 409, "实际 " + r.status));

  /* ---------- 配置必须是对象 ---------- */
  r = await call(db, base + "/api/invite/config", {
    method: "PUT",
    headers: { "content-type": "application/json", authorization: "Bearer " + session },
    body: JSON.stringify({ config: [] }),
  });
  await chk("配置：config 为数组时返回 400（不清空云端配置）", () => assert(r.status === 400, "实际 " + r.status));

  /* ---------- 配置损坏时请柬页 fail-closed ---------- */
  await db.prepare("UPDATE invite_config SET value = ? WHERE key = 'inviteConfig'").bind("{not json").run();
  const broken = await inviteOn({ request: new Request("https://x.com/invite/"), env: gateEnv, params: { path: [] } });
  await chk("配置：JSON 损坏时请柬页返回 503（不公开渲染）", () => {
    assert(broken.status === 503, "实际 " + broken.status);
  });

  console.log("\n结果：通过 " + pass + " / 失败 " + fail);
  process.exit(fail ? 1 : 0);
})();
