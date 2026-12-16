/**
 * 组装「独立请柬站点」：一个只含电子请柬的 Cloudflare Pages 项目，
 * 部署后有自己的网址（如 wedding-invite.pages.dev 或 invite.你的域名），
 * 与主站（婚礼记后台）互不影响、共用同一个 D1。
 *
 * 用法：
 *   1. node build/build-invite-site.js          # 生成 invite-site/ 目录
 *   2. cd invite-site
 *   3. npx wrangler pages deploy public --project-name=wedding-invite
 *   4. Cloudflare 控制台 → Pages → wedding-invite → 设置 → 函数绑定：
 *      给新项目加 D1 绑定，绑定名 DB，数据库选【同一个】婚礼记数据库
 *   5. （可选）新项目 → 自定义域 → 绑定 invite.你的域名
 *
 * 注意：invite-site/ 每次由本脚本重新生成，不要手工改里面的文件；
 *       请柬配置仍在主站「请柬设置」里改（两站共读同一份 D1 配置）。
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const SRC_ASSETS = path.join(ROOT, "public", "invite");
const SRC_FUNCTIONS = path.join(ROOT, "functions");
const OUT = path.join(ROOT, "invite-site");

/* 删除失败也不要中断（部分环境对递归删除有拦截/占用），覆盖写入即可 */
function safeRm(p) {
  try { fs.rmSync(p, { recursive: true, force: true }); } catch (e) { /* ignore */ }
}
function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const name of fs.readdirSync(src)) {
    const s = path.join(src, name), d = path.join(dest, name);
    if (fs.statSync(s).isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

/* 1. 静态资源（含 _headers 安全头）：直接铺到邀请函根目录。
   注意：本机环境的 fs.rmSync 被托管为回收站接口，大目录可能超时导致整目录删除失败，
   因此生成器不再先删 invite-site/，只做覆盖写入（目标结构与源一致，重复执行安全）。 */
copyDir(SRC_ASSETS, path.join(OUT, "public"));
if (fs.existsSync(path.join(ROOT, "public", "_headers"))) {
  fs.copyFileSync(path.join(ROOT, "public", "_headers"), path.join(OUT, "public", "_headers"));
}

/* 2. Functions：渲染模块 + 根路由（复制主站路由源码，仅替换 import 相对路径）+ /api 转发 */
const fnDir = path.join(OUT, "functions");
fs.mkdirSync(fnDir, { recursive: true });
for (const f of ["_invite.js", "_admin.js", "_gufeng_css.js", "_edge.js"]) {
  const srcF = path.join(SRC_FUNCTIONS, f);
  if (!fs.existsSync(srcF)) throw new Error("缺少 functions/" + f + "（_invite.js 依赖，独立站必须一并复制）");
  fs.copyFileSync(srcF, path.join(fnDir, f));
}

/* 根路由不再手写第二份实现：直接复制主站 functions/invite/[[path]].js 源码，
   只把相对 import 从 ../ 改成本目录 ./，避免「主站改了、独立站还是旧逻辑」的漂移。
   资源路径由 _invite.js/_admin.js 的 onRequest 按请求是否带 /invite 前缀自动选择。 */
const routeSrcPath = path.join(SRC_FUNCTIONS, "invite", "[[path]].js");
let routeSrc = fs.readFileSync(routeSrcPath, "utf-8");
const beforeRoute = routeSrc;
routeSrc = routeSrc
  .replace("from '../_invite.js'", "from './_invite.js'")
  .replace("from '../_admin.js'", "from './_admin.js'");
if (routeSrc === beforeRoute) {
  throw new Error("独立站路由复制失败：主站 functions/invite/[[path]].js 的 import 形态已变化，请更新生成器替换规则");
}
if (routeSrc.indexOf("../_invite.js") >= 0 || routeSrc.indexOf("../_admin.js") >= 0) {
  throw new Error("独立站路由复制不完整：仍存在上级相对 import");
}
fs.writeFileSync(
  path.join(fnDir, "[[path]].js"),
  "/* 由 build/build-invite-site.js 从 functions/invite/[[path]].js 复制生成，勿手改 */\n" + routeSrc
);

/* /api 转发：请柬页会 POST /api/visit、/api/rsvp，直接转回主站处理（数据落同一个 D1）。
   主站地址用环境变量 MAIN_SITE 覆盖，默认用主项目 pages.dev 域名。 */
fs.mkdirSync(path.join(fnDir, "api"), { recursive: true });
/* 反代源码单一来源：build/api-proxy.js（只放行 visit/rsvp/config 三个公开接口） */
fs.copyFileSync(path.join(__dirname, "api-proxy.js"), path.join(fnDir, "api", "[[path]].js"));

console.log("已生成 invite-site/：");
console.log("  invite-site/public/       请柬静态资源（来自 public/invite）");
console.log("  invite-site/functions/    根路由 + 渲染模块 + /api 转发");
console.log("");
console.log("下一步：");
console.log("  cd invite-site");
console.log("  npx wrangler pages deploy public --project-name=wedding-invite");
console.log("  然后在 Cloudflare 控制台给新项目配 D1 绑定（绑定名 DB，选同一个数据库），");
console.log("  如需自定义 /api 转发目标，加环境变量 MAIN_SITE=https://你的主站域名。");
