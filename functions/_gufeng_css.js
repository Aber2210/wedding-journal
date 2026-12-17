/**
 * 古风竖排题字样式（单一来源）。
 *
 * 规则逐字搬运自 lab/gufeng-vtext/index.html（用户验收过的版本），
 * functions/_invite.js（线上注入）与 build/serve.js（本地离线预览）共用，防止两处漂移。
 *
 * 结构说明（竖排从右往左读，与 lab 一致）：
 *   ┌────────────────────────────┐
 *   │ [左列·次句] │ [右列·主句]   │  主句高、次句低（stagger 下沉）
 *   │    (低)     │    (高)       │  列间是乌丝栏界格线（rule）
 *   │  ┌──────┐                  │
 *   │  │ 印章  │ 落款章在次句下方 │
 *   └────────────────────────────┘
 *   对应 grid：vmain=列2行1，vcol-sub=列1行1，seal=列1行2
 *
 * buildGufengCss(o) 参数（来自请柬后台配置）：
 *   fontFaces   @font-face 字符串（含自托管字形）
 *   fontFF     诗句字体栈
 *   size       诗句字号 px
 *   ls         字距 em
 *   color      诗句颜色
 *   stagger    次句相对主句下沉 em
 *   rule       乌丝栏界格线宽 px（0=无）
 *   sealFF     印章字体栈
 *   sealSize   印面边长 em
 *   sealStyle  'zhuibai'（阴文·朱底白字·默认）| 'baizhu'（阳文·白底朱字）
 *   maskURI    斑驳遮罩 data-URI（仅阴文用；'' = 无）
 */

