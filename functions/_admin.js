/**
 * 邀请函后台（/invite/admin.html）渲染，做两件事，都不改 refer 源码一行：
 *
 * 1) 免密：URL 上带 ?token=xxx 时，在 <head> 最早处写入 localStorage，
 *    refer 自己的 boot() 会直接读它，于是跳过「请输入管理 Token」。
 *    随后用 history.replaceState 把 token 从地址栏抹掉，避免留在历史记录里。
 *
 * 2) 访问明细加「删除」：refer 的访问明细表只有 时间/IP/设备 三列，没有删除入口，
 *    测试数据混进去后清不掉。这里注入脚本包装它的 renderTables，
 *    给每行补一个删除按钮（按 时间+IP 去 state.visits 里反查 id），调 /api/visit-del。
 */

const DEL_UI = `
<script>
(function(){
  var TOKEN = '';
  try { TOKEN = localStorage.getItem('wed-admin-token') || ''; } catch(e){}

  /* S-02：把 refer 后台的 /api 调用从 URL ?token= 改成 Authorization: Bearer，
     令牌不再出现在地址栏/访问日志；两个 CSV 导出链接改为 fetch+blob 下载。
     refer 源码一行不改，全部在注入脚本内完成。 */
  var _origFetch = window.fetch ? window.fetch.bind(window) : null;
  function _tk(){ try { return localStorage.getItem('wed-admin-token') || TOKEN || ''; } catch(e){ return TOKEN || ''; } }
  function _apiUrl(href){
    var u = new URL(href, location.href);
    u.searchParams.delete('token');
    return u.pathname + u.search;
  }
  if (_origFetch && !window.__wbBearerHooked) {
    window.__wbBearerHooked = true;
    window.fetch = function(input, init){
      try {
        var raw = (typeof input === 'string') ? input : (input && input.url) || '';
        if (raw && raw.indexOf('/api/') >= 0) {
          var tk = _tk();
          if (tk) {
            var next = {};
            if (init) for (var k in init) next[k] = init[k];
            var h = new Headers((init && init.headers) || undefined);
            if (!h.has('authorization')) h.set('authorization', 'Bearer ' + tk);
            next.headers = h;
            return _origFetch(_apiUrl(raw), next);
          }
        }
      } catch(e){}
      return _origFetch(input, init);
    };
    document.addEventListener('click', function(ev){
      var a = ev.target && ev.target.closest ? ev.target.closest('a[href*="/api/export"]') : null;
      if (!a) return;
      var tk = _tk();
      if (!tk) return;
      ev.preventDefault();
      ev.stopPropagation();
      var outName = a.id === 'dlVisit' ? 'visits.csv' : 'rsvp.csv';
      _origFetch(_apiUrl(a.getAttribute('href')), { headers: { authorization: 'Bearer ' + tk } })
        .then(function(r){ if (!r.ok) throw new Error('HTTP ' + r.status); return r.blob(); })
        .then(function(b){
          var u = URL.createObjectURL(b), x = document.createElement('a');
          x.href = u; x.download = outName; document.body.appendChild(x); x.click(); x.remove();
          setTimeout(function(){ URL.revokeObjectURL(u); }, 2000);
        })
        .catch(function(e){ tip('导出失败：' + ((e && e.message) || '网络错误'), true); });
    }, true);
  }

  function api(qs){
    return fetch('/api/visit-del?token=' + encodeURIComponent(TOKEN) + '&' + qs, { method:'DELETE' })
      .then(function(r){ return r.json(); })
      .catch(function(){ return { ok:false, error:'network' }; });
  }
  function tip(msg, bad){
    var t = document.getElementById('wbDelTip');
    if(!t){
      t = document.createElement('div');
      t.id = 'wbDelTip';
      t.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:99999;padding:10px 14px;border-radius:10px;font-size:13px;box-shadow:0 8px 24px rgba(0,0,0,.18)';
      document.body.appendChild(t);
    }
    t.style.background = bad ? '#B3261E' : '#2E7D32';
    t.style.color = '#fff';
    t.textContent = msg;
    setTimeout(function(){ if(t) t.style.display='none'; }, 2600);
    t.style.display = '';
  }
  function after(){
    try { render(); } catch(e){}
  }
  function render(){
    var tbl = document.getElementById('visitTbl');
    if(!tbl) return;
    var thead = tbl.querySelector('thead tr');
    if(thead && !thead.querySelector('th.wb-del')){
      var th = document.createElement('th');
      th.className = 'wb-del';
      th.style.width = '92px';
      th.textContent = '操作';
      thead.appendChild(th);
    }
    var vis = (window.state && window.state.visits) || [];
    var rows = tbl.querySelectorAll('tbody tr');
    for(var i=0;i<rows.length;i++){
      var tr = rows[i];
      if(!tr || tr.querySelector('.wb-delbtn')) continue;
      var tds = tr.querySelectorAll('td');
      if(tds.length < 3) continue;
      var time = (tds[0].textContent||'').trim();
      var ip   = (tds[1].textContent||'').trim();
      /* 与 refer 的耦合说明（M-08）：refer 把 window.state.visits 原序渲染成 tbody 行，
         同一渲染周期内「第 i 行 ↔ state.visits[i]」一一对应，优先按行序取；
         再用 时间+IP 复核（防止 refer 排序/过滤变化后错删），对不上才退回全局反查。
         两行同 时间+IP 的极端重复场景无法区分，属「不改 refer」约束下的已知限制。 */
      var rec = (vis[i] && (vis[i].time || '') === time && (vis[i].ip || '') === ip) ? vis[i] : null;
      if (!rec) {
        for (var j = 0; j < vis.length; j++) {
          if ((vis[j].time || '') === time && (vis[j].ip || '') === ip) { rec = vis[j]; break; }
        }
      }
      var td = document.createElement('td');
      td.className = 'wb-del';
      if(rec && rec.id){
        var b = document.createElement('button');
        b.className = 'wb-delbtn';
        b.textContent = '删除';
        b.style.cssText = 'padding:4px 10px;font-size:12px;border-radius:6px;border:1px solid #d33;color:#c0392b;background:#fff;cursor:pointer';
        b.onclick = (function(id, row){
          return function(){
            if(!confirm('删除这条访问记录？此操作不可撤销。')) return;
            api('id=' + encodeURIComponent(id)).then(function(d){
              if(d && d.ok){ row.parentNode && row.parentNode.removeChild(row); tip('已删除'); }
              else tip('删除失败：' + ((d && d.error) || '未知错误'), true);
            });
          };
        })(rec.id, tr);
        td.appendChild(b);
      }
      tr.appendChild(td);
    }
  }

  /* 「清空全部」与「清掉本机测试」按钮，放在访问明细页标题右侧 */
  function addTools(){
    var view = document.getElementById('view-visits');
    if(!view || document.getElementById('wbDelTools')) return;
    var head = view.querySelector('.head-row');
    if(!head) return;
    var box = document.createElement('div');
    box.id = 'wbDelTools';
    box.style.cssText = 'display:flex;gap:8px;align-items:center';
    var mk = function(text, fn, danger){
      var b = document.createElement('button');
      b.className = 'btn';
      b.textContent = text;
      b.style.cssText = 'padding:8px 12px;font-size:13px;border-radius:8px;cursor:pointer;border:1px solid ' +
        (danger ? '#d33' : '#ccc') + ';color:' + (danger ? '#c0392b' : '#333') + ';background:#fff';
      b.onclick = fn;
      return b;
    };
    box.appendChild(mk('清掉本机测试', function(){
      if(!confirm('删除来自本机（IP 为 127.0.0.1 / ::1 / localhost）的访问记录？')) return;
      var n = 0;
      api('ip=127.0.0.1')
        .then(function(d){ n += (d && d.deleted) || 0; return api('ip=::1'); })
        .then(function(d){ n += (d && d.deleted) || 0; tip('已清理 ' + n + ' 条'); after(); })
        .catch(function(){ tip('清理失败', true); });
    }));
    box.appendChild(mk('清空全部记录', function(){
      if(!confirm('确定清空【全部】访问记录？此操作不可撤销。')) return;
      api('all=1').then(function(d){
        if(d && d.ok){ tip('已清空 ' + (d.deleted||0) + ' 条'); after(); }
        else tip('清空失败', true);
      });
    }, true));
    head.appendChild(box);
  }

  function setup(){
    if(typeof window.renderTables !== 'function'){ setTimeout(setup, 60); return; }
    if(window.__wbDelHooked) return;
    window.__wbDelHooked = true;
    var orig = window.renderTables;
    window.renderTables = function(){ try { orig.apply(this, arguments); } catch(e){} after(); };
    addTools();
    setTimeout(after, 200);
  }
  setup();
})();
</script>
`;

