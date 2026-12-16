/* 一次性回退：把 2026-09-09 22:28 之后所有编辑撤销（脚本自校验，找不到锚点即中止） */
const fs = require("fs");
const path = require("path");
const R = (p) => path.join(__dirname, "..", p);
const log = [];

function splice(file, startAnchor, endAnchor, replacement, name) {
  const s = fs.readFileSync(R(file), "utf-8");
  const a = s.indexOf(startAnchor);
  const b = s.indexOf(endAnchor, a + startAnchor.length);
  if (a < 0) throw new Error("[" + name + "] 起始锚点未找到: " + startAnchor.slice(0, 40));
  if (b < 0) throw new Error("[" + name + "] 结束锚点未找到: " + endAnchor.slice(0, 40));
  fs.writeFileSync(R(file), s.slice(0, a) + replacement + s.slice(b));
  log.push(name);
}
function swap(file, oldStr, newStr, name) {
  const s = fs.readFileSync(R(file), "utf-8");
  if (s.indexOf(oldStr) < 0) throw new Error("[" + name + "] 原文未找到: " + oldStr.slice(0, 60));
  fs.writeFileSync(R(file), s.replace(oldStr, newStr));
  log.push(name);
}

/* ---------- 1. subset.py ---------- */
let sp = fs.readFileSync(R("lab/tmp/subset.py"), "utf-8");
const SRC_LINE = 'SRC = r"C:\\Users\\Admin\\AppData\\Local\\Microsoft\\Windows\\Fonts\\JFZSKSealScript_V3.5.ttf"';
const sp2 = sp.replace(/FONT_DIR = r"[^"]*"\nSRCS = \{[\s\S]*?\n\}/, SRC_LINE);
if (sp2 === sp) throw new Error("[subset.py] FONT_DIR/SRCS 块未找到");
const sp3 = sp2
  .replace(/ {4}src = SRCS\.get\([^\n]*\n {4}f = TTFont\(src\)/, "    f = TTFont(SRC)")
  .replace(/ {4}ap\.add_argument\("--src"[^\n]*\n/, "");
if (/SRCS|FONT_DIR|--src/.test(sp3)) throw new Error("[subset.py] 回退不完整");
fs.writeFileSync(R("lab/tmp/subset.py"), sp3);
log.push("subset.py");

/* ---------- 2. functions/_invite.js：gufeng 注入段回到旧实现 ---------- */
const OLD_INVITE = `  let gufengStyle = '';
  if (gf) {
    (cfg.gallery || []).forEach(function (x) {
      x.vtext = [gf.main || '', gf.sub || ''];
      x.seal = gf.seal || '';
    });
    /* refer 把印章截断为 2 字，放宽到 4 字（全文仅此一处 .slice(0, 2)） */
    html = html.replace(/\\.slice\\(0,\\s*2\\)/, '.slice(0, 4)');
    const base = url.pathname.replace(/\\/+$/, ''); /* 主站 /invite，独立站 ''（根路径） */
    const FF = '"GufengZhuan","Jingfeng_ZSKSS","JFZSKSealScript","崇羲篆體","霞鶩篆書",' +
      '"FZXiaoZhuanTi","汉仪篆书繁","STKaiti","KaiTi",serif';
    const n = function (v, d) { const x = parseFloat(v); return isNaN(x) ? d : x; };
    gufengStyle =
      '@font-face{font-family:"GufengZhuan";src:url("' + base + '/assets/fonts/gufeng-zhuan-min.woff2") format("woff2");' +
      'font-weight:400;font-style:normal;font-display:swap}' +
      /* refer 自身有运行时注入的字体样式，这里用更高特异性 + !important 确保覆盖 */
      '.gallery3d .ph .vtext,.viewer .vtext{font-family:' + FF + '!important;font-size:' + n(gf.size, 19) + 'px!important;' +
      'letter-spacing:' + n(gf.ls, 0.22) + 'em!important;color:' + (gf.color || '#FFF9F0') + '!important}' +
      '.gallery3d .ph .vtext .vcol-sub,.viewer .vtext .vcol-sub{margin-top:' + n(gf.stagger, 3) + 'em!important;font-size:.92em!important;' +
      'border-right:' + (n(gf.rule, 1) ? n(gf.rule, 1) + 'px solid rgba(249,240,224,.5)' : '0') + '!important}' +
      '.gallery3d .ph .vtext .seal,.viewer .vtext .seal{width:' + n(gf.sealSize, 2.1) + 'em!important;' +
      'display:grid!important;grid-template-rows:1fr 1fr!important;grid-auto-flow:column!important;grid-auto-columns:1fr!important;' +
      'direction:rtl!important;writing-mode:vertical-rl!important;align-items:center!important;justify-items:center!important;font-family:' + FF + '!important}' +
      (gf.sealStyle === 'yin'
        ? '.gallery3d .ph .vtext .seal,.viewer .vtext .seal{color:#9E2C22!important;background:#F7EFE2!important;' +
          'border:.14em solid #9E2C22!important;box-shadow:inset 0 0 0 .04em rgba(158,44,34,.35),0 1px 8px rgba(0,0,0,.45)!important}'
        : '');
  }
`;
splice("functions/_invite.js", "  let gufengStyle = '';", "\n  const json = JSON.stringify(cfg)", OLD_INVITE, "_invite.js");

/* ---------- 3. build/serve.js：离线预奏脚本 gf 分支回到旧版 ---------- */
const OLD_GF = `if(gf){
(cfg.gallery||[]).forEach(function(x){x.vtext=[gf.main||"",gf.sub||""];x.seal=gf.seal||"";});
var FF="'GufengZhuan','Jingfeng_ZSKSS','JFZSKSealScript','\\u5d07\\u7fb2\\u7bc6\\u9ad4','\\u971e\\u9d6c\\u7bc6\\u66f8','FZXiaoZhuanTi','\\u6c49\\u4eea\\u7bc6\\u4e66\\u7e41','STKaiti','KaiTi',serif";
var css="@font-face{font-family:'GufengZhuan';src:url('assets/fonts/gufeng-zhuan-min.woff2') format('woff2');font-weight:400;font-style:normal;font-display:swap}"
+".gallery3d .ph .vtext,.viewer .vtext{font-family:"+FF+"!important;font-size:"+n(gf.size,19)+"px!important;letter-spacing:"+n(gf.ls,0.22)+"em!important;color:"+(gf.color||"#FFF9F0")+"!important}"
+".gallery3d .ph .vtext .vcol-sub,.viewer .vtext .vcol-sub{margin-top:"+n(gf.stagger,3)+"em!important;font-size:.92em!important;border-right:"+(n(gf.rule,1)?n(gf.rule,1)+"px solid rgba(249,240,224,.5)":"0")+"!important}"
+".gallery3d .ph .vtext .seal,.viewer .vtext .seal{width:"+n(gf.sealSize,2.1)+"em!important;display:grid!important;grid-template-rows:1fr 1fr!important;grid-auto-flow:column!important;grid-auto-columns:1fr!important;direction:rtl!important;writing-mode:vertical-rl!important;align-items:center!important;justify-items:center!important;font-family:"+FF+"!important}"
+(gf.sealStyle==="yin"?".gallery3d .ph .vtext .seal,.viewer .vtext .seal{color:#9E2C22!important;background:#F7EFE2!important;border:.14em solid #9E2C22!important;box-shadow:inset 0 0 0 .04em rgba(158,44,34,.35),0 1px 8px rgba(0,0,0,.45)!important}":"");
`;
splice("build/serve.js", "if(gf){", 'addStyle("wb-off-gufeng",css);}', OLD_GF, "serve.js");

/* ---------- 4. lab/gufeng-vtext/index.html ---------- */
/* 4a. 删除新增的两个 @font-face */
splice("lab/gufeng-vtext/index.html", "/* 诗句字体可切换：行楷", ":root{", "", "lab-4a-fontface");
/* 4b. vtext 字体栈恢复固定篆书 */
swap("lab/gufeng-vtext/index.html",
`  font-family:var(--vt-font,"GufengZhuan","Jingfeng_ZSKSS","JFZSKSealScript","崇羲篆體","霞鶩篆書",
              "FZXiaoZhuanTi","汉仪篆书繁","STKaiti","KaiTi",serif);`,
`  font-family:"GufengZhuan","Jingfeng_ZSKSS","JFZSKSealScript","崇羲篆體","霞鶩篆書",
              "FZXiaoZhuanTi","汉仪篆书繁","STKaiti","KaiTi",serif;`,
"lab-4b-fontfamily");
/* 4c. 印章 CSS 整块恢复旧版（.yang/.yin 旧术语） */
const OLD_SEAL_CSS = `/* 朱红篆刻落款章：右列下方 */
.ph .vtext .seal,.viewer .vtext .seal{
  grid-column:2;grid-row:2;justify-self:center;margin-top:.5em;
  display:grid;grid-template-rows:1fr 1fr;grid-auto-flow:column;grid-auto-columns:1fr;direction:rtl;
  writing-mode:vertical-rl;font-style:normal;text-align:center;align-items:center;
  width:var(--seal-size,2.1em);line-height:1.06;padding:.16em .1em;
  font-family:"GufengZhuan","Jingfeng_ZSKSS","JFZSKSealScript","崇羲篆體","霞鶩篆書",
              "FZXiaoZhuanTi","汉仪篆书繁","STKaiti","KaiTi",serif;
  font-weight:700;letter-spacing:0;border-radius:.1em .14em .12em .1em;
  transform:rotate(-2.5deg);animation:vtextIn .7s .5s both}
.ph .vtext .seal span,.viewer .vtext .seal span{display:block}
/* 阳文：朱底白字（默认） */
.seal.yang{color:#F7EFE2;border:.14em solid rgba(158,44,34,.9);
  background:
    radial-gradient(circle at 22% 30%,rgba(247,239,226,.16) 0 6%,transparent 9%),
    radial-gradient(circle at 74% 18%,rgba(247,239,226,.12) 0 5%,transparent 8%),
    radial-gradient(circle at 62% 78%,rgba(90,20,12,.35) 0 7%,transparent 10%),
    radial-gradient(circle at 30% 66%,rgba(90,20,12,.3) 0 5%,transparent 9%),
    linear-gradient(160deg,#AE352A 0%,#9E2C22 60%,#A83226 100%);
  box-shadow:inset 0 0 .12em rgba(247,239,226,.25),0 1px 8px rgba(0,0,0,.45)}
/* 阴文：白底朱字 */
.seal.yin{color:#9E2C22;background:#F7EFE2;border:.14em solid #9E2C22;
  box-shadow:inset 0 0 0 .04em rgba(158,44,34,.35),0 1px 8px rgba(0,0,0,.45)}
`;
splice("lab/gufeng-vtext/index.html", "/* 朱红篆刻落款章", "@keyframes vtextIn", OLD_SEAL_CSS, "lab-4c-sealcss");
/* 4d. 控制面板恢复旧版 */
const OLD_PANEL = `        <div class="fld"><label>印章样式</label>
          <select class="inp" id="f_sealStyle">
            <option value="yang" selected>阳文（朱底白字）</option>
            <option value="yin">阴文（白底朱字）</option>
          </select>
        </div>
      </div>
`;
splice("lab/gufeng-vtext/index.html", '<div class="fld"><label>位置</label>', '<div class="btns">',
  `<div class="fld"><label>位置</label>
          <select class="inp" id="f_pos">
            <option value="tl" selected>左上</option><option value="tr">右上</option>
            <option value="bl">左下</option><option value="br">右下</option>
          </select>
        </div>
` + OLD_PANEL + "\n      ", "lab-4d-panel");
/* 4e. 配置区恢复旧版（去掉 FONT_STACKS / wornMask / 术语迁移） */
splice("lab/gufeng-vtext/index.html", "/* ---------------- 配置 ---------------- */", "function esc(s){",
`/* ---------------- 配置 ---------------- */
var DEF={main:"梦里挑灯看剑",sub:"梦回吹角连营",seal:"龙凤双印",size:19,ls:0.22,
  stagger:3,sealSize:2.1,color:"#fff9f0",rule:1,pos:"tl",sealStyle:"yang"};
var S=Object.assign({},DEF);
try{var s=JSON.parse(localStorage.getItem("gufeng-vtext")||"null");if(s)S=Object.assign(S,s);}catch(e){}

`, "lab-4e-def");
/* 4f. vtextHTML 恢复旧版 */
splice("lab/gufeng-vtext/index.html", "function vtextHTML(scale){", "/* ---------------- 渲染相册 ---------------- */",
`function vtextHTML(scale){
  var cols=[S.main,S.sub].filter(Boolean);
  if(!cols.length&&!S.seal) return "";
  var seal=S.seal||"";
  var sealHTML=seal?('<i class="seal '+S.sealStyle+'">'+
      seal.split("").map(function(c,i){return "<span>"+esc(c)+"</span>";}).join("")+"</i>"):"";
  return '<span class="vtext" aria-hidden="true" style="'+
      "--vt-size:"+S.size*(scale||1)+"px;--vt-ls:"+S.ls+"em;--vt-stagger:"+S.stagger+
      "em;--seal-size:"+S.sealSize+"em;--vt-color:"+S.color+";--vt-rule:"+S.rule+"px"+
      (S.pos==="tr"?";left:auto;right:12px":"")+
      (S.pos==="bl"?";top:auto;bottom:26px":"")+
      (S.pos==="br"?";top:auto;bottom:26px;left:auto;right:12px":"")+
      '">'+
      (cols[1]?'<b class="vcol-sub">'+esc(cols[1])+"</b>":"")+
      (cols[0]?'<b class="vmain">'+esc(cols[0])+"</b>":"")+
      sealHTML+"</span>";
}

`, "lab-4f-vtext");
/* 4g. F 映射 + read() 恢复旧版 */
swap("lab/gufeng-vtext/index.html",
`var F={main:"f_main",sub:"f_sub",seal:"f_seal",size:"f_size",ls:"f_ls",
  stagger:"f_stagger",sealSize:"f_sealSize",color:"f_color",rule:"f_rule",pos:"f_pos",
  font:"f_font",sealStyle:"f_sealStyle",sealWorn:"f_sealWorn"};`,
`var F={main:"f_main",sub:"f_sub",seal:"f_seal",size:"f_size",ls:"f_ls",
  stagger:"f_stagger",sealSize:"f_sealSize",color:"f_color",rule:"f_rule",pos:"f_pos",sealStyle:"f_sealStyle"};`,
"lab-4g-F");
swap("lab/gufeng-vtext/index.html",
'    S[k]=(k==="size"||k==="ls"||k==="stagger"||k==="sealSize"||k==="rule"||k==="sealWorn")?parseFloat(el.value)||0:el.value;}',
'    S[k]=(k==="size"||k==="ls"||k==="stagger"||k==="sealSize"||k==="rule")?parseFloat(el.value)||0:el.value;}',
"lab-4g-read");
/* 4h. genCode 恢复旧版 */
splice("lab/gufeng-vtext/index.html", "function genCode(){", "function toast(m){",
`function genCode(){
  return [
"/* --- 古风竖排题字：CSS（并入请柬注入样式） --- */",
".ph .vtext,.viewer .vtext{font-family:\\"GufengZhuan\\",\\"Jingfeng_ZSKSS\\",\\"JFZSKSealScript\\",",
"  \\"崇羲篆體\\",\\"霞鶩篆書\\",\\"FZXiaoZhuanTi\\",\\"汉仪篆书繁\\",\\"STKaiti\\",\\"KaiTi\\",serif;",
"  font-size:"+S.size+"px;letter-spacing:"+S.ls+"em;color:"+S.color+"}",
".ph .vtext .vcol-sub,.viewer .vtext .vcol-sub{margin-top:"+S.stagger+"em;"+
  "border-right:"+(S.rule?S.rule+"px solid rgba(249,240,224,.5)":"0")+"}",
".ph .vtext .seal,.viewer .vtext .seal{width:"+S.sealSize+"em}",
"",
"/* --- 数据：gallery 每项的 vtext / seal（并入 I18N 合并） --- */",
JSON.stringify({vtext:[S.main,S.sub],seal:S.seal},null,2)
  ].join("\\n");
}
`, "lab-4h-gencode");
/* 4i. 字体检测恢复旧版 */
splice("lab/gufeng-vtext/index.html", "/* ---------------- 字体状态检测 ---------------- */", "</script>",
`/* ---------------- 字体状态检测 ---------------- */
(function(){
  var el=document.getElementById("fontState");
  function probe(){
    var ok=false;
    try{ok=document.fonts.check('16px "GufengZhuan"');}catch(e){}
    if(ok){el.textContent="篆体已加载 ✓";el.className="stamp ok";return;}
    setTimeout(probe,300);
  }
  if(document.fonts&&document.fonts.ready){document.fonts.ready.then(probe);}else{setTimeout(probe,400);}
  setTimeout(function(){if(!/✓/.test(el.textContent)){el.textContent="篆体未加载（回退楷/宋）";el.className="stamp warn";}},3000);
})();
`, "lab-4i-probe");

/* ---------- 5. public/index.html ---------- */
swap("public/index.html",
`    '<div class="row three">' +
    '<div class="fld"><label>诗句字体</label><select class="inp" id="gf_font">' +
    '<option value="zhuan"' + (!gf.font || gf.font === "zhuan" ? " selected" : "") + '>篆书（默认）</option>' +
    '<option value="xingkai"' + (gf.font === "xingkai" ? " selected" : "") + '>行楷</option>' +
    '<option value="shaohua"' + (gf.font === "shaohua" ? " selected" : "") + '>韶华体</option></select></div>' +
    '<div class="fld"><label>印章样式</label><select class="inp" id="gf_sealStyle">' +
    '<option value="zhuibai"' + (gf.sealStyle !== "baizhu" && gf.sealStyle !== "yin" ? " selected" : "") + '>阴文 · 朱底白字（斑驳）</option>' +
    '<option value="baizhu"' + (gf.sealStyle === "baizhu" || gf.sealStyle === "yin" ? " selected" : "") + '>阳文 · 白底朱字</option></select></div>' +
    '<div class="fld"><label>印章斑驳度</label><select class="inp" id="gf_sealWorn">' +
    '<option value="0"' + (parseFloat(gf.sealWorn) === 0 ? " selected" : "") + '>无（完整印面）</option>' +
    '<option value="2"' + (gf.sealWorn == null || String(gf.sealWorn) === "2" ? " selected" : "") + '>自然（默认）</option>' +
    '<option value="3"' + (String(gf.sealWorn) === "3" ? " selected" : "") + '>浓（古印残痕）</option></select></div>' +
    '</div>' +
    '<div class="row three">' +
    '<div class="fld"><label>字号 px</label><input class="inp" type="number" id="gf_size" value="' + esc(gf.size != null ? gf.size : 19) + '"></div>' +
    '<div class="fld"><label>左列下沉 em</label><input class="inp" type="number" step="0.2" id="gf_stagger" value="' + esc(gf.stagger != null ? gf.stagger : 3) + '"></div>' +
    '</div>' +
    '<div class="muted" style="font-size:11.5px">诗句/印章字形均自带子集（各约 9–27KB），访客无需安装字体；印章固定篆书不随诗句字体切换。3D 大图查看器同样生效。改完记得保存请柬设置。</div>' +`,
`    '<div class="row three">' +
    '<div class="fld"><label>印章样式</label><select class="inp" id="gf_sealStyle">' +
    '<option value="yang"' + (gf.sealStyle !== "yin" ? " selected" : "") + '>阳文（朱底白字）</option>' +
    '<option value="yin"' + (gf.sealStyle === "yin" ? " selected" : "") + '>阴文（白底朱字）</option></select></div>' +
    '<div class="fld"><label>字号 px</label><input class="inp" type="number" id="gf_size" value="' + esc(gf.size != null ? gf.size : 19) + '"></div>' +
    '<div class="fld"><label>左列下沉 em</label><input class="inp" type="number" step="0.2" id="gf_stagger" value="' + esc(gf.stagger != null ? gf.stagger : 3) + '"></div>' +
    '</div>' +
    '<div class="muted" style="font-size:11.5px">篆体字形自带子集（约 9KB），访客无需安装字体。3D 大图查看器同样生效。改完记得保存请柬设置。</div>' +`,
"admin-UI");
swap("public/index.html",
`  var gfFont = val("gf_font");
  var gfSeal = val("gf_sealStyle");
  if (gfSeal === "yin") gfSeal = "baizhu";      /* 旧配置术语兼容 */
  else if (gfSeal === "yang") gfSeal = "zhuibai";
  var gfWorn = parseFloat(val("gf_sealWorn"));
  c.gufeng = {
    main: val("gf_main").trim(), sub: val("gf_sub").trim(),
    seal: val("gf_seal").trim().slice(0, 4),
    font: (gfFont === "xingkai" || gfFont === "shaohua") ? gfFont : "zhuan",
    sealStyle: gfSeal === "baizhu" ? "baizhu" : "zhuibai",
    sealWorn: isNaN(gfWorn) ? 2 : gfWorn,
    size: n("gf_size", 19), stagger: n("gf_stagger", 3), rule: 1,
    ls: 0.22, sealSize: 2.1, color: "#FFF9F0"
  };`,
`  c.gufeng = {
    main: val("gf_main").trim(), sub: val("gf_sub").trim(),
    seal: val("gf_seal").trim().slice(0, 4),
    sealStyle: val("gf_sealStyle") === "yin" ? "yin" : "yang",
    size: n("gf_size", 19), stagger: n("gf_stagger", 3), rule: 1,
    ls: 0.22, sealSize: 2.1, color: "#FFF9F0"
  };`,
"admin-save");

/* ---------- 6. build/test_invite.js：删除新增测试 ---------- */
splice("build/test_invite.js", "  const yin = await render({", "  const gfOff = await render({",
`  const yin = await render({
    style: { albumGufeng: "on" },
    gufeng: { main: "主", seal: "囍", sealStyle: "yin" },
    gallery: [{ src: "a.jpg" }],
  });
  chk("古风印：阴文样式可注入", () => {
    const m = /<style id="wb-inv-gufeng">([\\s\\S]*?)<\\/style>/.exec(yin.html);
    assert(m && m[1].indexOf("#9E2C22!important") > 0, "阴文覆盖缺失");
  });
`, "test_invite");

/* ---------- 7. build/e2e_gufeng.js ---------- */
swap("build/e2e_gufeng.js",
`    document.getElementById("gf_sealStyle").value = "zhuibai";
    document.getElementById("gf_font").value = "zhuan";
    document.getElementById("gf_sealWorn").value = "2";`,
`    document.getElementById("gf_sealStyle").value = "yang";`,
"e2e");

/* ---------- 8. 删除 22:28 后新增的文件 ---------- */
const dels = [
  "build/shot_gufeng2.js", "build/run_lab_shot.js", "lab/tmp/run_subset.py",
  "lab/gufeng-vtext/fonts/gufeng-xingkai-min.woff2",
  "lab/gufeng-vtext/fonts/gufeng-shaohua-min.woff2",
  "public/invite/assets/fonts/gufeng-xingkai-min.woff2",
  "public/invite/assets/fonts/gufeng-shaohua-min.woff2",
];
dels.forEach((f) => { try { fs.rmSync(R(f)); log.push("rm " + f); } catch (e) {} });
try {
  fs.readdirSync(R("build/shots")).filter((f) => f.startsWith("gf2-")).forEach((f) => {
    fs.rmSync(path.join(R("build/shots"), f)); log.push("rm shots/" + f);
  });
} catch (e) {}

console.log("回退完成：\n" + log.map((x) => "  " + x).join("\n"));
