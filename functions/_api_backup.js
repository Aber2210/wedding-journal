/** 备份域：导出到 R2 / 列表 / 下载；全量恢复 POST /api/restore（由 functions/api/[[path]].js 拆分，M-01） */
import {
  randHex, ok, fail, readBytesLimited
} from './_edge.js';
import {
  MAX_RESTORE_BODY, MAX_RESTORE_ROWS, TABLES, requireAuth
} from './_api_core.js';

async function handleBackup(h) {
  const { env, request, url, method, group, sub } = h;

    /* ===== 备份：把 D1 业务表导出一份 JSON 到 R2（只留最近 14 份） ===== */
    if (group === 'backup') {
      const { session, res: noAuth } = await requireAuth(env, request);
      if (noAuth) return noAuth;
      if (!env.INV_ASSETS) return fail('未配置 R2 存储：请绑定 INV_ASSETS', 501);

      const listBackups = async function () {
        const objs = [];
        let cursor;
        for (let i = 0; i < 3; i++) {
          const page = await env.INV_ASSETS.list({ prefix: 'b/', cursor: cursor });
          (page.objects || []).forEach(function (o) { objs.push(o); });
          if (!page.truncated) break;
          cursor = page.cursor;
        }
        return objs.sort(function (a, b) { return a.key < b.key ? 1 : -1; });
      };

      /* 取回备份文件本体：此前只有列表、没有下载，等于"备份了但拿不到"（见 F-12）。
         只放行本接口生成的备份文件名形态（b/backup-<ISO 去冒号点>.json），拒绝路径穿越与任意 b/ 对象。 */
      if (sub === 'download' && method === 'GET') {
        const key = String(url.searchParams.get('key') || '');
        if (!/^b\/backup-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.json$/.test(key)) {
          return fail('key 不合法', 400);
        }
        const obj = await env.INV_ASSETS.get(key);
        if (!obj) return fail('备份不存在', 404);
        const name = key.split('/').pop() || 'backup.json';
        return new Response(obj.body, {
          status: 200,
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'content-disposition': 'attachment; filename="' + name.replace(/[^0-9A-Za-z._-]/g, '_') + '"',
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
          },
        });
      }

      if (method === 'GET') {
        const objs = await listBackups();
        return ok({
          items: objs.slice(0, 20).map(function (o) {
            return { key: o.key, size: o.size, uploaded: (o.uploaded && o.uploaded.getTime) ? o.uploaded.getTime() : 0 };
          }),
        });
      }

      if (method === 'POST') {
        const tables = {};
        for (const t of ['records', 'invite_config', 'media', 'media_groups', 'guest_devices']) {
          try {
            const rs = await env.DB.prepare('SELECT * FROM ' + t).all();
            tables[t] = rs.results || [];
          } catch (e) { tables[t] = []; }
        }
        /* 管理员只导非敏感字段：绝不包含 salt / hash */
        try {
          const rs = await env.DB.prepare('SELECT id, name, color, sort, updated_at FROM admins').all();
          tables.admins = rs.results || [];
        } catch (e) { tables.admins = []; }

        const body = JSON.stringify({ v: 1, exportedAt: new Date().toISOString(), tables: tables });
        const key = 'b/backup-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json';
        await env.INV_ASSETS.put(key, body, {
          httpMetadata: { contentType: 'application/json' },
          customMetadata: { by: (session && session.name) || '' },
        });
        const objs = await listBackups();
        let pruned = 0;
        for (const o of objs.slice(14)) { try { await env.INV_ASSETS.delete(o.key); pruned++; } catch (e) { } }
        const counts = {};
        Object.keys(tables).forEach(function (k) { counts[k] = tables[k].length; });
        return ok({ key: key, size: body.length, pruned: pruned, counts: counts });
      }
      return fail('不支持该请求方法', 405);
    }

    /* ===== 全量恢复：单次 batch 事务替换业务表（替代客户端逐条删除+逐条写入的半恢复路径） ===== */
    if (group === 'restore') {
      if (method !== 'POST') return fail('不支持该请求方法', 405);
      const { res: noAuth } = await requireAuth(env, request);
      if (noAuth) return noAuth;
      if (!env.DB) return fail('未绑定 D1', 503);
      let raw;
      try {
        /* 备份可超过普通 64KB JSON 上限：单独用 8MB 流式限长读取 */
        raw = await readBytesLimited(request, MAX_RESTORE_BODY);
      } catch (e) {
        if (e && e.status === 413) return fail('备份文件过大（上限 8MB），请拆分后重试', 413);
        throw e;
      }
      let b;
      try { b = JSON.parse(new TextDecoder().decode(raw) || '{}'); } catch (e) { return fail('备份内容不是合法 JSON', 400); }
      if (!b || typeof b !== 'object' || !b.data || typeof b.data !== 'object' || Array.isArray(b.data)) {
        return fail('缺少 data 对象', 400);
      }
      const tableSet = new Set(TABLES);
      for (const k of Object.keys(b.data)) if (!tableSet.has(k)) return fail('未知表名: ' + k, 400);

      /* 保留原 _id（物品父子关系/流程关联宾客靠它），去掉 _id 存 data；按表顺序落 sort */
      const rowsOut = [];
      const seen = new Set();
      const counts = {};
      for (const tbl of TABLES) {
        const arr = b.data[tbl] || [];
        if (!Array.isArray(arr)) return fail('表 ' + tbl + ' 的数据必须是数组', 400);
        counts[tbl] = arr.length;
        for (let i = 0; i < arr.length; i++) {
          const row = arr[i];
          if (!row || typeof row !== 'object' || Array.isArray(row)) {
            return fail('表 ' + tbl + ' 第 ' + (i + 1) + ' 行格式不正确', 400);
          }
          const rec = Object.assign({}, row);
          let id = rec._id;
          delete rec._id;
          if (id == null || id === '') id = randHex(12);
          id = String(id).slice(0, 80);
          if (seen.has(id)) return fail('记录 id 重复: ' + id, 400);
          seen.add(id);
          if (rowsOut.length >= MAX_RESTORE_ROWS) return fail('备份记录过多（上限 ' + MAX_RESTORE_ROWS + ' 条）', 400);
          rowsOut.push({ id: id, tbl: tbl, data: JSON.stringify(rec), sort: i });
        }
      }
      /* 把快照里的 meta（cfg/tableNames/seeds/admins）合并进 settings 表：兼容缺少这些设置行的旧备份 */
      const metaPairs = [['cfg', b.cfg], ['tableNames', b.tableNames], ['seeds', b.seeds], ['admins', b.admins]];
      for (const pair of metaPairs) {
        const key = pair[0], val = pair[1];
        if (val === undefined || val === null) continue;
        let hit = null;
        for (const r of rowsOut) {
          if (r.tbl !== 'settings') continue;
          try { const o = JSON.parse(r.data); if (o && o['键'] === key) { hit = r; break; } } catch (e) { /* 忽略坏行 */ }
        }
        const valText = JSON.stringify(val);
        if (hit) {
          let o = {};
          try { o = JSON.parse(hit.data) || {}; } catch (e) { o = {}; }
          o['值'] = valText;
          hit.data = JSON.stringify(o);
        } else {
          rowsOut.push({ id: randHex(12), tbl: 'settings', data: JSON.stringify({ '键': key, '值': valText }), sort: rowsOut.length });
        }
      }

      /* 单批事务：先清空业务表，再按 19 行/条多值 INSERT（19×5=95 绑定参数，低于 D1 单查询 100 上限）。
         D1 batch 是事务：任一条失败整批回滚，不再出现「旧数据已删、新数据未写完」的半恢复。 */
      const stmts = [env.DB.prepare('DELETE FROM records')];
      const nowTs = Date.now();
      for (let i = 0; i < rowsOut.length; i += 19) {
        const part = rowsOut.slice(i, i + 19);
        const ph = part.map(function () { return '(?,?,?,?,?)'; }).join(',');
        const args = [];
        for (const r of part) args.push(r.id, r.tbl, r.data, r.sort, nowTs);
        stmts.push(env.DB.prepare('INSERT INTO records (id, tbl, data, sort, updated_at) VALUES ' + ph).bind(...args));
      }
      await env.DB.batch(stmts);
      return ok({ restored: rowsOut.length, counts: counts });
    }

  return null;
}

export { handleBackup };