/* 地理视图微调脚本（去竖向条形图 / 去「3D 地图」字样 / 去按日统计）：
   线上注入（_admin.js）与本地预览（build/serve.js）共用这一份（M-06） */
export const ADMIN_FIX = `
<style>
  /* 竖向条形图（访客来源柱状图）按需求移除，只保留 3D 地图与出席图 */
  .geo-bar-wrap{display:none !important}
</style>
<script>
(function(){
  var doneGeo = false, doneAttend = false;
  function fixGeoHead(){
    var view = document.getElementById('view-geo');
    if(!view) return;
    var h3 = view.querySelector('.card-head h3');
    if(h3 && h3.textContent.indexOf('3D') >= 0) h3.textContent = '访客地理分布';
    doneGeo = true;
  }
  function fixAttend(){
    /* 「出席意向 · 按日统计」按需求移除；「出席比率」饼图占满整行 */
    var c = document.getElementById('chAttend');
    if(!c) return;
    var card = c.closest ? c.closest('.card') : null;
    if(card) card.style.display = 'none';
    var row = c.closest ? c.closest('.pie-row') : null;
    if(row) row.style.gridTemplateColumns = '1fr';
    doneAttend = true;
  }
  function loop(n){
    if(!doneGeo) fixGeoHead();
    if(!doneAttend) fixAttend();
    if((!doneGeo || !doneAttend) && n > 0) setTimeout(function(){ loop(n-1); }, 300);
  }
  loop(40);
})();
</script>`;

