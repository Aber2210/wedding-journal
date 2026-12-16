/* 用 CDP 精确设置视口后截图：headless Edge 的 --window-size 与实际视口不一致，
   直接截图会按窗口裁切，看起来像"内容溢出"（实测 390 窗口 → 504 视口）。 */
const { spawn } = require("child_process");
const fs = require("fs");
const http = require("http");

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const PORT = 9333;
const URL_ = process.argv[2];
const OUT = process.argv[3] || "D:/Agent/.tmp/shot.png";
const W = Number(process.argv[4] || 390);
const H = Number(process.argv[5] || 844);

const profile = "D:/Agent/.tmp/edge-cdp-" + Date.now();
const child = spawn(EDGE, [
  "--headless=new", "--disable-gpu", "--hide-scrollbars",
  "--remote-debugging-port=" + PORT, "--user-data-dir=" + profile,
  "about:blank",
], { stdio: "ignore" });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function getJson(path) {
  return new Promise((res, rej) => {
    http.get({ host: "127.0.0.1", port: PORT, path }, (r) => {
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
    const mid = ++id;
    waiters.set(mid, res);
    ws.send(JSON.stringify({ id: mid, method, params: params || {} }));
  });
  await new Promise((r) => { ws.onopen = r; });
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && waiters.has(m.id)) { waiters.get(m.id)(m.result); waiters.delete(m.id); }
  };

  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", {
    width: W, height: H, deviceScaleFactor: 1, mobile: W < 700,
  });
  await send("Page.navigate", { url: URL_ });
  await sleep(2500);
  const metrics = await send("Runtime.evaluate", {
    expression: "JSON.stringify({vw:innerWidth,docW:document.documentElement.scrollWidth})",
    returnByValue: true,
  });
  console.log("metrics", metrics && metrics.result && metrics.result.value);
  const shot = await send("Page.captureScreenshot", { format: "png" });
  if (shot && shot.data) {
    fs.writeFileSync(OUT, Buffer.from(shot.data, "base64"));
    console.log("saved", OUT, fs.statSync(OUT).size, "bytes");
  } else {
    console.log("screenshot failed");
  }
  ws.close(); child.kill(); process.exit(0);
})();
