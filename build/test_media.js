/* 媒体中心：分组 / 上传 / 重命名 / 移动 / 排序 / 删除 / 导入 / 私密直出
   用 Node 内置 node:sqlite 真实执行 schema.sql，R2 用内存桶模拟。
   旧测试的 mock 对任何 SQL 都返回同一份数据，结构上不可能发现字段漏更新这类缺陷。 */
const fs = require("fs");
const path = require("path");
const { DatabaseSync } = require("node:sqlite");

const ROOT = path.join(__dirname, "..");
const SCHEMA = fs.readFileSync(path.join(ROOT, "schema.sql"), "utf-8");

const { loadFunction } = require("./lib/load-fn");
const apiOn = loadFunction("api/[[path]].js", ["_edge.js"], ["onRequest"]).onRequest;
/* 路由仅用于 /invite/uploads/<key> 直出分支（不触达渲染器，因此无需内联渲染依赖） */
const inviteOn = loadFunction("invite/[[path]].js", [], ["onRequest"]).onRequest;

let pass = 0, fail = 0;
async function chk(name, fn) {
  try { await fn(); console.log("OK   " + name); pass++; }
  catch (e) { console.log("FAIL " + name + " -> " + e.message); fail++; }
}
function assert(c, m) { if (!c) throw new Error(m); }

