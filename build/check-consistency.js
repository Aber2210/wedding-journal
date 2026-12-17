/* 一致性检查（M-05 / A-03）：
   1) 业务表清单四处同源：前端 TABLE_KEYS、FIELDS、服务端 TABLES，且业务表都落 records；
      schema.sql 必须含 records 以及 API 依赖的全部固定表；
   2) 独立站生成器的模块复制清单必须覆盖 _invite.js / _admin.js / 邀请路由的全部本地依赖；
   3) 独立站路由的 import 替换规则必须仍命中（避免主站改了路由形态后生成器静默失效）。
   运行：npm run lint（或 node build/check-consistency.js） */
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
let bad = 0;
function fail(msg) { bad++; console.log("FAIL " + msg); }
function okMsg(msg) { console.log("OK   " + msg); }
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), "utf-8"); }

/* ---------- 1. 业务表清单 ----------
   TABLES 已随 M-01 拆分迁到 functions/_api_core.js；旧路径作兼容回退。 */
const apiCoreSrc = fs.existsSync(path.join(ROOT, "functions", "_api_core.js"))
  ? read("functions/_api_core.js") : read("functions/api/[[path]].js");
const htmlSrc = read("public/index.html");
const schemaSrc = read("schema.sql");

const mT = /const TABLES = \[([^\]]*)\]/.exec(apiCoreSrc);
if (!mT) fail("未在 functions/_api_core.js 找到 TABLES 数组");
const serverTables = mT ? (mT[1].match(/'([^']+)'/g) || []).map((s) => s.slice(1, -1)).sort() : [];

const mK = /var TABLE_KEYS = \{([\s\S]*?)\};/.exec(htmlSrc);
if (!mK) fail("未在 public/index.html 找到 TABLE_KEYS 对象");
const frontKeys = mK ? [...mK[1].matchAll(/(\w+)\s*:/g)].map((m) => m[1]).sort() : [];

const mF = /var FIELDS = (\{[\s\S]*?\n\});/.exec(htmlSrc);
if (!mF) fail("未在 public/index.html 找到 FIELDS 对象");
let frontFields = [];
if (mF) {
  try {
    /* FIELDS 是纯字面量对象；在隔离作用域求值只取顶层 key */
    frontFields = Object.keys(new Function("return (" + mF[1] + ");")()).sort();
  } catch (e) { fail("FIELDS 字面量解析失败：" + e.message); }
}

function sameSet(a, b) { return a.length === b.length && a.every((x, i) => x === b[i]); }
if (serverTables.length) {
  if (!sameSet(serverTables, frontKeys)) fail("服务端 TABLES 与前端 TABLE_KEYS 不一致：\n  server=" + serverTables.join(",") + "\n  front =" + frontKeys.join(","));
  else okMsg("服务端 TABLES 与前端 TABLE_KEYS 一致（" + serverTables.length + " 张）");
  if (!sameSet(serverTables, frontFields)) fail("服务端 TABLES 与前端 FIELDS 不一致：\n  server=" + serverTables.join(",") + "\n  fields=" + frontFields.join(","));
  else okMsg("服务端 TABLES 与前端 FIELDS 一致（" + frontFields.length + " 张）");
}

const schemaTables = new Set([...schemaSrc.matchAll(/CREATE TABLE IF NOT EXISTS\s+(\w+)/g)].map((m) => m[1]));
const requiredFixed = ["records", "admins", "sessions", "invite_config", "media", "media_groups", "guest_devices", "visits"];
for (const t of requiredFixed) {
  if (!schemaTables.has(t)) fail("schema.sql 缺少固定表：" + t + "（API 依赖）");
}
if (!requiredFixed.some((t) => !schemaTables.has(t))) okMsg("schema.sql 含 records 与全部固定表（" + schemaTables.size + " 张）");
/* 业务表映射检查：records 必须有 tbl 列，业务表名才能落入其中 */
const mRec = /CREATE TABLE IF NOT EXISTS\s+records\s*\(([\s\S]*?)\);/.exec(schemaSrc);
if (!mRec || !/\btbl\b/.test(mRec[1])) fail("schema.sql records 表缺少 tbl 列（业务表无法映射）");
else okMsg("schema.sql records 表含 tbl 列，业务表映射成立");

/* ---------- 2. 独立站模块复制清单 vs 本地依赖 ---------- */
const genSrc = read("build/build-invite-site.js");
const mList = /for \(const f of \[([^\]]*)\]\)/.exec(genSrc);
const genList = mList ? (mList[1].match(/"([^"]+)"/g) || []).map((s) => s.slice(1, -1)) : [];
if (!genList.length) fail("未在 build/build-invite-site.js 找到模块复制清单");

function localDeps(relFile, acc) {
  const src = read(relFile);
  const re = /from\s+['"](\.[^'"]+)['"]/g;
  let m;
  while ((m = re.exec(src))) {
    const dep = path.posix.normalize(path.posix.join(path.posix.dirname(relFile), m[1]));
    if (!acc.has(dep)) { acc.add(dep); localDeps(dep, acc); }
  }
  return acc;
}
const needed = new Set();
localDeps("functions/invite/[[path]].js", needed);
for (const f of ["functions/_invite.js", "functions/_admin.js"]) {
  if (!needed.has(f)) needed.add(f);
  localDeps(f, needed);
}
const neededNames = [...needed].map((p) => path.posix.basename(p)).sort();
const genSet = [...genList].sort();
if (!sameSet(neededNames, genSet)) {
  fail("独立站复制清单与路由/渲染模块的本地依赖不一致：\n  依赖=" + neededNames.join(",") + "\n  清单=" + genSet.join(","));
} else okMsg("独立站模块复制清单覆盖全部本地依赖（" + genList.length + " 个）");

