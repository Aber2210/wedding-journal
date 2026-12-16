/* 宾客上传页：配置开关 / 表单显隐 / 文案（jsdom，不发真实请求） */
const fs = require("fs");
const path = require("path");
const { JSDOM, VirtualConsole } = require("jsdom");

const FILE = path.join(__dirname, "..", "public", "invite", "upload.html");
const html = fs.readFileSync(FILE, "utf-8");

let pass = 0, fail = 0;
async function chk(name, fn) {
  try { await fn(); console.log("OK   " + name); pass++; }
  catch (e) { console.log("FAIL " + name + " -> " + e.message); fail++; }
}
function assert(c, m) { if (!c) throw new Error(m); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function boot(config) {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on("jsdomError", (e) => errors.push(String(e.message || e)));
  const dom = new JSDOM(html, {
    runScripts: "dangerously",
    url: "https://x.com/invite/upload.html",
    virtualConsole: vc,
    beforeParse(win) {
      win.fetch = (url) => Promise.resolve({
        ok: true, status: 200,
        json: () => Promise.resolve(url.indexOf("guest-config") >= 0 ? config : { ok: true }),
      });
      win.URL.createObjectURL = () => "blob:x";
      win.URL.revokeObjectURL = () => { };
    },
  });
  return { dom, win: dom.window, doc: dom.window.document, errors };
}

(async function () {
  const off = boot({ enabled: false, moderate: true, groupId: "", hasCode: false });
  await sleep(60);
  await chk("未开启时说明原因且不显示表单", () => {
    assert(!off.doc.getElementById("form").hidden === false, "");
    assert(off.doc.getElementById("form").hidden === true, "表单不该显示");
    assert(off.doc.getElementById("sub").textContent.indexOf("还没有开启") >= 0,
      "提示: " + off.doc.getElementById("sub").textContent);
  });

  const on = boot({ enabled: true, moderate: true, groupId: "g1", hasCode: true });
  await sleep(60);
  await chk("开启后显示表单并提示需要审核", () => {
    assert(on.doc.getElementById("form").hidden === false, "表单应显示");
    assert(on.doc.getElementById("sub").textContent.indexOf("确认") >= 0,
      "提示: " + on.doc.getElementById("sub").textContent);
  });
  await chk("上传按钮初始禁用", () => {
    assert(on.doc.getElementById("send").disabled === true, "未选图时不该可点");
  });
  await chk("未选文件时不发请求", () => {
    assert(on.errors.length === 0, on.errors.join(" | "));
  });

  const direct = boot({ enabled: true, moderate: false, groupId: "", hasCode: false });
  await sleep(60);
  await chk("关闭审核时提示直接展示", () => {
    assert(direct.doc.getElementById("sub").textContent.indexOf("立即") >= 0,
      "提示: " + direct.doc.getElementById("sub").textContent);
  });

  console.log("\n结果：通过 " + pass + " / 失败 " + fail);
  process.exit(fail ? 1 : 0);
})();
