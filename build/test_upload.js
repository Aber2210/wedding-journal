/* 请柬素材上传：R2 上传 / 列表 / 删除 / 对外访问（/invite/uploads/<key>） */
const fs = require("fs");
const path = require("path");

const { loadFunction } = require("./lib/load-fn");
const apiOn = loadFunction("api/[[path]].js", ["_edge.js"], ["onRequest"]).onRequest;
/* 该路由只用于 /invite/uploads/<key> 静态直出分支，不触达渲染器 */
const inviteOn = loadFunction("invite/[[path]].js", [], ["onRequest"]).onRequest;

let pass = 0, fail = 0;
async function chk(name, fn) {
  try { await fn(); console.log("OK   " + name); pass++; }
  catch (e) { console.log("FAIL " + name + " -> " + e.message); fail++; }
}
function assert(c, m) { if (!c) throw new Error(m); }

function db() {
  return {
    prepare: (sql) => ({
      bind() { return this; },
      async run() { return { meta: { changes: 1 } }; },
      async all() { return { results: [] }; },
      async first() {
        /* 媒体引用检查必须返回 null：旧 stub 对所有查询都回会话行，
           导致「删除合法 key」被 409 误判为仍被媒体库引用。 */
        if (/FROM\s+media/i.test(String(sql || ""))) return null;
        return { admin_id: "a1", name: "主人家", expires_at: Date.now() + 100000 };
      },
    }),
  };
}
function bucket() {
  const store = new Map();
  return {
    _store: store,
    async put(key, body, opts) {
      store.set(key, {
        body,
        size: body.byteLength,
        httpMetadata: (opts && opts.httpMetadata) || {},
        uploaded: new Date(),
      });
    },
    async get(key) { return store.get(key) || null; },
    async delete(key) { store.delete(key); },
    async list() {
      return { objects: [...store.keys()].map((k) => ({ key: k, size: store.get(k).size, uploaded: store.get(k).uploaded })) };
    },
  };
}
function call(pathname, method, opts) {
  opts = opts || {};
  const init = { method: method || "GET" };
  if (opts.body) init.body = opts.body;
  if (!opts.noAuth) init.headers = { authorization: "Bearer sess-token" };
  const env = { DB: db(), ...(opts.env || {}) };
  /* Pages 里 /api/[[path]].js 拿到的 params.path 不含 "api" 这一层，也不含 query */
  const segs = pathname.replace(/^\/api\//, "").split("?")[0].split("/");
  return apiOn({ request: new Request("https://x.com" + pathname, init), env, params: { path: segs } });
}

function mkFile(name, bytes, type) {
  return new File([new Uint8Array(bytes)], name, { type: type || "image/jpeg" });
}

(async function () {
  /* 1. 鉴权 */
  const noAuth = await call("/api/invite/upload", "POST", { noAuth: true, env: { INV_ASSETS: bucket() } });
  await chk("未登录上传 -> 403", () => assert(noAuth.status === 403, "状态 " + noAuth.status));

  /* 2. 未绑定 R2 */
  const noBucket = await call("/api/invite/upload", "POST", {});
  const noBucketJson = await noBucket.json();
  await chk("未绑定 R2 -> 501 且提示绑定名", () => {
    assert(noBucket.status === 501, "状态 " + noBucket.status);
    assert(String(noBucketJson.error).indexOf("INV_ASSETS") >= 0, "提示不含绑定名: " + noBucketJson.error);
  });

  /* 3. 类型校验 */
  const b1 = bucket();
  const fd1 = new FormData(); fd1.append("file", mkFile("evil.exe", 10, "application/octet-stream"));
  const bad = await call("/api/invite/upload", "POST", { body: fd1, env: { INV_ASSETS: b1 } });
  await chk("非法类型（.exe）被拒", async () => {
    assert(bad.status === 400, "状态 " + bad.status);
    assert(b1._store.size === 0, "不应写入 R2");
  });

  /* 4. 体积校验（图片上限 15MB） */
  const fd2 = new FormData(); fd2.append("file", mkFile("big.jpg", 16 * 1024 * 1024));
  const big = await call("/api/invite/upload", "POST", { body: fd2, env: { INV_ASSETS: bucket() } });
  const bigJson = await big.json();
  await chk("超 15MB 图片被拒", () => {
    assert(big.status === 400, "状态 " + big.status);
    assert(String(bigJson.error).indexOf("过大") >= 0, "提示不对: " + bigJson.error);
  });
  /* 4.5 解析前按 Content-Length 拦截：否则 80MB 视频会在 formData() 里把 Worker 内存打爆 */
  const pre = await apiOn({
    request: new Request("https://x.com/api/invite/upload", {
      method: "POST",
      headers: { authorization: "Bearer sess-token", "content-length": String(26 * 1024 * 1024), "content-type": "multipart/form-data; boundary=x" },
      body: "x",
    }),
    env: { DB: db(), INV_ASSETS: bucket() },
    params: { path: ["invite", "upload"] },
  });
  await chk("超 25MB 在解析 multipart 之前就被拒（413）", () => {
    assert(pre.status === 413, "状态 " + pre.status);
  });


  /* 5. 正常上传 */
  const b3 = bucket();
  const fd3 = new FormData(); fd3.append("file", mkFile("our-photo.jpg", 2048));
  const up = await call("/api/invite/upload", "POST", { body: fd3, env: { INV_ASSETS: b3 } });
  const upJson = await up.json();
  await chk("正常上传 -> 返回 /invite/uploads/<key>", () => {
    assert(up.status === 200 && upJson.ok, "状态 " + up.status + " " + JSON.stringify(upJson));
    assert(/^\/invite\/uploads\/u\/\d{4}\/[0-9a-f]{20}\.jpg$/.test(upJson.url), "url 不对: " + upJson.url);
    assert(b3._store.size === 1, "R2 未写入");
  });

  /* 6. 列表 */
  const lst = await call("/api/invite/assets", "GET", { env: { INV_ASSETS: b3 } });
  const lstJson = await lst.json();
  await chk("列表返回已上传素材", () => {
    assert(lstJson.items.length === 1, "条数 " + lstJson.items.length);
    assert(lstJson.items[0].url === upJson.url, "url 不一致");
  });

  /* 7. 删除 */
  const badDel = await call("/api/invite/assets?key=etc/passwd", "DELETE", { env: { INV_ASSETS: b3 } });
  await chk("删除：非法 key 被拒", () => assert(badDel.status === 400, "状态 " + badDel.status));

  /* 7b. 仍被请柬配置（相册/封面）引用的素材不能删：否则线上请柬会图裂 */
  const bCfg = bucket();
  const fdCfg = new FormData(); fdCfg.append("file", mkFile("used-by-invite.jpg", 64));
  const upUsed = await (await call("/api/invite/upload", "POST", { body: fdCfg, env: { INV_ASSETS: bCfg } })).json();
  const refDb = {
    prepare(sql) {
      return {
        bind() { return this; },
        async run() { return { meta: { changes: 1 } }; },
        async all() { return { results: [] }; },
        async first() {
          if (/FROM\s+media/i.test(String(sql || ""))) return null;
          if (/invite_config/i.test(String(sql || ""))) return { value: JSON.stringify({ cover: "/invite/uploads/" + upUsed.key }) };
          return { admin_id: "a1", name: "主人家", expires_at: Date.now() + 100000 };
        },
      };
    },
  };
  const delUsed = await call("/api/invite/assets?key=" + encodeURIComponent(upUsed.key), "DELETE", { env: { INV_ASSETS: bCfg, DB: refDb } });
  await chk("删除：仍被请柬配置引用的素材 -> 409", () => assert(delUsed.status === 409, "状态 " + delUsed.status));

  const del = await call("/api/invite/assets?key=" + encodeURIComponent(upJson.key), "DELETE", { env: { INV_ASSETS: b3 } });
  await chk("删除：合法 key 成功", async () => {
    assert(del.status === 200, "状态 " + del.status);
    assert(b3._store.size === 0, "R2 未删除");
  });

  /* 8. 对外访问 /invite/uploads/<key> */
  const b4 = bucket();
  await b4.put("u/2609/abcdef0123456789abcd.jpg", new Uint8Array([1, 2, 3]).buffer, {
    httpMetadata: { contentType: "image/jpeg" },
  });
  const serve = await inviteOn({
    request: new Request("https://x.com/invite/uploads/u/2609/abcdef0123456789abcd.jpg"),
    env: { INV_ASSETS: b4 },
    params: { path: ["uploads", "u", "2609", "abcdef0123456789abcd.jpg"] },
  });
  await chk("uploads 路由：返回 R2 内容 + 长缓存", () => {
    assert(serve.status === 200, "状态 " + serve.status);
    assert((serve.headers.get("content-type") || "").indexOf("image/jpeg") >= 0, "content-type 不对");
    assert((serve.headers.get("cache-control") || "").indexOf("immutable") >= 0, "未设长缓存");
  });

  const miss = await inviteOn({
    request: new Request("https://x.com/invite/uploads/u/none.jpg"),
    env: { INV_ASSETS: b4 },
    params: { path: ["uploads", "u", "none.jpg"] },
  });
  await chk("uploads 路由：不存在 -> 404", () => assert(miss.status === 404, "状态 " + miss.status));

  const noB = await inviteOn({
    request: new Request("https://x.com/invite/uploads/u/x.jpg"),
    env: {},
    params: { path: ["uploads", "u", "x.jpg"] },
  });
  await chk("uploads 路由：未绑定 R2 -> 501", () => assert(noB.status === 501, "状态 " + noB.status));

  console.log("\n结果：通过 " + pass + " / 失败 " + fail);
  process.exit(fail ? 1 : 0);
})();
