/* 请柬端：相册按分组生成 / 宾客上传入口 / 上传页直出（不需要真实网络） */
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const { loadFunction } = require("./lib/load-fn");
const inviteOn = loadFunction("_invite.js", ["_edge.js", "_gufeng_css.js"], ["onRequest"]).onRequest;

let pass = 0, fail = 0;
async function chk(name, fn) {
  try { await fn(); console.log("OK   " + name); pass++; }
  catch (e) { console.log("FAIL " + name + " -> " + e.message); fail++; }
}
function assert(c, m) { if (!c) throw new Error(m); }

const PAGE = '<!doctype html><html lang="zh-CN"><head><title>t</title>' +
  '<meta name="description" content="d"><meta property="og:title" content="o">' +
  '<meta property="og:description" content="o"><meta property="og:image" content="i">' +
  '</head><body><div id="app">ok</div></body></html>';

function makeDb(cfg, mediaRows) {
  return {
    prepare(sql) {
      let args = [];
      const self = {
        bind(...a) { args = a; return self; },
        async first() {
          if (sql.indexOf("invite_config") >= 0) {
            return cfg ? { value: JSON.stringify(cfg), updated_at: 1 } : null;
          }
          return null;
        },
        async all() {
          if (sql.indexOf("FROM media") >= 0) {
            /* 只返回匹配 group 的行，模拟 WHERE group_id = ? */
            const gid = args[0];
            return { results: (mediaRows || []).filter((r) => !gid || r.group_id === gid || r.group_id === undefined) };
          }
          return { results: [] };
        },
        async run() { return { meta: { changes: 0 } }; },
      };
      return self;
    },
  };
}

function makeEnv(cfg, mediaRows) {
  return {
    DB: makeDb(cfg, mediaRows),
    ADMIN_TOKEN: "admin-token-0123456789",
    ASSETS: {
      async fetch(req) {
        const u = String(req.url || req);
        if (u.indexOf("upload.html") >= 0) {
          return new Response('<html><body>上传页</body></html>', {
            status: 200, headers: { "content-type": "text/html; charset=utf-8" },
          });
        }
        return new Response(PAGE, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
      },
    },
  };
}

async function render(pathname, cfg, rows) {
  const res = await inviteOn({
    request: new Request("https://x.com" + pathname),
    env: makeEnv(cfg, rows),
    params: { path: pathname.replace(/^\/invite\/?/, "").split("/").filter(Boolean) },
  });
  return { res, html: await res.text() };
}

(async function () {
  const rows = [
    { r2key: "u/2601/a.jpg", name: "迎宾区-1", group_id: "g1" },
    { r2key: "u/2601/b.jpg", name: "迎宾区-2", group_id: "g1" },
  ];

  let r = await render("/invite/", { couple: { a: "甲", b: "乙" }, galleryGroupId: "g1" }, rows);
  await chk("相册按分组自动生成（服务端解析）", () => {
    assert(r.res.status === 200, "状态 " + r.res.status);
    assert(r.html.indexOf("/invite/uploads/u/2601/a.jpg") >= 0, "缺少分组图片");
    assert(r.html.indexOf("迎宾区-2") >= 0, "缺少分组图片名称");
  });

  r = await render("/invite/", { couple: { a: "甲", b: "乙" } }, rows);
  await chk("未选分组时不动手动列表", () => {
    assert(r.html.indexOf("/invite/uploads/u/2601/a.jpg") < 0, "不该注入分组图片");
  });

  r = await render("/invite/", { couple: { a: "甲", b: "乙" }, guestUpload: true }, rows);
  await chk("开启宾客上传后请柬出现上传入口", () => {
    assert(r.html.indexOf("wb-guest-up") >= 0, "缺上传入口");
    assert(r.html.indexOf('href="/invite/upload.html"') >= 0, "入口地址不对");
  });

  r = await render("/invite/", { couple: { a: "甲", b: "乙" }, guestUpload: false }, rows);
  await chk("关闭时不出现上传入口", () => {
    assert(r.html.indexOf("wb-guest-up") < 0, "不该出现入口");
  });

  r = await render("/invite/upload.html", { couple: { a: "甲", b: "乙" } }, rows);
  await chk("上传页走静态直出，不被请柬模板覆盖", () => {
    assert(r.res.status === 200, "状态 " + r.res.status);
    assert(r.html.indexOf("上传页") >= 0, "内容不是上传页");
    assert(r.res.headers.get("cache-control") === "no-store", "缺 no-store");
    assert(r.res.headers.get("x-content-type-options") === "nosniff", "缺 nosniff");
  });

  console.log("\n结果：通过 " + pass + " / 失败 " + fail);
  process.exit(fail ? 1 : 0);
})();
