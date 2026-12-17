/** 请柬域：配置读写、素材上传/列表/删除；公开访问上报与回执（由 functions/api/[[path]].js 拆分，M-01） */
import {
  randHex, ok, fail, readBody, readFormLimited, rateLimited,
} from './_edge.js';
import {
  MAX_FORM_SLACK, MAX_IMAGE_UPLOAD, MAX_UPLOAD, currentSession, inviteCodeOk, maskIp, putRow, requireAuth,
} from './_api_core.js';

async function handleInvite(h) {
  const { env, request, url, method, group, sub } = h;

    /* ===== 请柬（邀请函） ===== */
    if (group === 'invite' && sub === 'config') {
      if (method === 'GET') {
        const row = await env.DB.prepare("SELECT value, updated_at FROM invite_config WHERE key = 'inviteConfig'").first();
        let cfg = {};
        if (row) { try { cfg = JSON.parse(row.value); } catch (e) { cfg = {}; } }
        if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) cfg = {};
        else cfg = Object.assign({}, cfg);
        /* 版本号：无历史 rev 的配置按 0 返回；前端回写时带 rev，服务端据此判定并发覆盖 */
        cfg.rev = Number(cfg.rev) || 0;
        /* 匿名请求必须剔除访问码：否则一条 curl 就能拿到码，
           /invite/ 的服务端门禁等于形同虚设。管理员（有效会话）才返回全集。 */
        const s = await currentSession(env, request);
        if (!s) {
          const had = !!String(cfg.accessCode || '').trim();
          delete cfg.accessCode;
          cfg.hasAccessCode = had;
        }
        return ok({ config: cfg, rev: cfg.rev, updated_at: row ? row.updated_at : 0 });
      }
      if (method === 'PUT') {
        const { res } = await requireAuth(env, request);
        if (res) return res;
        const b = await readBody(request);
        /* 配置必须是普通对象：收到 null/数组时直接 400。
           旧行为是归一成 {} 后覆盖，返回 200 但整份配置被清空。 */
        if (!b.config || typeof b.config !== 'object' || Array.isArray(b.config)) {
          return fail('config 必须是 JSON 对象', 400);
        }
        const next = Object.assign({}, b.config);
        const cur = await env.DB.prepare("SELECT value FROM invite_config WHERE key = 'inviteConfig'").first();
        let old = {};
        if (cur && cur.value) {
          try { old = JSON.parse(cur.value) || {}; } catch (e) { old = {}; }
        }
        if (!old || typeof old !== 'object' || Array.isArray(old)) old = {};
        const curRev = Number(old.rev) || 0;
        /* 乐观并发：调用方带了 rev 就必须与库内一致；不带 rev 的旧客户端照常放行（兼容） */
        const hasRev = Object.prototype.hasOwnProperty.call(next, 'rev') && next.rev !== undefined && next.rev !== null;
        if (hasRev && Number(next.rev) !== curRev) {
          return fail('配置已被其它设备修改，请刷新后重试', 409);
        }
        /* 若调用方没带 accessCode，保留库里已有的值 —— 防止“匿名读到的裁剪配置”
           被原样回写而静默清空访问码。 */
        if (!('accessCode' in next)) {
          if (old.accessCode) next.accessCode = old.accessCode;
        }
        next.rev = curRev + 1;
        await env.DB.prepare(
          `INSERT INTO invite_config (key, value, updated_at) VALUES ('inviteConfig', ?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
        ).bind(JSON.stringify(next), Date.now()).run();
        return ok({ rev: next.rev });
      }
    }

    /* ===== 请柬素材上传（存 R2，必须登录） =====
       三个接口：POST /api/invite/upload（上传）、GET /api/invite/assets（列表）、
       DELETE /api/invite/assets?key=…（删除）。文件通过 /invite/uploads/<key> 对外提供。 */
    if (group === 'invite' && (sub === 'upload' || sub === 'assets')) {
      const { session, res: noAuth } = await requireAuth(env, request);
      if (noAuth) return noAuth;
      if (!env.INV_ASSETS) {
        return fail('未配置 R2 存储：请在 Pages 项目里绑定 R2（绑定名 INV_ASSETS），见 README「请柬素材」', 501);
      }

      /* 允许的类型与体积上限（Workers 请求体上限 100MB） */
      const RULES = {
        /* heic 不在白名单：浏览器无法通用显示，见下方专门提示 */
        image: { ext: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif'], max: MAX_IMAGE_UPLOAD },
        audio: { ext: ['mp3', 'wav', 'm4a', 'ogg', 'aac'], max: 25 * 1024 * 1024 },
        /* 上限统一压到 25MB：Workers 内存 128MB，multipart 解析 + arrayBuffer 会翻倍占用，
           80MB 视频必然 OOM（1102）。更大的视频请走外链。 */
        video: { ext: ['mp4', 'webm', 'mov', 'm4v'], max: MAX_UPLOAD },
      };
      const EXT2MIME = {
        jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
        gif: 'image/gif', avif: 'image/avif',
        mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', ogg: 'audio/ogg', aac: 'audio/aac',
        mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', m4v: 'video/mp4',
      };

      if (sub === 'upload' && method === 'POST') {
        /* 先按 Content-Length 挡掉超大请求，再解析 multipart —— 顺序反了就等于没挡 */
        const clen = Number(request.headers.get('content-length') || 0);
        if (clen > MAX_UPLOAD + MAX_FORM_SLACK) return fail('文件过大（上限 25MB），请改用外链', 413);
        let form;
        try { form = await readFormLimited(request, MAX_UPLOAD + MAX_FORM_SLACK); }
        catch (e) {
          if (e && e.status === 413) return fail('文件过大（上限 25MB），请改用外链', 413);
          return fail('不是合法的上传请求（需要 multipart/form-data）');
        }
        const file = form.get('file');
        if (!file || typeof file === 'string') return fail('缺少文件');
        const name = String(file.name || 'asset');
        const ext = (name.split('.').pop() || '').toLowerCase();
        if (ext === 'heic' || ext === 'heif') {
          return fail('不支持 HEIC/HEIF：浏览器无法通用显示。iPhone 请在「设置 → 相机 → 格式」选择「兼容性最佳」，或先导出为 JPEG 再上传');
        }
        const rule = RULES[Object.keys(RULES).find((k) => RULES[k].ext.indexOf(ext) >= 0) || ''];
        if (!rule) return fail('不支持的文件类型：.' + (ext || '?') + '（图片/音频/视频：jpg png webp gif mp3 wav mp4 webm mov 等）');
        if (file.size && file.size > rule.max) {
          return fail('文件过大（' + (file.size / 1048576).toFixed(1) + 'MB），上限 ' + (rule.max / 1048576) + 'MB');
        }
        const d = new Date();
        const ym = String(d.getFullYear()).slice(-2) + ('0' + (d.getMonth() + 1)).slice(-2);
        const key = 'u/' + ym + '/' + randHex(10) + '.' + ext;
        await env.INV_ASSETS.put(key, await file.arrayBuffer(), {
          httpMetadata: { contentType: EXT2MIME[ext] || 'application/octet-stream' },
          customMetadata: { name: name.slice(0, 120), by: (session && session.name) || '' },
        });
        return ok({ key: key, url: '/invite/uploads/' + key, size: file.size, name: name });
      }

      if (sub === 'assets' && method === 'GET') {
        /* R2 list 单页最多 1000 条且不带 cursor 就会静默截断，必须翻到底 */
        const objs = [];
        let cursor;
        for (let i = 0; i < 10; i++) {
          const page = await env.INV_ASSETS.list({ prefix: 'u/', cursor });
          (page.objects || []).forEach(function (o) { objs.push(o); });
          if (!page.truncated) break;
          cursor = page.cursor;
        }
        const items = objs
          .map(function (o) {
            return {
              key: o.key, url: '/invite/uploads/' + o.key,
              size: o.size, uploaded: (o.uploaded && o.uploaded.getTime) ? o.uploaded.getTime() : 0,
            };
          })
          .sort(function (a, b) { return (b.uploaded || 0) - (a.uploaded || 0); });
        return ok({ items: items });
      }

      if (sub === 'assets' && method === 'DELETE') {
        const key = String(url.searchParams.get('key') || '');
        if (key.indexOf('u/') !== 0) return fail('key 不合法');
        /* key 边界：同一个 u/ 前缀下还有媒体库的原图与缩略图。请柬素材接口
           不能把它们删掉——那会让媒体库留下"点开 404"的孤儿行。 */
        const used = await env.DB.prepare('SELECT id FROM media WHERE r2key = ? OR thumb_key = ?').bind(key, key).first();
        if (used) return fail('该 key 仍被媒体库引用，请在媒体库里删除', 409);
        /* 请柬配置（相册/封面/主图/印章）直接引用上传 key，删了会让线上请柬图裂 */
        const cfgRow = await env.DB.prepare("SELECT value FROM invite_config WHERE key = 'inviteConfig'").first();
        if (cfgRow && cfgRow.value && String(cfgRow.value).indexOf(key) >= 0) {
          return fail('该素材仍被请柬配置引用，请先在「请柬设置」里替换', 409);
        }
        await env.INV_ASSETS.delete(key);
        return ok({ key: key });
      }

      return fail('不支持该请求方法', 405);
    }


    // 公开：记录访问（refer 请柬）
    if (group === 'visit' && method === 'POST') {
      if (rateLimited(request, 'visit', 60, 60 * 1000)) return fail('访问过于频繁', 429);
      if (!(await inviteCodeOk(env, request))) return fail('请先通过请柬访问码验证', 403);
      const b = await readBody(request);
      let extra = '';
      try { extra = JSON.stringify(b.extra || {}).slice(0, 2000); } catch (e) { extra = '{}'; }
      await env.DB.prepare(
        'INSERT INTO visits (id, ip, ua, ref, time, extra, country, city) VALUES (?,?,?,?,?,?,?,?)'
      ).bind(
        randHex(12),
        /* 去标识化后再落库（个保法最小必要原则） */
        maskIp(request.headers.get('cf-connecting-ip') || (request.headers.get('x-forwarded-for') || '').split(',')[0] || ''),
        (request.headers.get('user-agent') || '').slice(0, 300),
        String(b.ref || '').slice(0, 200),
        new Date().toISOString(),
        extra,
        (request.cf && request.cf.country) || '',
        (request.cf && request.cf.city) || ''
      ).run();
      /* 保留期 90 天：约 1% 的写入顺带清理一次，避免每次请求都产生额外写入 */
      if (Math.random() < 0.01) {
        const cutoff = new Date(Date.now() - 90 * 24 * 3600 * 1000).toISOString();
        try { await env.DB.prepare('DELETE FROM visits WHERE time < ?').bind(cutoff).run(); } catch (e) { /* 清理失败不影响主流程 */ }
      }
      return ok();
    }

    // 公开：提交回执 / 祝福（写入业务表 rsvp，供「请柬数据」页读取）
    if (group === 'rsvp' && method === 'POST') {
      if (rateLimited(request, 'rsvp', 10, 60 * 1000)) return fail('提交过于频繁，请稍后再试', 429);
      if (!(await inviteCodeOk(env, request))) return fail('请先通过请柬访问码验证', 403);
      const b = await readBody(request);
      const name = String(b.name || '').trim().slice(0, 40);
      if (!name) return fail('请填写姓名');
      /* 人数上限 20：前端「4 人及以上」曾一律按 4 存，桌数与餐标会少算 */
      const n = Math.floor(Number(b.count));
      const count = isNaN(n) ? 1 : Math.max(1, Math.min(20, n));
      /* 枚举统一为 出席 / 缺席 / 待定。旧版写的是「不出席」，
         主应用只认「缺席」，导致缺席统计恒为 0、入名单被标成待确认。 */
      const attend = b.attend === 'yes' ? '出席' : (b.attend === 'no' ? '缺席' : '待定');
      const data = {
        姓名: name,
        人数: count,
        出席: attend,
        留言: String(b.msg || '').slice(0, 500),
        /* 固定按北京时间取日期：UTC 会在 00:00-08:00 把回执记成前一天 */
        时间: new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10),
        来源: '请柬',
      };
      await putRow(env, 'rsvp', randHex(12), data, Date.now());
      return ok();
    }

  return null;
}

export { handleInvite };
