/* 打开本地预览 → 用 8888 登录 → 跳到指定路由 → 截图（CDP，视口精确） */
const { spawn } = require("child_process");
const fs = require("fs");
const http = require("http");

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const PORT = 9344;
const URL_ = process.argv[2] || "http://localhost:8080/";
const OUT = process.argv[3] || "D:/Agent/.tmp/app.png";
const ROUTE = process.argv[4] || "#/moments";
const W = Number(process.argv[5] || 1280);
const H = Number(process.argv[6] || 900);

const profile = "D:/Agent/.tmp/edge-app-" + Date.now();
const child = spawn(EDGE, [
  "--headless=new", "--disable-gpu", "--hide-scrollbars",
  "--remote-debugging-port=" + PORT, "--user-data-dir=" + profile, "about:blank",
], { stdio: "ignore" });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function getJson(p) {
  return new Promise((res, rej) => {
    http.get({ host: "127.0.0.1", port: PORT, path: p }, (r) => {
      let d = ""; r.on("data", (c) => (d += c)); r.on("end", () => { try { res(JSON.parse(d)); } catch (e) { rej(e); } });
    }).on("error", rej);
  });
}

(async () => {
  let list = null;
  for (let i = 0; i < 40; i++) {
    try { list = await getJson("/json/list"); if (list && list.length) break; } catch (e) { }
    await sleep(250);
  }
  if (!list) { console.error("CDP 未就绪"); child.kill(); process.exit(1); }
  const page = list.find((t) => t.type === "page") || list[0];
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  let id = 0;
  const waiters = new Map();
  const send = (method, params) => new Promise((res) => {
    const mid = ++id; waiters.set(mid, res);
    ws.send(JSON.stringify({ id: mid, method, params: params || {} }));
  });
  await new Promise((r) => { ws.onopen = r; });
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && waiters.has(m.id)) { waiters.get(m.id)(m.result); waiters.delete(m.id); }
  };
  const evaluate = async (expr) => {
    const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
    return r && r.result ? r.result.value : undefined;
  };

  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: W, height: H, deviceScaleFactor: 1, mobile: W < 700 });
  await send("Page.navigate", { url: URL_ });
  await sleep(2200);

  const hasGate = await evaluate("!!document.getElementById('gateLock') && document.getElementById('gateLock').classList.contains('on')");
  if (hasGate) {
    await evaluate(`(function(){
      var p=document.getElementById('lockPwd'); if(p) p.value='8888';
      var b=document.getElementById('lockBtn'); if(b) b.click();
      return true;
    })()`);
    await sleep(1500);
  }
  await evaluate(`location.hash='${ROUTE}'`);
  await sleep(1800);
  if (process.argv[7]) { await evaluate(process.argv[7]); await sleep(900); }

  const info = await evaluate("JSON.stringify({route:location.hash, cards:document.querySelectorAll('.md-card').length, err:(document.querySelector('.md-empty')||{}).textContent||''})");
  console.log("page", info);

  const shot = await send("Page.captureScreenshot", { format: "png" });
  if (shot && shot.data) {
    fs.writeFileSync(OUT, Buffer.from(shot.data, "base64"));
    console.log("saved", OUT, fs.statSync(OUT).size);
  }
  ws.close(); child.kill(); process.exit(0);
})();