/* ---------- 3. 路由 import 替换规则仍命中 ---------- */
const routeSrc = read("functions/invite/[[path]].js");
if (routeSrc.indexOf("from '../_invite.js'") < 0 || routeSrc.indexOf("from '../_admin.js'") < 0) {
  fail("functions/invite/[[path]].js 的 import 形态已变化，build-invite-site.js 的替换规则需同步更新");
} else okMsg("独立站路由 import 替换规则命中");

/* ---------- 4. 迁移脚本序号与版本表（A-06） ---------- */
const migDir = path.join(ROOT, "migrations");
const migFiles = fs.readdirSync(migDir).filter((f) => f.endsWith(".sql")).sort();
const migNums = migFiles.map((f) => (/^(\d{4})_[a-z0-9_]+\.sql$/.exec(f) || [])[1] || "");
if (migFiles.length && migNums.some((n) => !n)) fail("migrations/ 下存在未按 NNNN_说明.sql 命名的文件：" + migFiles.join(","));
else if (migFiles.length) okMsg("迁移脚本均按四位序号命名（" + migFiles.length + " 个）");
if (migNums.some((n, i) => i > 0 && Number(n) <= Number(migNums[i - 1]))) fail("迁移脚本序号非递增：" + migFiles.join(","));
if (!schemaTables.has("schema_migrations")) fail("schema.sql 缺少 schema_migrations 表");
else okMsg("schema.sql 含 schema_migrations 版本表");

/* ---------- 5. 迁移演练（A-06）：旧库按序执行 0001→0002，新库 schema.sql 一次建全 ---------- */
(function migrationDryRun() {
  let DatabaseSync;
  try { ({ DatabaseSync } = require("node:sqlite")); } catch (e) {
    fail("无法加载 node:sqlite（需 Node ≥22.13，engine 已声明）：" + e.message);
    return;
  }
  try {
    /* 5a. 模拟旧版 media 表（迁移前只有基础列） */
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE media (id TEXT PRIMARY KEY, r2key TEXT NOT NULL UNIQUE, name TEXT NOT NULL, " +
      "group_id TEXT, kind TEXT NOT NULL DEFAULT 'image', mime TEXT, size INTEGER NOT NULL DEFAULT 0, " +
      "sort INTEGER NOT NULL DEFAULT 0, visibility TEXT NOT NULL DEFAULT 'public', " +
      "created_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0);");
    db.exec(schemaMigrationsDdl());
    const sql1 = fs.readFileSync(path.join(migDir, "0001_media_v2.sql"), "utf-8");
    db.exec(sql1);
    db.exec("INSERT INTO media (id, r2key, name, kind, size, device) VALUES ('old1','u/2612/a.jpg','旧照','image',1,NULL);");
    db.exec("INSERT INTO media (id, r2key, name, kind, size, device) VALUES ('old2','u/2612/b.jpg','宾客·小王','image',1,'devhash');");
    const sql2 = fs.readFileSync(path.join(migDir, "0002_media_source.sql"), "utf-8");
    db.exec(sql2);
    const rows = db.prepare("SELECT id, source, fav, status, deleted_at, thumb_key, device FROM media ORDER BY id").all();
    const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
    if (!byId.old1 || byId.old1.source !== "admin" || !byId.old2 || byId.old2.source !== "guest") {
      fail("迁移演练：0002 回填 source 不符合预期（无 device→admin，有 device→guest）：" + JSON.stringify(rows));
    } else if (typeof byId.old1.fav !== "number" || byId.old1.status == null || !("deleted_at" in byId.old1)) {
      fail("迁移演练：0001 新增列缺失：" + JSON.stringify(rows));
    } else {
      db.prepare("INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)").run("0002_media_source", Date.now());
      const rec = db.prepare("SELECT version FROM schema_migrations").all().map((r) => r.version);
      if (rec.indexOf("0002_media_source") < 0) fail("迁移演练：schema_migrations 记录写入失败");
      else okMsg("迁移演练：旧库 0001→0002 执行成功（source 回填 / 新增列 / 版本记录）");
    }
    db.close();

    /* 5b. 新库：schema.sql 一次建全（含最近迁移列与 schema_migrations） */
    const db2 = new DatabaseSync(":memory:");
    db2.exec(schemaSrc);
    const cols = db2.prepare("PRAGMA table_info(media)").all().map((r) => r.name);
    const need = ["fav", "likes", "thumb_key", "status", "uploader", "taken_at", "sha256", "deleted_at", "device", "source"];
    const missing = need.filter((c) => cols.indexOf(c) < 0);
    if (missing.length) fail("schema.sql 的 media 表缺少列：" + missing.join(","));
    else if (!schemaTables.has("schema_migrations")) fail("schema.sql 缺少 schema_migrations");
    else okMsg("迁移演练：新库 schema.sql 一次建全（media 含最新 " + need.length + " 列 + schema_migrations）");
    db2.close();
  } catch (e) {
    fail("迁移演练异常：" + (e && e.message));
  }
})();

function schemaMigrationsDdl() {
  return "CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at INTEGER NOT NULL DEFAULT 0);";
}

console.log("\n一致性检查：失败 " + bad);
process.exit(bad ? 1 : 0);
