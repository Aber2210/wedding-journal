/** 统计域：stats / feed / geo / export / visit-del（refer 后台兼容接口）（由 functions/api/[[path]].js 拆分，M-01） */
import {
  ok, fail,
} from './_edge.js';
import {
  COUNTRY_CN, adminTokenValue, checkAdminToken, csvCell, listRows, normRsvp,
} from './_api_core.js';

async function handleStats(h) {
  const { env, request, url, method, group, cors } = h;

    /* ===== refer 后台兼容接口（?token= 鉴权） ===== */
    if (group === 'stats' || group === 'feed' || group === 'geo' || group === 'export' || group === 'visit-del') {
      /* 未配置密钥时明确报 503，而不是拿内置默认值放行 */
      if (!adminTokenValue(env)) return fail('未配置 ADMIN_TOKEN（至少 16 位），后台接口不可用', 503);
      if (!(await checkAdminToken(env, request))) return fail('无权限或令牌已失效', 403);

      /* 删除访问记录：清理测试数据时用（单条 / 按 IP / 清空全部）。
         只允许 DELETE —— 旧版 GET 也能删，会被 <img> 预取或误点触发。 */
      if (group === 'visit-del') {
        if (method !== 'DELETE') return fail('不支持该请求方法', 405);
        const id = url.searchParams.get('id');
        const ip = url.searchParams.get('ip');
        const all = url.searchParams.get('all');
        let r;
        if (id) r = await env.DB.prepare('DELETE FROM visits WHERE id = ?').bind(id).run();
        else if (ip) r = await env.DB.prepare('DELETE FROM visits WHERE ip = ?').bind(ip).run();
        else if (all === '1') r = await env.DB.prepare('DELETE FROM visits').run();
        else return fail('需要 id / ip / all=1 之一');
        return ok({ deleted: (r && r.meta && r.meta.changes) || 0 });
      }

      if (group === 'stats') {
        const rsvp = await listRows(env, 'rsvp');
        const vs = await env.DB.prepare('SELECT * FROM visits ORDER BY time DESC LIMIT 500').all();
        const visits = vs.results || [];
        /* 独立访客必须由 SQL 全表统计：用 LIMIT 500 的明细去重会严重少算 */
        const totalRow = await env.DB.prepare('SELECT COUNT(*) AS c, COUNT(DISTINCT ip) AS u FROM visits').first();
        const total = (totalRow && totalRow.c) || visits.length;
        const uniqCount = (totalRow && totalRow.u) || 0;
        const rows = rsvp.map(normRsvp);
        const yes = rows.filter(function (r) { return r.attend === 'yes'; });
        const guests = yes.reduce(function (s, r) { return s + (Number(r.count) || 0); }, 0);
        return ok({
          summary: {
            /* 新版看板字段 */
            total: total,
            uniqueIps: uniqCount,
            /* 明细只回了最近 500 条，前端可据此标注"按日统计为近似值" */
            truncated: total > visits.length,
            rsvpCount: rows.length,
            attendCount: yes.length,
            guests: guests,
            /* 旧字段保留，避免其它调用方 500 */
            attendYes: yes.length,
            guestCount: guests,
            visitCount: total,
          },
          rsvps: rows,
          visits,
        });
      }
      if (group === 'feed') {
        const rsvp = (await listRows(env, 'rsvp')).map(normRsvp);
        const vs = await env.DB.prepare('SELECT * FROM visits ORDER BY time DESC LIMIT 200').all();
        const items = [
          ...rsvp.map((r) => ({ kind: 'rsvp', name: r.name, msg: r.msg, time: r.time, attend: r.attend, count: r.count })),
          ...(vs.results || []).map((v) => ({ kind: 'visit', ip: v.ip, ua: v.ua, time: v.time, city: v.city || '' })),
        ];
        return ok({ items, feed: items });
      }
      if (group === 'geo') {
        /* 交给 SQL 聚合：旧实现把整表读进内存再计数，访客上万时是故障点 */
        const rs = await env.DB.prepare(
          "SELECT COALESCE(NULLIF(city,''), NULLIF(country,''), '未知') AS name, country, COUNT(*) AS count " +
          'FROM visits GROUP BY name, country ORDER BY count DESC'
        ).all();
        /* 前端按 "China · " 前缀区分国内/海外，这里补上，否则全部被判成海外；
           只有国家码没有城市时把国家码映射成中文名（CN→中国），不再出现 "China · CN" */
        const items = (rs.results || []).map(function (r) {
          const cc = String(r.country || '').toUpperCase();
          let raw = String(r.name || '未知');
          if (raw === String(r.country || '')) raw = COUNTRY_CN[cc] || raw;
          const isCn = cc === 'CN' && raw !== '未知';
          const label = (isCn ? 'China · ' : '') + raw;
          return { name: label, label: label, count: r.count, value: r.count };
        });
        return ok({ geo: { items, points: [] }, items, points: [] });
      }
      if (group === 'export') {
        const t = url.searchParams.get('t') || 'rsvp';
        let csv = '';
        if (t === 'rsvp') {
          const rows = (await listRows(env, 'rsvp')).map(normRsvp);
          csv = '姓名,人数,出席,留言,时间\n' + rows.map((r) =>
            [r.name, r.count, r.attend === 'yes' ? '出席' : (r.attend === 'no' ? '缺席' : '待定'), r.msg, r.time]
              .map(csvCell).join(',')
          ).join('\n');
        } else {
          const vs = await env.DB.prepare('SELECT * FROM visits ORDER BY time DESC LIMIT 20000').all();
          csv = '时间,IP,UA,城市\n' + (vs.results || []).map((v) =>
            [v.time, v.ip, v.ua, v.city || ''].map(csvCell).join(',')
          ).join('\n');
        }
        const fname = t === 'rsvp' ? 'rsvp.csv' : 'visits.csv';
        return new Response('\ufeff' + csv, {
          status: 200,
          headers: {
            'content-type': 'text/csv; charset=utf-8',
            'cache-control': 'no-store',
            'content-disposition': 'attachment; filename="' + fname + '"',
            ...cors,
          },
        });
      }
    }

  return null;
}

export { handleStats };
