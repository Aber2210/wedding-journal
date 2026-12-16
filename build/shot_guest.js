/* 验证来宾名单改版 + 座位表改版 */
const path = require("path");
const fs = require("fs");
const { chromium } = require("playwright-core");

const OUT = path.join(__dirname, "shots");
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";

(async function () {
  if (!fs.existsSync(OUT)) fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ executablePath: EDGE, headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 940 } });
  const errs = [];
  page.on("pageerror", (e) => errs.push(String(e.message)));

  await page.goto("http://localhost:8080/", { waitUntil: "load" });
  await page.waitForTimeout(800);
  await page.fill("#lockPwd", "8888");
  await page.click("#lockBtn");
  await page.waitForTimeout(900);

  /* 1. 列式名单（图1 结构） */
  await page.evaluate(() => { location.hash = "#/prep/guest"; window.dispatchEvent(new Event("hashchange")); });
  await page.waitForTimeout(700);
  const grp = await page.evaluate(() => {
    const t = [...document.querySelectorAll("#glistWrap .sec-t")].map((x) => x.textContent.trim());
    return t.slice(0, 2);
  });
  console.log("分组标题：", JSON.stringify(grp));
  await page.screenshot({ path: path.join(OUT, "6-名单-列式.png") });

  /* 2. 切卡片式 */
  await page.click("#_gviewBtn");
  await page.waitForTimeout(200);
  await page.click('[data-gstyle="card"]');
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(OUT, "7-名单-卡片式.png") });

  /* 3. 座位表（图3 桌卡） */
  await page.evaluate(() => { S.ui.guestListStyle = "list"; S.ui.guestView = "seat"; refreshAll(); });
  await page.waitForTimeout(600);
  /* 塞一个已坐座位，验证红点 */
  await page.evaluate(() => {
    const g = (S.data.guests || [])[0];
    if (g) { g["桌号"] = "1"; g["座位号"] = 1; }
    refreshAll();
  });
  await page.waitForTimeout(500);
  const seatInfo = await page.evaluate(() => {
    const dots = [...document.querySelectorAll(".table-card .tdot")];
    return { tables: document.querySelectorAll(".table-card").length, redDots: dots.filter((d) => d.classList.contains("on")).length };
  });
  console.log("桌卡：", JSON.stringify(seatInfo));
  await page.screenshot({ path: path.join(OUT, "8-座位表-桌卡.png") });

  /* 4. 桌详情：浏览态（图4） */
  await page.click('.table-card[data-tb="1"]');
  await page.waitForTimeout(600);
  const tm1 = await page.evaluate(() => ({
    title: document.getElementById("_tmTitle") && document.getElementById("_tmTitle").textContent,
    editBtnTop: !!document.getElementById("_tmEdit"),
    editBtnInHeader: !!(document.getElementById("_tmEdit") && document.getElementById("_tmEdit").closest(".modal-h")),
    seats: document.querySelectorAll(".tm-seat").length,
    taken: document.querySelectorAll(".tm-seat.taken").length,
  }));
  console.log("桌详情-浏览：", JSON.stringify(tm1));
  await page.screenshot({ path: path.join(OUT, "9-桌详情-浏览.png") });

  /* 5. 编辑态（图5，编辑按钮在右上角） */
  await page.click("#_tmEdit");
  await page.waitForTimeout(400);
  const tm2 = await page.evaluate(() => ({
    hasName: !!document.getElementById("_tmName"),
    hasSeats: !!document.getElementById("_tmSeats"),
    delDisabled: (() => { const d = document.getElementById("_tmDel"); const b = d || [...document.querySelectorAll("#modal .btn")].find((x) => /主桌不可删/.test(x.textContent)); return b ? b.disabled : false; })(),
    collapseVisible: document.getElementById("_tmCollapse").style.display !== "none",
    doneVisible: document.getElementById("_tmDone").style.display !== "none",
  }));
  console.log("桌详情-编辑：", JSON.stringify(tm2));
  await page.screenshot({ path: path.join(OUT, "10-桌详情-编辑.png") });

  /* 6. 加桌 / 删桌 */
  const before = await page.evaluate(() => tableDefs().length);
  await page.evaluate(() => { closeModal(); });
  await page.waitForTimeout(200);
  await page.click("#_addTable");
  await page.waitForTimeout(600);
  const afterAdd = await page.evaluate(() => tableDefs().length);
  await page.evaluate(() => {
    const arr = tableDefs();
    const last = arr[arr.length - 1];
    const guests = (S.data.guests || []).filter((g) => g["桌号"] === last.id);
    guests.forEach((g) => { g["桌号"] = ""; g["座位号"] = 0; });
    saveTableDefs(arr.filter((t) => t.id !== last.id)).then(() => refreshAll());
  });
  await page.waitForTimeout(600);
  const afterDel = await page.evaluate(() => tableDefs().length);
  console.log("加桌/删桌：", before, "->", afterAdd, "->", afterDel);

  console.log("页面错误：", errs.length ? errs : "（无）");
  await browser.close();
})().catch((e) => { console.error("截图失败：", e.message); process.exit(1); });