function buildGufengCss(o) {
  const num = (v, d) => { const x = Number(v); return isNaN(x) ? d : x; };

  const size = num(o.size, 19);
  const ls = num(o.ls, 0.22);
  const color = o.color || '#FFF9F0';
  const stagger = num(o.stagger, 3);
  const ruleW = num(o.rule, 1);
  const sealSize = num(o.sealSize, 2.1);

  /* 乌丝栏界格线：宽度 > 0 才输出 */
  const rule = ruleW > 0 ? ruleW + 'px solid rgba(249,240,224,.5)' : '0';

  /* 斑驳遮罩（丝印感）：仅阴文生效，模拟石印年久、钤盖不均的残缺印痕 */
  const isYin = o.sealStyle === 'zhuibai';
  const maskCss = (isYin && o.maskURI)
    ? '-webkit-mask:url("' + o.maskURI + '");mask:url("' + o.maskURI + '");' +
      '-webkit-mask-size:100% 100%;mask-size:100% 100%;' +
      '-webkit-mask-repeat:no-repeat;mask-repeat:no-repeat'
    : '';

  /* 印面外观：阴文（朱底白字）/ 阳文（白底朱字）二选一。
     注意：必须直接写在 .seal 上，不能写成 .seal.zhuibai —— refer 的 VText 组件
     只输出 <i class="seal">，不带风格类，写类选择器会整段落空（印章"没效果"的根因）。 */
  /* 印面属性统一带 !important：refer 自带的 .seal / .ph span 规则与我们同权重，
     一旦注入顺序变化就会反压回来、出现"改了没效果"，宁可写死。 */
  const FACE_YIN =
    'color:#F7EFE2!important;border-radius:.12em!important;' +
    'background:' +
    'radial-gradient(circle at 24% 30%,rgba(255,244,230,.10) 0 9%,transparent 13%),' +
    'radial-gradient(circle at 72% 66%,rgba(120,28,18,.30) 0 10%,transparent 14%),' +
    'radial-gradient(circle at 58% 14%,rgba(120,28,18,.22) 0 7%,transparent 11%),' +
    'linear-gradient(155deg,#B5402F 0%,#9E2C22 55%,#AA3527 100%)!important;' +
    'box-shadow:0 1px 8px rgba(0,0,0,.45)!important;' + maskCss;
  const FACE_YANG =
    'color:#9E2C22!important;background:#F7EFE2!important;' +
    'border:.14em solid #9E2C22!important;border-radius:.12em!important;' +
    'box-shadow:inset 0 0 0 .04em rgba(158,44,34,.35),0 1px 8px rgba(0,0,0,.45)!important';
  const faceCss = isYin ? FACE_YIN : FACE_YANG;

  /* 选择器常量：相册图片 ph + 3D 大图查看器 viewer 共用一套 */
  const VTEXT = '.gallery3d .ph .vtext,.viewer .vtext';
  const MAIN = '.ph .vtext b.vmain,.viewer .vtext b.vmain';
  const SUB = '.ph .vtext .vcol-sub,.viewer .vtext .vcol-sub';
  const SEAL = '.ph .vtext .seal,.viewer .vtext .seal';
  const SEAL_SPAN = '.ph .vtext .seal span,.viewer .vtext .seal span';
  /* 给【每一段】选择器追加后缀（类/伪类）。
     直接写 SEAL + '.x' 会得到 ".ph .vtext .seal,.viewer .vtext .seal.x" —— 逗号前半段
     没加到类，等于命中全部图章，是个隐蔽的大坑，务必用这个助手函数。 */
  const suffix = (sel, s) => sel.split(',').map(function (x) { return x + s; }).join(',');

  return [
    /* ===== 0. 自托管字形 ===== */
    (o.fontFaces || ''),

    '/* —— 以下规则逐字搬运自 lab/gufeng-vtext（验收版），勿改，要改去 lab 改完再同步 —— */',

    /* ===== 1. 题字容器：竖排网格（右列主句 / 左列次句）===== */
    VTEXT + '{',
    '  position:absolute;top:12px;left:12px;z-index:2;',
    '  display:grid;grid-template-columns:auto auto;justify-content:start;align-content:start;',
    '  pointer-events:none;',
    '  font-family:' + o.fontFF + ';',
    '  color:' + color + ';font-weight:400;',
    '  font-size:' + size + 'px;letter-spacing:' + ls + 'em;line-height:1.75;',
    '  text-shadow:0 1px 10px rgba(0,0,0,.62),0 0 3px rgba(0,0,0,.38),0 1px 2px rgba(0,0,0,.5)}',

    /* ===== 2. 竖排本身 ===== */
    '.ph .vtext b,.viewer .vtext b{display:block;writing-mode:vertical-rl;font-weight:400;animation:vtextIn .7s both}',

    /* ===== 3. 右列：主句（高）===== */
    MAIN + '{grid-column:2;grid-row:1}',

    /* ===== 4. 左列：次句（低，下沉 stagger），右侧乌丝栏界格线 ===== */
    SUB + '{',
    '  grid-column:1;grid-row:1;align-self:start;',
    '  margin-top:' + stagger + 'em;margin-right:.42em;padding-right:.42em;',
    '  border-right:' + rule + ';',
    '  font-size:.92em;opacity:.96;animation:vtextIn .7s .22s both}',

    /* ===== 5. 朱红落款章：次句（左列）下方，正方印面 ===== */
    SEAL + '{',
    '  grid-column:1;grid-row:2;justify-self:center;align-self:center;margin-top:.5em;',
    '  position:relative;display:flex;align-items:center;justify-content:center;',
    '  font-style:normal;font-size:1em;',
    '  width:' + sealSize + 'em;aspect-ratio:1/1;box-sizing:border-box;padding:.08em .06em;',
    '  writing-mode:horizontal-tb;text-align:center;line-height:1;overflow:hidden;',
    '  font-family:' + o.sealFF + ';font-weight:700;letter-spacing:0;',
    '  -webkit-text-stroke:.008em;-webkit-text-stroke-color:currentColor;',
    '  transform:rotate(-2.5deg);animation:vtextIn .7s .5s both}',

    /* ===== 6. 印面外观：直接作用于 .seal（refer 只给 class="seal"，无风格类）===== */
    SEAL + '{' + faceCss + '}',
    /* 两种风格类都常驻：老存档 / 自定义 HTML 里显式写了 zhuibai、baizhu 时仍能切换 */
    suffix(SEAL, '.zhuibai') + '{' + FACE_YIN + '}',
    suffix(SEAL, '.baizhu') + '{' + FACE_YANG + '}',

    /* ===== 7. 2×2 四字印：每字钉死一个象限，读序 右上→右下→左上→左下（传统印文读法）=====
       left/right/top/bottom 必须四个方向全量声明：refer 自带 `.ph span{left:14px;bottom:10px}`
       会命中这里的 span，只写两个方向会残留对立边，导致字被挤出印面（印章"位置不对"的根因）。
       font-style/color/text-shadow 同理要重置，否则 `.ph span` 的斜体+白字+阴影会盖掉印文。 */
    SEAL_SPAN + '{',
    '  position:absolute;width:50%;height:50%;display:flex;align-items:center;justify-content:center;',
    '  font-size:.95em;line-height:1;letter-spacing:0;',
    '  font-style:normal;color:inherit;text-shadow:none}',
    suffix(SEAL_SPAN, ':nth-of-type(1)') + '{top:0;right:0;bottom:auto;left:auto}',
    suffix(SEAL_SPAN, ':nth-of-type(2)') + '{bottom:0;right:0;top:auto;left:auto}',
    suffix(SEAL_SPAN, ':nth-of-type(3)') + '{top:0;left:0;bottom:auto;right:auto}',
    suffix(SEAL_SPAN, ':nth-of-type(4)') + '{bottom:0;left:0;top:auto;right:auto}',

    /* ===== 8. 3D 大图查看器里放大 ===== */
    '.viewer .vtext{font-size:clamp(16px,2.2vw,27px);top:24px;left:24px;letter-spacing:.28em;line-height:1.8}',
    '.viewer .vtext .vcol-sub{margin-top:3.2em}',

    /* ===== 9. 轮播图遮层：CLICK·3D VIEW 提示不再渲染 ===== */
    '.gallery3d .ph .tap-hint{display:none!important}',
  ].join('\n');
}