export async function onRequest(context) {
  /* 主站 /invite/admin.html 与独立站 /admin.html 共用本模块：按请求路径选静态资源位置 */
  const p = new URL(context.request.url).pathname.toLowerCase();
  const isInviteTree = p === '/invite' || p.indexOf('/invite/') === 0;
  return renderAdmin(context, isInviteTree ? '/invite/admin.html' : '/admin.html');
}
/** 同 renderInvite：assetPath 是 admin.html 在本项目 ASSETS 里的路径（独立站点传 '/admin.html'） */
export async function renderAdmin(context, assetPath) {
  const { request, env } = context;
  const url = new URL(request.url);

  const assetReq = new Request(new URL(assetPath, url.origin), request);
  const res = env.ASSETS ? await env.ASSETS.fetch(assetReq) : null;
  if (!res || !res.ok) {
    return new Response('邀请函后台缺失，请确认已部署请柬静态资源', { status: 404 });
  }
  let html = await res.text();

  /* 锚点注入：找不到锚点必须报错，而不是静默返回原串（refer 一升级就"改了不生效"）。
     before=true 插在闭合标签之前。 */
  function inject(tag, payload, before) {
    const re = new RegExp('<' + tag + '(\\s[^>]*)?>', 'i');
    const m = re.exec(html);
    if (!m) throw new Error('邀请函后台模板缺少锚点：' + tag);
    const at = before ? m.index : m.index + m[0].length;
    html = html.slice(0, at) + payload + html.slice(at);
  }

  /* 1) 免密：?token= 写入 localStorage（只保留安全字符，防注入） */
  const t = (url.searchParams.get('token') || '').replace(/[^0-9A-Za-z_\-.]/g, '').slice(0, 128);
  if (t) {
    const injectScript =
      '<script>(function(){try{localStorage.setItem("wed-admin-token",' + JSON.stringify(t) + ');}catch(e){}})();</script>';
    inject('head', injectScript);
    // 抹掉地址栏里的 token，避免留在浏览历史/被误分享
    inject('/head', '<script>(function(){try{history.replaceState(null,"",location.pathname);}catch(e){}})();</script>', true);
  }

  /* 2) 访问明细删除功能 + 地理视图微调（去竖向条形图 / 去「3D 地图」字样 / 去按日统计）
        ADMIN_FIX 定义在文件顶部，与本地预览 build/serve.js 共用同一份实现（M-06） */
  inject('/body', DEL_UI + ADMIN_FIX, true);

  return new Response(html, {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
  });
}
