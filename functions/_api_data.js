/** 业务数据域：/api/data 通用记录 CRUD（由 functions/api/[[path]].js 拆分，M-01） */
import {
  randHex, ok, fail, readBody
} from './_edge.js';
import {
  TABLES, listRows, putRow, requireAuth
} from './_api_core.js';

async function handleData(h) {
  const { env, request, url, method, group } = h;

    /* ===== 业务数据 ===== */
    if (group === 'data') {
      const { res } = await requireAuth(env, request);
      if (res) return res;

      if (method === 'GET') {
        const tbl = url.searchParams.get('tbl') || '';
        const rows = await listRows(env, tbl);
        if (!rows) return fail('未知表名: ' + tbl, 400);
        return ok({ rows });
      }
      if (method === 'POST') {
        const b = await readBody(request);
        const tbl = b.tbl || '';
        if (TABLES.indexOf(tbl) < 0) return fail('未知表名', 400);
        /* data 必须是普通对象：写入字符串/数组会让该表之后无法读取 */
        if (b.data != null && (typeof b.data !== 'object' || Array.isArray(b.data))) {
          return fail('data 必须是 JSON 对象', 400);
        }
        const id = String(b.id || randHex(12));
        if (b.id) {
          /* 显式指定 id（备份恢复）时，不允许覆盖其它表的同 id 记录 */
          const dup = await env.DB.prepare('SELECT tbl FROM records WHERE id = ?').bind(id).first();
          if (dup && dup.tbl !== tbl) return fail('id 已被其它表占用', 409);
        }
        await putRow(env, tbl, id, b.data || {}, Number(b.sort) || Date.now());
        return ok({ id });
      }
      if (method === 'PUT') {
        const b = await readBody(request);
        const tbl = b.tbl || '';
        if (TABLES.indexOf(tbl) < 0 || !b.id) return fail('参数不完整', 400);
        if (b.data != null && (typeof b.data !== 'object' || Array.isArray(b.data))) {
          return fail('data 必须是 JSON 对象', 400);
        }
        /* 前端 updRow 只发被改动的字段，因此服务端必须做字段级合并。
           合并用单条 SQL 的 json_set 原子完成：旧实现「读旧 JSON → JS 合并 → 整行写回」
           在两个并发 PUT 改不同字段时会互相覆盖（读改写竞态）。
           json_set 对 null 是「置为 null」而非删除，和 Object.assign 语义一致。 */
        const cur = await env.DB.prepare('SELECT tbl, data, sort FROM records WHERE id = ?').bind(String(b.id)).first();
        if (!cur) return fail('记录不存在', 404);
        if (cur.tbl !== tbl) return fail('记录不属于该表', 409);
        const patch = (b.data && typeof b.data === 'object') ? b.data : {};
        const keys = Object.keys(patch);
        if (!keys.length) return ok({ id: b.id });
        let validObj = false;
        try { const o = JSON.parse(cur.data); validObj = !!(o && typeof o === 'object' && !Array.isArray(o)); } catch (e) { validObj = false; }
        if (!validObj) {
          /* 历史脏行（非对象/非法 JSON）：沿用旧容错，按空对象重建 */
          await putRow(env, tbl, String(b.id), Object.assign({}, patch), cur.sort);
          return ok({ id: b.id });
        }
        const pathOf = function (k) {
          const p = '$."' + String(k).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
          return "'" + p.replace(/'/g, "''") + "'";
        };
        const exprs = [];
        const args = [];
        for (const k of keys) {
          exprs.push(pathOf(k) + ', json(?)');
          let v = patch[k];
          if (v === undefined) v = null;
          const jtxt = JSON.stringify(v);
          args.push(jtxt === undefined ? 'null' : jtxt);
        }
        const r = await env.DB.prepare(
          'UPDATE records SET data = json_set(data, ' + exprs.join(', ') + '), updated_at = ? WHERE id = ? AND tbl = ?'
        ).bind(...args, Date.now(), String(b.id), tbl).run();
        if (r && r.meta && r.meta.changes === 0) return fail('记录不存在', 404);
        return ok({ id: b.id });
      }
      if (method === 'DELETE') {
        const tbl = url.searchParams.get('tbl') || '';
        const id = url.searchParams.get('id') || '';
        if (TABLES.indexOf(tbl) < 0 || !id) return fail('参数不完整', 400);
        const r = await env.DB.prepare('DELETE FROM records WHERE id = ? AND tbl = ?').bind(id, tbl).run();
        if (r && r.meta && r.meta.changes === 0) return fail('记录不存在', 404);
        return ok();
      }
      return fail('不支持该请求方法', 405);
    }

  return null;
}

export { handleData };