/* 相册题字 / 遮层的统一语义（M-06）：
   线上预奏脚本（_invite.js）与本地预览预奏（build/serve.js）都通过 toString 内嵌本函数执行，
   避免「线上改了 overrideAll 规则、本地还是旧逻辑」的漂移（古风覆盖缺陷就源于两份逻辑不一致）。
   P = { albumGufeng: 'on'|'off', albumText: 'on'|'off', gufeng: {main,sub,seal}|null, overrideAll: boolean } */
function applyAlbumOverride(gallery, P) {
  var g = gallery || [];
  var i;
  if (P.albumGufeng === "on" && P.gufeng) {
    for (i = 0; i < g.length; i++) {
      var vt = (g[i].vtext || []).filter(Boolean);
      if (P.overrideAll || !vt.length) g[i].vtext = [P.gufeng.main || "", P.gufeng.sub || ""];
      if (P.overrideAll || !g[i].seal) g[i].seal = P.gufeng.seal || "";
    }
  } else if (P.albumText !== "on") {
    for (i = 0; i < g.length; i++) { g[i].vtext = []; g[i].seal = ""; }
  }
  return g;
}

/* 是否没有任何逐图自填题字/印章（true = 允许古风全局句覆盖全部；false = 逐图优先）。
   线上 _invite.js 与离线预奏（serve.js 内嵌）共用，避免「自填判定」两处漂移（M-06）。 */
function albumOverrideAll(gallery) {
  return !(gallery || []).some(function (x) {
    return !!(x && ((Array.isArray(x.vtext) && x.vtext.filter(Boolean).length) || (x.seal && String(x.seal).trim())));
  });
}

/* 由后台古风配置直接产出完整样式（M-06 单一来源）：
   - 线上 _invite.js 直接调用本函数；
   - 本地预览 serve.js 把本函数 toString() 内嵌进离线预奏脚本（浏览器执行）后调用。
   因此本函数必须自包含（不引用模块级常量/辅助函数，仅调用 buildGufengCss），
   且不得包含 </script> 等可闭合标签的片段。
   opt.fontBase：字体 URL 目录前缀（带结尾 /）：主站 '/invite/assets/fonts/'、独立站 '/assets/fonts/'、离线 'assets/fonts/'。 */
