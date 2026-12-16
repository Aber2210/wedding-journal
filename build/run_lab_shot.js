/* 起 lab 静态服务器 + 跑 shot_gufeng2.js 截图（同进程，避免后台进程被回收） */
const http = require("http");
const fs = require("fs");
const path = require("path");
const cp = require("child_process");

const ROOT = path.join(__dirname, "..", "lab");
const server = http.createServer((req, res) => {
  let p;
  try { p = decodeURIComponent(req.url.split("?")[0]); } catch (e) { p = "/"; }
  let f = path.join(ROOT, p === "/" ? "/gufeng-vtext/index.html" : p);
  if (!f.startsWith(ROOT)) { res.writeHead(403); res.end(); return; }
  try { if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, "index.html"); } catch (e) {}
  const mime = { ".html": "text/html", ".woff2": "font/woff2", ".js": "text/javascript",
    ".css": "text/css", ".svg": "image/svg+xml" }[path.extname(f)] || "application/octet-stream";
  if (!fs.existsSync(f)) { res.writeHead(404); res.end("404"); return; }
  const rs = fs.createReadStream(f);
  res.writeHead(200, { "content-type": mime, "cache-control": "no-store" });
  rs.on("error", () => { try { res.writeHead(500); res.end("500"); } catch (e) {} });
  rs.pipe(res);
});
server.listen(8098, () => {
  const child = cp.spawn(process.execPath, [path.join(__dirname, "shot_gufeng2.js")],
    { stdio: "inherit", env: Object.assign({}, process.env, {
      NODE_PATH: "C:\\Users\\Admin\\.workbuddy\\binaries\\node\\workspace\\node_modules" }) });
  child.on("exit", (code) => { server.close(); process.exit(code || 0); });
});