/* ---------- 真实 SQLite 适配 D1 ---------- */
function makeD1() {
  const raw = new DatabaseSync(":memory:");
  raw.exec(SCHEMA);
  return {
    _raw: raw,
    prepare(sql) {
      let args = [];
      const self = {
        bind(...a) { args = a; return self; },
        async run() { const r = raw.prepare(sql).run(...args); return { meta: { changes: Number(r.changes) } }; },
        async all() { return { results: raw.prepare(sql).all(...args) }; },
        async first() { return raw.prepare(sql).get(...args) || null; },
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

/* ---------- 内存 R2 ---------- */
function makeBucket() {
  const store = new Map();
  return {
    _store: store,
    async put(key, body, opts) {
      store.set(key, {
        key, body: Buffer.from(body),
        size: body.byteLength || (body.length || 0),
        httpMetadata: (opts && opts.httpMetadata) || {},
        customMetadata: (opts && opts.customMetadata) || {},
        uploaded: new Date(),
      });
    },
    async get(key) { return store.get(key) || null; },
    async delete(key) { store.delete(key); },
    async list(opts) {
      const prefix = (opts && opts.prefix) || "";
      const keys = [...store.keys()].filter((k) => k.startsWith(prefix)).sort();
      return { objects: keys.map((k) => store.get(k)), truncated: false, cursor: undefined };
    },
  };
}

const ADMIN = "admin-token-0123456789";
const TOKEN = "sess-token";
function env(db, bucket, extra) {
  return Object.assign({ DB: db, INV_ASSETS: bucket, ADMIN_TOKEN: ADMIN }, extra || {});
}
function call(db, bucket, pathname, opts) {
  opts = opts || {};
  const init = { method: opts.method || "GET", headers: {} };
  if (!opts.noAuth) init.headers.authorization = "Bearer " + TOKEN;
  if (opts.body !== undefined) {
    if (opts.form) { init.body = opts.body; }
    else { init.body = typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body); init.headers["content-type"] = "application/json"; }
  }
  const seg = pathname.replace(/^\/api\//, "").split("?")[0].split("/").filter(Boolean);
  return apiOn({
    request: new Request("https://x.com" + pathname, init),
    env: env(db, bucket, opts.env),
    params: { path: seg },
  });
}
async function json(res) { try { return await res.json(); } catch (e) { return {}; } }

function fileOf(name, bytes, type) {
  return new File([new Uint8Array(bytes || 64)], name, { type: type || "image/jpeg" });
}
async function upload(db, bucket, name, opts) {
  opts = opts || {};
  const fd = new FormData();
  fd.append("file", fileOf(name, opts.bytes || 128, opts.type));
  if (opts.groupId) fd.append("groupId", opts.groupId);
  if (opts.visibility) fd.append("visibility", opts.visibility);
  if (opts.w) fd.append("w", String(opts.w));
  if (opts.h) fd.append("h", String(opts.h));
  if (opts.thumb) fd.append("thumb", new File([new Uint8Array(1024)], "thumb.jpg", { type: "image/jpeg" }));
  if (opts.sha) fd.append("sha256", opts.sha);
  const res = await call(db, bucket, "/api/media/upload", { method: "POST", body: fd, form: true });
  return { res, body: await json(res) };
}

(async function () {
  const db = makeD1();
  const bucket = makeBucket();

  /* 鉴权由 currentSession 决定：先插一个有效会话 */
  await db.prepare("INSERT INTO sessions (token, admin_id, name, created_at, expires_at) VALUES (?,?,?,?,?)")
    .bind(TOKEN, "a1", "主人家", Date.now(), Date.now() + 3600 * 1000).run();

  /* ---------- 鉴权 ---------- */
  const noAuth = await call(db, bucket, "/api/media", { noAuth: true });
  await chk("未登录访问媒体库 -> 403", () => assert(noAuth.status === 403, "状态 " + noAuth.status));

  /* ---------- 未绑定 R2 ---------- */
  const noBucket = await apiOn({
    request: new Request("https://x.com/api/media", { headers: { authorization: "Bearer " + TOKEN } }),
    env: { DB: db },
    params: { path: ["media"] },
  });
  const nb = await json(noBucket);
  await chk("未绑定 R2 -> 501 且提示绑定名", () => {
    assert(noBucket.status === 501, "状态 " + noBucket.status);
    assert(String(nb.error).indexOf("INV_ASSETS") >= 0, "提示未含绑定名");
  });

  /* ---------- 上传 ---------- */
  const up1 = await upload(db, bucket, "迎宾牌.jpg", { w: 1600, h: 1200 });
  await chk("上传图片：写入 R2 + 元数据", () => {
    assert(up1.res.status === 200, JSON.stringify(up1.body));
    const it = up1.body.item;
    assert(it && it.id, "未返回 item");
    assert(/^u\/\d{4}\//.test(it.key), "R2 key 前缀不对: " + it.key);
    assert(it.kind === "image", "kind 不对: " + it.kind);
    assert(it.width === 1600 && it.height === 1200, "尺寸未保存");
    assert(it.url === "/invite/uploads/" + it.key, "公开地址不对: " + it.url);
    assert(bucket._store.has(it.key), "R2 未写入");
  });

  const up2 = await upload(db, bucket, "第一支舞.mp4", { type: "video/mp4" });
  const up3 = await upload(db, bucket, "暖场.wav", { type: "audio/wav" });
  await chk("上传视频与音频按扩展名归类", () => {
    assert(up2.body.item.kind === "video", "视频归类错");
    assert(up3.body.item.kind === "audio", "音频归类错");
  });

  const bad = await upload(db, bucket, "病毒.exe", { type: "application/octet-stream" });
  await chk("不支持的类型被拒（.exe）", () => assert(bad.res.status === 400, "状态 " + bad.res.status));

  const heic = await upload(db, bucket, "IMG_0001.heic", { type: "image/heic" });
  await chk("HEIC 被拒且给出可操作提示（不能让它静默变成破图）", () => {
    assert(heic.res.status === 400, "状态 " + heic.res.status);
    assert(String(heic.body.error).indexOf("HEIC") >= 0, "提示: " + heic.body.error);
    assert(bucket._store.size === 3, "不应写入 R2");
  });

  const withThumb = await upload(db, bucket, "带缩略图.jpg", { thumb: true });
  await chk("上传带缩略图：缩略图单独存一份并返回 thumbUrl", () => {
    const it = withThumb.body.item;
    assert(it.thumbKey && /\.thumb\.jpg$/.test(it.thumbKey), "thumbKey " + it.thumbKey);
    assert(it.thumbUrl && it.thumbUrl.indexOf("/invite/uploads/") === 0, "thumbUrl " + it.thumbUrl);
    assert(bucket._store.has(it.thumbKey), "缩略图未写入 R2");
  });
  const th = withThumb.body.item.id;
  await call(db, bucket, "/api/media?id=" + th, { method: "DELETE" });

  /* ---------- 列表与筛选 ---------- */
  let r = await call(db, bucket, "/api/media");
  let d = await json(r);
  await chk("列表：返回全部且 total 正确", () => {
    assert(r.status === 200, "状态 " + r.status);
    assert(d.items.length === 3, "条数 " + d.items.length);
    assert(d.total === 3, "total " + d.total);
  });

  r = await call(db, bucket, "/api/media?kind=video");
  d = await json(r);
  await chk("列表：按类型筛选", () => assert(d.items.length === 1 && d.items[0].kind === "video", JSON.stringify(d.items.map((x) => x.kind))));

  r = await call(db, bucket, "/api/media?q=" + encodeURIComponent("迎宾"));
  d = await json(r);
  await chk("列表：按名称搜索", () => assert(d.items.length === 1, "命中 " + d.items.length));

  /* ---------- 重命名 ---------- */
  const id1 = up1.body.item.id;
  r = await call(db, bucket, "/api/media", { method: "PATCH", body: { id: id1, name: "迎宾牌-最终版" } });
  d = await json(r);
  await chk("重命名：只改元数据，R2 key 不变", () => {
    assert(d.item.name === "迎宾牌-最终版", "名称 " + d.item.name);
    assert(d.item.key === up1.body.item.key, "key 被改了");
  });

  r = await call(db, bucket, "/api/media", { method: "PATCH", body: { id: "nope", name: "x" } });
  await chk("重命名不存在的素材 -> 404", () => assert(r.status === 404, "状态 " + r.status));

  /* ---------- 收藏 / 点赞（原「美好时光」的能力） ---------- */
  r = await call(db, bucket, "/api/media", {
    method: "PATCH", body: { id: id1, fav: true, likes: ["主人家", "伴娘"] },
  });
  d = await json(r);
  await chk("收藏与点赞落库", () => {
    assert(d.item.fav === true, "fav 未保存");
    assert(d.item.likes.length === 2, "likes " + JSON.stringify(d.item.likes));
  });

  r = await call(db, bucket, "/api/media?fav=1");
  d = await json(r);
  await chk("只看收藏的筛选", () => {
    assert(d.items.length === 1 && d.items[0].id === id1, "命中 " + d.items.length);
  });

  r = await call(db, bucket, "/api/media/stats");
  d = await json(r);
  await chk("统计里带收藏数", () => assert(d.fav === 1, "fav " + d.fav));

  r = await call(db, bucket, "/api/media", {
    method: "PATCH", body: { id: id1, likes: new Array(80).fill("x".repeat(40)) },
  });
  d = await json(r);
  await chk("点赞人姓名限长限量（防被当文本仓库）", () => {
    assert(d.item.likes.length === 50, "条数 " + d.item.likes.length);
    assert(d.item.likes[0].length === 24, "长度 " + d.item.likes[0].length);
  });

  /* ---------- 分组 ---------- */
  r = await call(db, bucket, "/api/media/groups", { method: "POST", body: { name: "迎宾区" } });
  d = await json(r);
  const gid = d.group && d.group.id;
  await chk("新建分组", () => assert(r.status === 200 && gid, JSON.stringify(d)));

  r = await call(db, bucket, "/api/media/groups", { method: "POST", body: { name: "迎宾区" } });
  await chk("同名分组被拒（409）", () => assert(r.status === 409, "状态 " + r.status));

  r = await call(db, bucket, "/api/media", { method: "PATCH", body: { id: id1, groupId: gid } });
  d = await json(r);
  await chk("移动到分组", () => assert(d.item.groupId === gid, "groupId " + d.item.groupId));

  r = await call(db, bucket, "/api/media?group=" + gid);
  d = await json(r);
  await chk("按分组筛选", () => assert(d.items.length === 1 && d.items[0].id === id1, "条数 " + d.items.length));

  r = await call(db, bucket, "/api/media?group=none");
  d = await json(r);
  await chk("「未分组」筛选", () => assert(d.items.length === 2, "条数 " + d.items.length));

  /* ---------- 排序 ---------- */
  const ids = [up2.body.item.id, up3.body.item.id];
  r = await call(db, bucket, "/api/media/reorder", { method: "POST", body: { ids: [ids[1], ids[0]] } });
  d = await json(r);
  const ordered = await json(await call(db, bucket, "/api/media?group=none"));
  await chk("拖拽排序：sort 按传入顺序落库", () => {
    assert(d.count === 2, "count " + d.count);
    assert(ordered.items[0].id === ids[1], "第一项应为后传入的: " + ordered.items[0].id);
    assert(ordered.items[1].id === ids[0], "第二项不对");
  });

  /* ---------- F-05 / F-08 / S-05 边界校验 ---------- */
  r = await call(db, bucket, "/api/media/reorder", { method: "POST", body: { ids: ["ghost-id", ids[1]] } });
  d = await json(r);
  await chk("拖拽排序：不存在的 id 被忽略并如实返回数量", () => {
    assert(r.status === 200, "状态 " + r.status);
    assert(d.count === 1 && d.missing === 1, JSON.stringify(d));
  });
  const badUp = await upload(db, bucket, "ghost-group.jpg", { groupId: "no-such-group" });
  await chk("上传：指向不存在的分组返回 404（与 PATCH 一致）", () => assert(badUp.res.status === 404, "状态 " + badUp.res.status));

  /* ---------- 分组统计与封面 ---------- */
  r = await call(db, bucket, "/api/media/groups");
  d = await json(r);
  await chk("分组列表：带数量与封面", () => {
    const g = d.groups[0];
    assert(g && g.count === 1, "count " + (g && g.count));
    assert(g.coverUrl && g.coverUrl.indexOf("/invite/uploads/") === 0, "封面 " + g.coverUrl);
    assert(d.ungrouped === 2, "未分组 " + d.ungrouped);
    assert(d.total === 3, "total " + d.total);
  });

  r = await call(db, bucket, "/api/media/groups", { method: "PATCH", body: { id: gid, name: "迎宾区（改）" } });
  await chk("重命名分组", async () => {
    assert(r.status === 200, "状态 " + r.status);
    const gs = await json(await call(db, bucket, "/api/media/groups"));
    assert(gs.groups[0].name === "迎宾区（改）", "名称 " + gs.groups[0].name);
  });

  /* ---------- 可见性 + 签名直出 ---------- */
  r = await call(db, bucket, "/api/media", { method: "PATCH", body: { id: id1, visibility: "private" } });
  d = await json(r);
  await chk("设为私密后返回签名地址", () => {
    assert(d.item.visibility === "private", "可见性 " + d.item.visibility);
    assert(d.item.url.indexOf("/api/media/file/") === 0, "地址 " + d.item.url);
    assert(d.item.url.indexOf("&s=") > 0, "缺少签名");
  });

  await chk("设为私密后对象搬到 p/ 前缀，原公开地址不再可用", () => {
    assert(String(d.item.key).indexOf("p/") === 0, "key " + d.item.key);
    assert(!bucket._store.has(up1.body.item.key), "旧的公开对象未删除");
    assert(bucket._store.has(d.item.key), "私密对象不存在");
  });

  const pubTry = await inviteOn({
    request: new Request("https://x.com/invite/uploads/" + d.item.key),
    env: env(db, bucket),
    params: { path: ["uploads"].concat(String(d.item.key).split("/")) },
  });
  await chk("公开路由对 p/ 前缀直接 404（私密不是只藏地址）", () => {
    assert(pubTry.status === 404, "状态 " + pubTry.status);
  });

  const privUrl = d.item.url;
  const okFile = await apiOn({
    request: new Request("https://x.com" + privUrl),
    env: env(db, bucket),
    params: { path: privUrl.split("?")[0].replace("/api/", "").split("/") },
  });
  await chk("私密素材凭签名可取到文件", async () => {
    assert(okFile.status === 200, "状态 " + okFile.status);
    assert((okFile.headers.get("content-security-policy") || "").indexOf("sandbox") >= 0, "缺少 CSP");
  });

  const badSig = await apiOn({
    request: new Request("https://x.com" + privUrl.replace(/s=[0-9a-f]+/, "s=deadbeef")),
    env: env(db, bucket),
    params: { path: privUrl.split("?")[0].replace("/api/", "").split("/") },
  });
  await chk("私密素材签名错误 -> 403", () => assert(badSig.status === 403, "状态 " + badSig.status));

  r = await call(db, bucket, "/api/media", { method: "PATCH", body: { id: id1, visibility: "public" } });
  d = await json(r);
  await chk("切回公开后对象搬回 u/", () => {
    assert(String(d.item.key).indexOf("u/") === 0, "key " + d.item.key);
    assert(bucket._store.has(d.item.key), "公开对象不存在");
  });

  /* ---------- 两阶段搬迁：写库失败 → 回滚新副本，旧对象仍可用（C-01 残留窗口） ---------- */
  const rowBefore = db._raw.prepare("SELECT r2key, visibility, thumb_key FROM media WHERE id = ?").get(id1);
  const oldKeyBefore = rowBefore.r2key;
  const expectNewKey = "p/" + oldKeyBefore.slice(2);
  let failOnce = true;
  const flakyDb = {
    prepare(sql) {
      const st = db.prepare(sql);
      if (/^UPDATE media SET /.test(sql)) {
        const origRun = st.run.bind(st);
        st.run = async function () {
          if (failOnce) { failOnce = false; throw new Error("simulated db failure"); }
          return origRun();
        };
      }
      return st;
    },
    batch: (s) => db.batch(s),
  };
  const flakyRes = await call(flakyDb, bucket, "/api/media", { method: "PATCH", body: { id: id1, visibility: "private" } });
  await chk("切换可见性时写库失败 -> 500，且原对象与新副本状态一致（不留悬空 key）", () => {
    assert(flakyRes.status === 500, "状态 " + flakyRes.status);
    const after = db._raw.prepare("SELECT r2key, visibility FROM media WHERE id = ?").get(id1);
    assert(after.r2key === oldKeyBefore && after.visibility === "public", "DB 被改动了: " + JSON.stringify(after));
    assert(bucket._store.has(oldKeyBefore), "旧对象被提前删除（会造成 404）");
    assert(!bucket._store.has(expectNewKey), "失败后新副本未清理");
  });
  const retryPriv = await call(db, bucket, "/api/media", { method: "PATCH", body: { id: id1, visibility: "private" } });
  const retryPrivBody = await json(retryPriv);
  await chk("失败后重试可正常切换，旧 key 在新状态下被清掉", () => {
    assert(retryPriv.status === 200 && bucket._store.has(expectNewKey), "重试未成功");
    assert(!bucket._store.has(oldKeyBefore), "旧 key 在 DB 更新成功后仍未删除");
    assert(retryPrivBody.item && retryPrivBody.item.key === expectNewKey, "返回 key 不对");
  });
  await call(db, bucket, "/api/media", { method: "PATCH", body: { id: id1, visibility: "public" } });

  /* ---------- 统计 ---------- */
  r = await call(db, bucket, "/api/media/stats");
  d = await json(r);
  await chk("存储统计按类型汇总", () => {
    assert(d.total === 3, "total " + d.total);
    assert(d.bytes > 0, "bytes " + d.bytes);
    assert(d.byKind.image && d.byKind.image.count === 1, JSON.stringify(d.byKind));
  });

  /* ---------- 删除 ---------- */
  r = await call(db, bucket, "/api/media?id=" + ids[0], { method: "DELETE" });
  d = await json(r);
  const publicKey = up2.body.item.key;
  const trashKey = "x/" + publicKey.slice(2);
  await chk("删除进回收站：对象搬到 x/，公开地址立即失效", () => {
    assert(d.deleted === 1 && d.hard === false, JSON.stringify(d));
    assert(bucket._store.has(trashKey), "对象未搬到 x/");
    assert(!bucket._store.has(publicKey), "旧公开地址仍可取到");
  });

  const pubTrash = await inviteOn({
    request: new Request("https://x.com/invite/uploads/" + trashKey),
    env: env(db, bucket),
    params: { path: ["uploads"].concat(trashKey.split("/")) },
  });
  await chk("公开路由对回收站对象返回 404", () => assert(pubTrash.status === 404, "状态 " + pubTrash.status));

  const trash1 = await json(await call(db, bucket, "/api/media?trash=1"));
  await chk("回收站能查到刚删的素材", () => {
    assert(trash1.items.some((x) => x.id === ids[0]), "回收站里没有");
    assert(trash1.items[0].deletedAt > 0, "缺少 deletedAt");
  });

  r = await call(db, bucket, "/api/media/restore", { method: "POST", body: { ids: [ids[0]] } });
  d = await json(r);
  const back = await json(await call(db, bucket, "/api/media?group=none"));
  await chk("恢复后搬回公开前缀并重新出现", () => {
    assert(d.restored === 1, "restored " + d.restored);
    assert(back.items.some((x) => x.id === ids[0]), "恢复后列表里没有");
    assert(bucket._store.has(publicKey), "对象未搬回 u/");
    assert(!bucket._store.has(trashKey), "x/ 里还留着副本");
  });

  r = await call(db, bucket, "/api/media?id=" + ids[0] + "&hard=1", { method: "DELETE" });
  d = await json(r);
  await chk("永久删除才真正清掉 R2", () => {
    assert(d.deleted === 1, "deleted " + d.deleted);
    assert(!bucket._store.has(up2.body.item.key), "R2 对象未删");
  });

  r = await call(db, bucket, "/api/media?ids=" + [ids[1], id1].join(","), { method: "DELETE" });
  d = await json(r);
  await chk("批量删除（进回收站）", () => assert(d.deleted === 2, "deleted " + d.deleted));

  const left = await json(await call(db, bucket, "/api/media"));
  await chk("列表里不再有已删除项", () => assert(left.total === 0, "total " + left.total));

  const trash2 = await json(await call(db, bucket, "/api/media?trash=1"));
  const pg = await json(await call(db, bucket, "/api/media/purge", { method: "POST", body: { all: true } }));
  await chk("清空回收站会彻底删除", () => {
    assert(trash2.total >= 2, "trash total " + trash2.total);
    assert(pg.purged === trash2.total, "purged " + pg.purged + " / trash " + trash2.total);
  });

  /* ---------- 删除分组不删素材 ---------- */
  const up4 = await upload(db, bucket, "桌卡.png");
  const g2 = (await json(await call(db, bucket, "/api/media/groups", { method: "POST", body: { name: "桌卡" } }))).group.id;
  await call(db, bucket, "/api/media", { method: "PATCH", body: { id: up4.body.item.id, groupId: g2 } });
  r = await call(db, bucket, "/api/media/groups?id=" + g2, { method: "DELETE" });
  d = await json(r);
  const after = await json(await call(db, bucket, "/api/media?group=none"));
  await chk("删除分组只解绑，不删素材", () => {
    assert(d.moved === 1, "moved " + d.moved);
    assert(after.items.length === 1 && after.items[0].id === up4.body.item.id, "素材丢了");
    assert(bucket._store.has(up4.body.item.key), "R2 对象被误删");
  });

  /* ---------- 导入历史素材 ---------- */
  await bucket.put("u/2401/legacy0001.jpg", Buffer.from("xx"), {
    httpMetadata: { contentType: "image/jpeg" },
    customMetadata: { name: "老照片.jpg" },
  });
  r = await call(db, bucket, "/api/media/import", { method: "POST", body: {} });
  d = await json(r);
  await chk("导入：把 R2 里没有元数据的对象补进媒体库", () => {
    assert(r.status === 200, "状态 " + r.status);
    assert(d.added === 1, "added " + d.added);
  });
  const imported = await json(await call(db, bucket, "/api/media?q=" + encodeURIComponent("老照片")));
  await chk("导入后可按名称检索到", () => {
    assert(imported.items.length === 1, "命中 " + imported.items.length);
    assert(imported.items[0].visibility === "public", "导入项应为公开");
  });
  const again = await json(await call(db, bucket, "/api/media/import", { method: "POST", body: {} }));
  await chk("重复导入不产生重复记录（缩略图不被当成独立素材）", () => assert(again.added === 0, "added " + again.added));

  /* p/ 里的私密对象也要能导入，并标成 private */
  await bucket.put("p/2401/secret0001.jpg", Buffer.from("yy"), {
    httpMetadata: { contentType: "image/jpeg" }, customMetadata: { name: "私密照.jpg" },
  });
  const imp2 = await json(await call(db, bucket, "/api/media/import", { method: "POST", body: {} }));
  const sec = await json(await call(db, bucket, "/api/media?q=" + encodeURIComponent("私密照")));
  await chk("导入会扫描 p/ 并标记为私密", () => {
    assert(imp2.added === 1, "added " + imp2.added);
    assert(sec.items.length === 1 && sec.items[0].visibility === "private", "可见性 " + JSON.stringify(sec.items[0] && sec.items[0].visibility));
    assert(sec.items[0].url.indexOf("/api/media/file/") === 0, "私密素材不该给公开地址");
  });

  /* 历史遗留：可见性 private 但 key 还在 u/ —— 导入时自动搬到 p/ */
  await bucket.put("u/2401/legacypriv.jpg", Buffer.from("zz"), { httpMetadata: { contentType: "image/jpeg" } });
  await db.prepare(
    "INSERT INTO media (id, r2key, name, kind, mime, size, sort, visibility, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)"
  ).bind("legacypriv", "u/2401/legacypriv.jpg", "旧私密", "image", "image/jpeg", 8, 0, "private", Date.now(), Date.now()).run();
  const imp3 = await json(await call(db, bucket, "/api/media/import", { method: "POST", body: {} }));
  const row = await db.prepare("SELECT r2key FROM media WHERE id = 'legacypriv'").first();
  await chk("导入会修正「私密但仍存 u/」的历史记录", () => {
    assert(imp3.fixed >= 1, "fixed " + imp3.fixed);
    assert(String(row.r2key).indexOf("p/") === 0, "r2key " + row.r2key);
    assert(!bucket._store.has("u/2401/legacypriv.jpg"), "旧公开对象未删除");
    assert(bucket._store.has(row.r2key), "新私密对象不存在");
  });

  /* ---------- 内容去重 ---------- */
  const SHA = "a".repeat(64);
  const dup1 = await upload(db, bucket, "同一张.jpg", { sha: SHA });
  const dup2 = await upload(db, bucket, "同一张副本.jpg", { sha: SHA });
  await chk("同一张图重复上传只入库一次", () => {
    assert(dup1.body.duplicate !== true, "首次不应判重");
    assert(dup2.body.duplicate === true, "第二次应判重");
    assert(dup2.body.item.id === dup1.body.item.id, "应返回已有记录");
  });
  const dupCount = await json(await call(db, bucket, "/api/media?q=" + encodeURIComponent("同一张")));
  await chk("重复上传没有产生第二条记录", () => assert(dupCount.total === 1, "total " + dupCount.total));

  /* ---------- 宾客上传 + 审核 ---------- */
  const guestGroup = (await json(await call(db, bucket, "/api/media/groups", { method: "POST", body: { name: "宾客上传" } }))).group.id;
  await db.prepare("INSERT INTO invite_config (key, value, updated_at) VALUES ('inviteConfig', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .bind(JSON.stringify({ guestUpload: true, guestModerate: true, guestGroupId: guestGroup }), Date.now()).run();

  let gcfg = await json(await apiOn({ request: new Request("https://x.com/api/media/guest-config"), env: env(db, bucket), params: { path: ["media", "guest-config"] } }));
  await chk("宾客上传配置可匿名读取", () => {
    assert(gcfg.enabled === true && gcfg.moderate === true, JSON.stringify(gcfg));
    assert(gcfg.groupId === guestGroup, "分组 " + gcfg.groupId);
  });

  function guestForm(name, opts) {
    const fd = new FormData();
    fd.append("file", fileOf(name, 64, (opts && opts.type) || "image/jpeg"));
    fd.append("name", (opts && opts.who) || "小林");
    if (opts && opts.sha) fd.append("sha256", opts.sha);
    if (opts && opts.device) fd.append("device", opts.device);
    return fd;
  }
  r = await call(db, bucket, "/api/media/guest", { method: "POST", body: guestForm("g1.jpg"), form: true, noAuth: true });
  d = await json(r);
  await chk("宾客上传落到待审核", () => {
    assert(r.status === 200, JSON.stringify(d));
    assert(d.pending === true, "应进入待审核");
  });

  const gidPending = d.id;
  await chk("来源标记：宾客上传记 source=guest、管理员上传记 source=admin", () => {
    const gs = db._raw.prepare("SELECT source FROM media WHERE id = ?").get(gidPending);
    assert(gs && gs.source === "guest", "宾客上传 source " + (gs && gs.source));
    const as = db._raw.prepare("SELECT source FROM media ORDER BY created_at ASC LIMIT 1").get();
    assert(as && as.source === "admin", "管理员上传 source " + (as && as.source));
  });
  let gl = await json(await call(db, bucket, "/api/media?group=" + guestGroup));
  await chk("待审核的照片不出现在普通列表", () => assert(gl.total === 0, "total " + gl.total));

  gl = await json(await call(db, bucket, "/api/media?status=pending"));
  await chk("待审核列表能查到，并带上传者", () => {
    assert(gl.total === 1 && gl.items[0].id === gidPending, "total " + gl.total);
    assert(gl.items[0].uploader === "小林", "uploader " + gl.items[0].uploader);
    assert(gl.items[0].status === "pending", "status");
  });

  await call(db, bucket, "/api/media", { method: "PATCH", body: { id: gidPending, status: "approved" } });
  gl = await json(await call(db, bucket, "/api/media?group=" + guestGroup));
  await chk("审核通过后进入正常列表", () => assert(gl.total === 1, "total " + gl.total));

  const guestStats = await json(await call(db, bucket, "/api/media/stats"));
  await chk("统计里包含回收站与待审核计数", () => {
    assert(typeof guestStats.trash === "number" && typeof guestStats.pending === "number", JSON.stringify(guestStats));
  });

  /* ---------- 防滥用：设备配额 / 拉黑 ---------- */
  await db.prepare("UPDATE invite_config SET value = ? WHERE key = 'inviteConfig'")
    .bind(JSON.stringify({ guestUpload: true, guestModerate: false, guestDeviceCap: 2, guestDailyCap: 100 })).run();

  let capHit = 0;
  for (let i = 0; i < 3; i++) {
    const rr = await call(db, bucket, "/api/media/guest", {
      method: "POST", form: true, noAuth: true,
      body: guestForm("cap" + i + ".jpg", { who: "小王", device: "dev-AAA" }),
    });
    if (rr.status === 429) capHit++;
  }
  await chk("同一设备超过每日配额后返回 429", () => assert(capHit >= 1, "没有触发配额"));

  const otherDev = await call(db, bucket, "/api/media/guest", {
    method: "POST", form: true, noAuth: true,
    body: guestForm("other.jpg", { who: "小李", device: "dev-BBB" }),
  });
  await chk("换一台设备不受影响", () => assert(otherDev.status === 200, "状态 " + otherDev.status));

  const otherBody = await json(otherDev);
  r = await call(db, bucket, "/api/media/block", { method: "POST", body: { ids: [otherBody.id] } });
  d = await json(r);
  await chk("拉黑上传者设备", () => assert(d.blocked === 1, "blocked " + d.blocked));

  const blockedTry = await call(db, bucket, "/api/media/guest", {
    method: "POST", form: true, noAuth: true,
    body: guestForm("after-block.jpg", { who: "小李", device: "dev-BBB" }),
  });
  await chk("被拉黑的设备上传返回 403", () => assert(blockedTry.status === 403, "状态 " + blockedTry.status));

  const blocks = await json(await call(db, bucket, "/api/media/blocks"));
  await chk("黑名单列表可读", () => assert(blocks.items.length === 1, "items " + blocks.items.length));

  await call(db, bucket, "/api/media/unblock", { method: "POST", body: { tokens: blocks.items.map((x) => x.token) } });
  const freeTry = await call(db, bucket, "/api/media/guest", {
    method: "POST", form: true, noAuth: true,
    body: guestForm("after-unblock.jpg", { who: "小李", device: "dev-BBB" }),
  });
  await chk("解除拉黑后可继续上传", () => assert(freeTry.status === 200, "状态 " + freeTry.status));

  /* ---------- C-05：配额校验与入库单语句原子化（并发占满窗口） ---------- */
  const guestCountNow = db._raw.prepare("SELECT COUNT(*) AS c FROM media WHERE source = 'guest'").get().c;
  await db.prepare("UPDATE invite_config SET value = ? WHERE key = 'inviteConfig'")
    .bind(JSON.stringify({ guestUpload: true, guestModerate: false, guestDeviceCap: 100, guestDailyCap: guestCountNow + 1 })).run();
  let raceFilled = false;
  const raceDb = {
    prepare(sql) {
      const st = db.prepare(sql);
      if (!raceFilled && /INSERT INTO media/.test(sql) && /source = 'guest'/.test(sql)) {
        const origRun = st.run.bind(st);
        st.run = async function () {
          if (!raceFilled) {
            raceFilled = true;
            /* 模拟并发请求在「预算检查通过之后、本单 INSERT 执行之前」把当天名额占满 */
            db._raw.prepare(
              "INSERT INTO media (id, r2key, name, kind, mime, size, sort, visibility, status, uploader, source, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)"
            ).run("racefiller", "u/2612/race.jpg", "抢位", "image", "image/jpeg", 1, 0, "public", "approved", "宾客", "guest", Date.now(), Date.now());
          }
          return origRun();
        };
      }
      return st;
    },
    batch: (s) => db.batch(s),
  };
  const bucketSizeBefore = bucket._store.size;
  const raceTry = await call(raceDb, bucket, "/api/media/guest", {
    method: "POST", form: true, noAuth: true,
    body: guestForm("race.jpg", { who: "竞态", device: "dev-RACE" }),
  });
  await chk("配额在写入瞬间被并发占满：条件插入拒绝（429）且不残留对象/记录", () => {
    assert(raceFilled, "未触发竞态注入");
    assert(raceTry.status === 429, "状态 " + raceTry.status);
    const guestNow = db._raw.prepare("SELECT COUNT(*) AS c FROM media WHERE source = 'guest'").get().c;
    assert(guestNow === guestCountNow + 1, "多写了记录: " + guestNow + " vs " + (guestCountNow + 1));
    assert(bucket._store.size === bucketSizeBefore, "R2 残留了新对象");
  });
  await db.prepare("UPDATE invite_config SET value = ? WHERE key = 'inviteConfig'")
    .bind(JSON.stringify({ guestUpload: true, guestModerate: false, guestDeviceCap: 30, guestDailyCap: 200 })).run();

  /* ---------- 备份到 R2 ---------- */
  r = await call(db, bucket, "/api/backup", { method: "POST", body: {} });
  d = await json(r);
  await chk("备份：导出到 R2 且不含密码哈希", () => {
    assert(r.status === 200, JSON.stringify(d));
    assert(String(d.key).indexOf("b/backup-") === 0, "key " + d.key);
    assert(bucket._store.has(d.key), "R2 里没有备份文件");
    const raw = bucket._store.get(d.key).body.toString("utf8");
    assert(raw.indexOf("salt") < 0 && raw.indexOf("hash") < 0, "备份里出现了密码字段");
    assert(raw.indexOf("records") >= 0 && raw.indexOf("media") >= 0, "缺少业务表");
  });

  const bkList = await json(await call(db, bucket, "/api/backup"));
  await chk("备份列表可读", () => assert(bkList.items.length === 1, "items " + bkList.items.length));

  const bkBad = await call(db, bucket, "/api/backup/download?key=" + encodeURIComponent("b/../etc/passwd"));
  await chk("备份下载：路径穿越/非规范 key 返回 400", () => assert(bkBad.status === 400, "状态 " + bkBad.status));
  const bkGood = await call(db, bucket, "/api/backup/download?key=" + encodeURIComponent(d.key));
  await chk("备份下载：规范备份 key 可下载", () => assert(bkGood.status === 200, "状态 " + bkGood.status));

  const bkPublic = await inviteOn({
    request: new Request("https://x.com/invite/uploads/" + d.key),
    env: env(db, bucket),
    params: { path: ["uploads"].concat(String(d.key).split("/")) },
  });
  await chk("备份文件不能通过公开路由下载", () => assert(bkPublic.status === 404, "状态 " + bkPublic.status));

  /* 关闭开关后拒绝上传 */
  await db.prepare("UPDATE invite_config SET value = ? WHERE key = 'inviteConfig'")
    .bind(JSON.stringify({ guestUpload: false })).run();
  r = await call(db, bucket, "/api/media/guest", { method: "POST", body: guestForm("g2.jpg"), form: true, noAuth: true });
  await chk("关闭宾客上传后接口拒绝", () => assert(r.status === 403, "状态 " + r.status));

  /* ---------- 孤儿对象清理 ---------- */
  await bucket.put("u/2401/orphan.jpg", Buffer.from("ooo"), { httpMetadata: { contentType: "image/jpeg" } });
  bucket._store.get("u/2401/orphan.jpg").uploaded = new Date(Date.now() - 3 * 864e5);
  await bucket.put("u/2401/fresh.jpg", Buffer.from("fff"), { httpMetadata: { contentType: "image/jpeg" } });
  await bucket.put("u/2401/keep.jpg", Buffer.from("kkk"), { httpMetadata: { contentType: "image/jpeg" } });
  bucket._store.get("u/2401/keep.jpg").uploaded = new Date(Date.now() - 3 * 864e5);
  await db.prepare(
    "INSERT INTO media (id, r2key, name, kind, mime, size, sort, visibility, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)"
  ).bind("keepme", "u/2401/keep.jpg", "在用的", "image", "image/jpeg", 3, 0, "public", "approved", Date.now(), Date.now()).run();

  const dry = await json(await call(db, bucket, "/api/media/sweep", { method: "POST", body: { dry: true } }));
  await chk("孤儿扫描：只列出没被引用的老对象", () => {
    assert(dry.scanned >= 1, "scanned " + dry.scanned);
    assert(dry.sample.indexOf("u/2401/orphan.jpg") >= 0, "未命中孤儿: " + JSON.stringify(dry.sample));
    assert(dry.sample.indexOf("u/2401/keep.jpg") < 0, "不该列出在用的对象");
    assert(dry.sample.indexOf("u/2401/fresh.jpg") < 0, "24 小时内新上传的要留宽限");
    assert(dry.removed === 0, "dry 模式不该删");
  });

  const sw = await json(await call(db, bucket, "/api/media/sweep", { method: "POST", body: {} }));
  await chk("孤儿清理：删除孤儿，保留在用与新上传", () => {
    assert(sw.removed >= 1, "removed " + sw.removed);
    assert(!bucket._store.has("u/2401/orphan.jpg"), "孤儿未删");
    assert(bucket._store.has("u/2401/keep.jpg"), "在用的被误删");
    assert(bucket._store.has("u/2401/fresh.jpg"), "新上传的被误删");
  });

  /* ---------- 参数与边界 ---------- */
  r = await call(db, bucket, "/api/media", { method: "PATCH", body: { id: up4.body.item.id, groupId: "ghost" } });
  await chk("移动到不存在的分组 -> 404", () => assert(r.status === 404, "状态 " + r.status));

  r = await call(db, bucket, "/api/media?id=ghost", { method: "DELETE" });
  d = await json(r);
  await chk("删除不存在的 id 不报错但不计入", () => assert(r.status === 200 && d.deleted === 0, JSON.stringify(d)));

  r = await call(db, bucket, "/api/media/reorder", { method: "POST", body: { ids: [] } });
  await chk("空排序请求被拒", () => assert(r.status === 400, "状态 " + r.status));

  console.log("\n结果：通过 " + pass + " / 失败 " + fail);
  process.exit(fail ? 1 : 0);
})();