function buildGufengCssFor(gf, opt) {
  gf = gf || {};
  var FONT_BASE = String((opt && opt.fontBase) || '/assets/fonts/');
  var SEAL_FF = '"GufengSeal","GufengZhuan","Jingfeng_ZSKSS","JFZSKSealScript","崇羲篆體","霞鶩篆書",' +
    '"FZXiaoZhuanTi","汉仪篆书繁","STKaiti","KaiTi",serif';
  var POEM_FF = '"GufengZhuan","Jingfeng_ZSKSS","JFZSKSealScript","崇羲篆體","霞鶩篆書",' +
    '"FZXiaoZhuanTi","汉仪篆书繁","GufengSeal","STKaiti","KaiTi",serif';
  var MOQU_FF = '"GufengMoqu","GufengZhuan","STKaiti","KaiTi",serif';
  var FACES = {
    zhuan: { fam: 'GufengZhuan', file: 'gufeng-zhuan-min.woff2', ff: POEM_FF },
    moqu: { fam: 'GufengMoqu', file: 'gufeng-moqu-min.woff2', ff: MOQU_FF },
    xingkai: { fam: 'GufengXingkai', file: 'gufeng-xingkai-min.woff2', ff:
      '"GufengXingkai","HYXingKaiF","汉仪行楷繁","经典行楷繁","STXingkai","华文行楷","STKaiti","KaiTi",serif' },
    shaohua: { fam: 'GufengShaohua', file: 'gufeng-shaohua-min.woff2', ff:
      '"GufengShaohua","PingFang SC","Microsoft YaHei",system-ui,sans-serif' },
  };
  var fp = FACES[gf.font] || FACES.zhuan;
  function cn(v, d, lo, hi) {
    var x = parseFloat(v);
    if (isNaN(x)) return d;
    return Math.min(hi, Math.max(lo, x));
  }
  function hexColor(v, d) {
    var s = String(v == null ? '' : v).trim();
    return /^#[0-9a-fA-F]{3,8}$/.test(s) ? s : d;
  }
  /* 阴文印章的斑驳遮罩：SVG evenodd 在红底和字上一起挖透明孔（含边缘残缺口），
     模拟石印年久、钤盖不均的斑驳印痕。gf.sealWorn：0=无 2=自然 3=浓 */
  function wornMask(worn) {
    worn = cn(worn, 2, 0, 3);
    if (worn <= 0) return '';
    var seed = 20260906;
    function r() { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; }
    var d = 'M0 0H100V100H0Z';
    for (var i = Math.round(worn * 7); i > 0; i--) {
      var x = (4 + r() * 92).toFixed(1), y = (4 + r() * 92).toFixed(1), rad = (.9 + r() * 2.1).toFixed(2);
      d += 'M' + x + ' ' + y + 'a' + rad + ' ' + rad + ' 0 1 0 .02 0z';
    }
    for (var j = Math.round(worn * 3); j > 0; j--) {
      var e = Math.floor(r() * 4);               /* 0上 1右 2下 3左 */
      var rad2 = (1 + r() * 2.4).toFixed(2);
      var px = (e === 0 || e === 2) ? (r() * 100).toFixed(1) : (e === 1 ? 100 : 0);
      var py = (e === 1 || e === 3) ? (r() *100).toFixed(1) : (e === 0 ? 0 : 100);
      d += 'M' + px + ' ' + py + 'a' + rad2 + ' ' + rad2 + ' 0 1 0 .02 0z';
    }
    var svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" preserveAspectRatio="none">' +
      '<path d="' + d + '" fill="#fff" fill-rule="evenodd"/></svg>';
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }
  /* 印章术语：朱底白字 = 阴文（白文）zhuibai；白底朱字 = 阳文（朱文）baizhu。
     旧配置兼容：老 "yin"（当时误标，实际渲染白底朱字）→ baizhu；
     老 "yang"（当时误标，实际朱底白字）→ zhuibai。 */
  var sealStyle = String(gf.sealStyle || 'zhuibai');
  if (sealStyle === 'yin') sealStyle = 'baizhu';
  else if (sealStyle === 'yang') sealStyle = 'zhuibai';
  return buildGufengCss({
    fontFaces:
      '@font-face{font-family:"GufengZhuan";src:url("' + FONT_BASE + 'gufeng-zhuan-min.woff2") format("woff2");' +
      'font-weight:400;font-style:normal;font-display:swap}' +
      '@font-face{font-family:"GufengSeal";src:url("' + FONT_BASE + 'gufeng-seal-min.woff2") format("woff2");' +
      'font-weight:400;font-style:normal;font-display:swap}' +
      (fp.fam !== 'GufengZhuan'
        ? '@font-face{font-family:"' + fp.fam + '";src:url("' + FONT_BASE + fp.file + '") format("woff2");' +
          'font-weight:400;font-style:normal;font-display:swap}'
        : ''),
    fontFF: fp.ff,
    size: cn(gf.size, 19, 8, 72),
    ls: cn(gf.ls, 0.22, 0, 1),
    color: hexColor(gf.color, '#FFF9F0'),
    stagger: cn(gf.stagger, 3, 0, 40),
    rule: cn(gf.rule, 1, 0, 4),
    sealFF: SEAL_FF,
    sealSize: cn(gf.sealSize, 2.1, 0.5, 8),
    sealStyle: sealStyle,
    maskURI: sealStyle === 'zhuibai' ? wornMask(cn(gf.sealWorn, 2, 0, 3)) : '',
  });
}

export { buildGufengCss, buildGufengCssFor, applyAlbumOverride, albumOverrideAll };
