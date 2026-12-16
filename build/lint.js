/* 静态语法检查：所有 .js 走 node --check，并抽取 HTML 内联脚本一起检查。
   运行：npm run lint
   目的：把「少写一个括号 / 在声明前使用变量」这类问题挡在提交前，而不是等部署后 500。 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const SKIP_DIRS = new Set(["node_modules", ".git", ".wrangler", "dist", "invite-site/public"]);
const files = [];

function walk(dir) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name.startsWith(".") && ent.name !== ".") continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (SKIP_DIRS.has(ent.name)) continue;
      walk(full);
    } else if (ent.name.endsWith(".js")) {
      files.push(full);
    }
  }
}

walk(ROOT);

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wb-lint-"));
let bad = 0, checked = 0;

function check(file, source, label) {
  const target = path.join(tmpDir, "c" + checked + ".js");
  fs.writeFileSync(target, source === undefined ? fs.readFileSync(file, "utf8") : source);
  checked++;
  try {
    execFileSync(process.execPath, ["--check", target], { stdio: "pipe" });
  } catch (e) {
    bad++;
    const msg = String(e.stderr || e.message).split("\n").slice(0, 6).join("\n");
    console.log("FAIL " + label + "\n" + msg + "\n");
  }
}

for (const f of files) check(f, undefined, path.relative(ROOT, f));

/* HTML 内联脚本（跳过外链与 type=module 以外的非 JS） */
const htmlDir = path.join(ROOT, "public");
function walkHtml(dir) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) { if (ent.name !== "assets" || true) walkHtml(full); }
    else if (ent.name.endsWith(".html")) {
      const html = fs.readFileSync(full, "utf8");
      const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/g;
      let m, i = 0;
      while ((m = re.exec(html))) {
        const attrs = m[1] || "";
        if (/\bsrc\s*=/.test(attrs)) continue;
        if (/type\s*=\s*["'](?!text\/javascript|module)/.test(attrs)) continue;
        if (!m[2].trim()) continue;
        i++;
        check(null, m[2], path.relative(ROOT, full) + " [inline #" + i + "]");
      }
    }
  }
}
walkHtml(htmlDir);

/* htm 模板里 style 必须是对象：写成 style="..." 会触发 React #62（整页白屏）。
   这条规则救过一次线上事故，别删。 */
const htmFiles = [path.join(ROOT, "public", "invite", "index.html")];
for (const f of htmFiles) {
  if (!fs.existsSync(f)) continue;
  const src = fs.readFileSync(f, "utf8");
  const at = src.indexOf("htm.bind");
  if (at < 0) continue;
  src.slice(at).split("\n").forEach((line, i) => {
    if (/style="[^"]*"/.test(line) && !/^\s*\//.test(line)) {
      bad++;
      console.log("FAIL " + path.relative(ROOT, f) + " htm 模板里的 style 被写成字符串（React #62）：" + line.trim().slice(0, 90));
    }
  });
}

console.log("\n检查 " + checked + " 个脚本，失败 " + bad);
process.exit(bad ? 1 : 0);
