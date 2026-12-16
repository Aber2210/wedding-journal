/* 打开请柬页，收集控制台异常，并检查 React 是否真的渲染出内容 */
const { spawn } = require("child_process");
const http = require("http");

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const PORT = 9355;
const URL_ = process.argv[2] || "http://localhost:8080/invite/";
const profile = "D:/Agent/.tmp/edge-inv-" + Date.now();
const child = spawn(EDGE, ["--headless=new", "--disable-gpu", "--remote-debugging-port=" + PORT,
  "--user-data-dir=" + profile, "about:blank"], { stdio: "ignore" });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const getJson = (p) => new Promise((res, rej) => {
  http.get({ host: "127.0.0.1", port: PORT, path: p }, (r) => {
    let d = ""; r.on("data", (c) => (d += c)); r.on("end", () => { try { res(JSON.parse(d)); } catch (e) { rej(e); } });
  }).on("error", rej);
});

(async () => {
  let list = null;
  for (let i = 0; i < 40; i++) {
    try { list = await getJson("/json/list"); if (list && list.length) break; } catch (e) { }
    await sleep(250);
  }
  const page = list.find((t) => t.type === "page") || list[0];
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  let id = 0; const waiters = new Map(); const errors = []; const logs = [];
  const send = (m, p) => new Promise((res) => { const i = ++id; waiters.set(i, res); ws.send(JSON.stringify({ id: i, method: m, params: p || {} })); });
  await new Promise((r) => { ws.onopen = r; });
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && waiters.has(m.id)) { waiters.get(m.id)(m.result); waiters.delete(m.id); return; }
    if (m.method === "Runtime.exceptionThrown") {
      const d = m.params.exceptionDetails || {};
      errors.push((d.exception && d.exception.description) || d.text);
    }
    if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") {
      logs.push((m.params.args || []).map((a) => a.value || a.description || "").join(" "));
    }
  };
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Page.navigate", { url: URL_ });
  await sleep(3500);

  const r = await send("Runtime.evaluate", {
    expression: `JSON.stringify({
      rootChildren: (document.getElementById('root')||{}).childElementCount || 0,
      bodyLen: document.body.innerText.length,
      hasFooter: document.body.innerText.indexOf('去标识化') >= 0,
      hasNames: document.body.innerText.indexOf('&') >= 0,
      title: document.title
    })`, returnByValue: true,
  });
  console.log("page", r.result.value);
  console.log("exceptions", errors.length ? errors : "none");
  console.log("console.errors", logs.length ? logs : "none");
  ws.close(); child.kill(); process.exit(0);
})();
