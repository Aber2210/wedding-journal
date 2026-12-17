/** 媒体中心域：上传、分组、排序、可见性、回收站、签名直出、导入（由 functions/api/[[path]].js 拆分，M-01） */
import {
  randHex, safeEqual, ok, fail, hmacHex, readBody, readFormLimited, rateLimited,
} from './_edge.js';
import {
  MAX_FORM_SLACK, MAX_IMAGE_UPLOAD, MAX_THUMB_UPLOAD, MAX_UPLOAD, dropRelocatedOld, inviteCfg, inviteCodeOk, mediaOut, purgeExpiredMedia, relocateMedia, requireAuth, rollbackRelocated,
} from './_api_core.js';

async function handleMedia(h) {
  const { env, request, url, seg, method, group, sub, context } = h;

    /* ===== 媒体中心：R2 存文件，D1 存元数据（分组 / 排序 / 重命名 / 可见性） =====
       设计参考 Immich（相册 + 网格）、Lychee（拖拽排序）、PhotoPrism（类型筛选）：
       文件本体始终在 R2，D1 只放可改的元数据，所以改名/分组/拖动都不触碰对象。 */
    if (group === 'media') {
      /* 私密素材直出：靠 HMAC 签名，必须放在鉴权之前（<img> 带不了 Authorization） */
      if (sub === 'file' && method === 'GET') {
        const mid = String(seg[2] || '');
        const exp = Number(url.searchParams.get('e') || 0);
        const sig = String(url.searchParams.get('s') || '');
        const secret = String(env.ADMIN_TOKEN || '');
        if (!mid || !exp) return new Response('bad request', { status: 400 });
        if (exp < Date.now()) return new Response('link expired', { status: 403 });
        if (secret.length < 16) return new Response('media signing not configured', { status: 503 });
        const want = await hmacHex(secret, mid + '.' + exp);
        if (!safeEqual(sig, want)) return new Response('forbidden', { status: 403 });
        const wantThumb = url.searchParams.get('t') === '1';
        const row = await env.DB.prepare('SELECT r2key, thumb_key, mime FROM media WHERE id = ?').bind(mid).first();
        if (!row) return new Response('not found', { status: 404 });
        const objKey = wantThumb && row.thumb_key ? row.thumb_key : row.r2key;
        const obj = await env.INV_ASSETS.get(objKey);
        if (!obj) return new Response('not found', { status: 404 });
        const h = new Headers();
        h.set('content-type', (wantThumb && row.thumb_key) ? 'image/jpeg'
          : (row.mime || (obj.httpMetadata && obj.httpMetadata.contentType) || 'application/octet-stream'));
        h.set('cache-control', 'private, max-age=3600');
        h.set('x-content-type-options', 'nosniff');
        h.set('content-security-policy', "default-src 'none'; sandbox");
        return new Response(obj.body, { status: 200, headers: h });
      }

      /* ---------- 宾客上传：不需要登录，但必须已通过请柬访问码 ---------- */
      if (sub === 'guest-config' && method === 'GET') {
        const cfg = await inviteCfg(env);
        return ok({
          enabled: !!cfg.guestUpload,
          moderate: cfg.guestModerate !== false,
          groupId: cfg.guestGroupId || '',
          hasCode: !!String(cfg.accessCode || '').trim(),
        });
      }
      if (sub === 'guest' && method === 'POST') {
        if (!env.INV_ASSETS) return fail('未配置 R2 存储', 501);
        /* 必须在 formData() 之前按 Content-Length 挡住：isUpload 把它排除在 64KB 检查外，
           少了这道闸门，几十 MB 的请求体会先被完整读入并解析完 multipart 才被拒绝。 */
        const gclen = Number(request.headers.get('content-length') || 0);
        if (gclen > MAX_UPLOAD + MAX_FORM_SLACK) return fail('文件过大（上限 25MB），请换小一点的图片', 413);
        if (rateLimited(request, 'guest-up', 10, 60 * 1000)) return fail('上传过于频繁，请稍后再试', 429);
        const cfg = await inviteCfg(env);
        if (!cfg.guestUpload) return fail('新人还没有开启宾客上传', 403);
        if (!(await inviteCodeOk(env, request))) return fail('请先从请柬入口进入再上传', 403);

        let form;
        try { form = await readFormLimited(request, MAX_UPLOAD + MAX_FORM_SLACK); }
        catch (e) {
          if (e && e.status === 413) return fail('文件过大（上限 25MB），请换小一点的图片', 413);
          return fail('不是合法的上传请求');
        }
        const file = form.get('file');
        if (!file || typeof file === 'string') return fail('缺少文件');
        const ext = String(file.name || '').split('.').pop().toLowerCase();
        if (ext === 'heic' || ext === 'heif') return fail('不支持 HEIC/HEIF，请改用 JPEG');
        /* 只收图片：上传页的 accept 与预览/缩略图链路都只处理图片，
           服务端保留视频白名单会造成"前端拒、后端收"的口径分裂（见 F-11）。
           宾客想分享视频请直接发给新人。 */
        const kind = ({ jpg: 'image', jpeg: 'image', png: 'image', webp: 'image', gif: 'image', avif: 'image' })[ext];
        if (!kind) return fail('只支持图片（jpg / png / webp / gif / avif）');
        const max = MAX_IMAGE_UPLOAD;
        if (file.size && file.size > max) return fail('文件过大（上限 ' + (max / 1048576) + 'MB）');

        const sha = String(form.get('sha256') || '').trim().toLowerCase();
        if (/^[0-9a-f]{64}$/.test(sha)) {
          const dup = await env.DB.prepare('SELECT * FROM media WHERE sha256 = ? AND deleted_at IS NULL LIMIT 1').bind(sha).first();
          if (dup) return ok({ duplicate: true, pending: dup.status === 'pending' });
        }

        /* ---- 防滥用：设备指纹 + 双重配额 + 黑名单 ---- */
        const devRaw = String(form.get('device') || '').trim().slice(0, 64);
        const devHash = devRaw ? await hmacHex(String(env.ADMIN_TOKEN || 'x'), 'dev:' + devRaw) : '';
        const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0);
        const dayTs = dayStart.getTime();
        const deviceCap = Number(cfg.guestDeviceCap) || 30;
        const dailyCap = Number(cfg.guestDailyCap) || 200;

        if (devHash) {
          const dev = await env.DB.prepare('SELECT blocked FROM guest_devices WHERE token = ?').bind(devHash).first();
          if (dev && dev.blocked) return fail('这台设备已被限制上传，请联系新人', 403);
          const mine = await env.DB.prepare(
            'SELECT COUNT(*) AS c FROM media WHERE device = ? AND created_at >= ?'
          ).bind(devHash, dayTs).first();
          if ((mine && mine.c) >= deviceCap) {
            return fail('这台设备今天已上传 ' + deviceCap + ' 张，明天再来吧', 429);
          }
        }
        const todayAll = await env.DB.prepare(
          "SELECT COUNT(*) AS c FROM media WHERE source = 'guest' AND created_at >= ?"
        ).bind(dayTs).first();
        if ((todayAll && todayAll.c) >= dailyCap) {
          return fail('今天宾客上传已达上限（' + dailyCap + ' 张），请明天再来', 429);
        }

        const moderate = cfg.guestModerate !== false;
        let gid = String(cfg.guestGroupId || '').trim() || null;
        /* 配置指向的分组可能已被删除：回落到未分组，而不是把照片挂到不存在分组下（列表按组筛选会消失） */
        if (gid) {
          const gRow = await env.DB.prepare('SELECT id FROM media_groups WHERE id = ?').bind(gid).first();
          if (!gRow) gid = null;
        }
        const who = String(form.get('name') || '').trim().slice(0, 20) || '宾客';
        const w = Number(form.get('w') || 0) || null;
        const h = Number(form.get('h') || 0) || null;
        const takenAt = Number(form.get('takenAt') || 0) || null;
        const nowTs = Date.now();
        const d = new Date();
        const ym = String(d.getFullYear()).slice(-2) + ('0' + (d.getMonth() + 1)).slice(-2);
        const base = 'u/' + ym + '/' + randHex(10);
        const key = base + '.' + ext;
        let thumbKey = null;
        try {
          await env.INV_ASSETS.put(key, await file.arrayBuffer(), {
            httpMetadata: { contentType: ({ jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
              gif: 'image/gif', avif: 'image/avif' })[ext] || 'application/octet-stream' },
            customMetadata: { name: '宾客上传·' + who, by: who },
          });
          const thumb = form.get('thumb');
          if (thumb && typeof thumb !== 'string' && thumb.size && thumb.size <= MAX_THUMB_UPLOAD) {
            thumbKey = base + '.thumb.jpg';
            await env.INV_ASSETS.put(thumbKey, await thumb.arrayBuffer(), { httpMetadata: { contentType: 'image/jpeg' } });
          }
          const id = randHex(10);
          const ord = await env.DB.prepare('SELECT COALESCE(MAX(sort), -1) + 1 AS n FROM media WHERE group_id IS ?').bind(gid).first();
          /* C-05：配额校验与入库合并为一条 INSERT ... SELECT ... WHERE，
             由 SQLite 单语句原子执行，消除「先 COUNT 再 INSERT」并发超发窗口。
             前面两次预检查仍保留，用于给出更准确的错误文案（设备超限 / 全站超限）。 */
          const ins = await env.DB.prepare(
            `INSERT INTO media (id, r2key, thumb_key, name, group_id, kind, mime, size, width, height, sort, visibility, status, uploader, taken_at, sha256, device, source, created_at, updated_at)
             SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?
             WHERE (? IS NULL OR (SELECT COUNT(*) FROM media WHERE device = ? AND created_at >= ?) < ?)
               AND (SELECT COUNT(*) FROM media WHERE source = 'guest' AND created_at >= ?) < ?`
          ).bind(
            id, key, thumbKey, '宾客·' + who, gid, kind, '', file.size || 0, w, h,
            (ord && ord.n) || 0, 'public', moderate ? 'pending' : 'approved', who, takenAt, sha || null,
            devHash || null, 'guest', nowTs, nowTs,
            devHash || null, devHash || null, dayTs, deviceCap,
            dayTs, dailyCap
          ).run();
          if (!ins.meta || !ins.meta.changes) {
            /* 并发下名额刚被占满：与写库失败同样清掉刚上传的对象，再返回 429 */
            try { await env.INV_ASSETS.delete(key); } catch (x) { }
            if (thumbKey) { try { await env.INV_ASSETS.delete(thumbKey); } catch (x) { } }
            return fail('今天的上传名额刚被占满，请稍后再试', 429);
          }
          if (devHash) {
            /* 设备计数只影响配额，失败不应让已入库的上传整体报错 */
            try {
              await env.DB.prepare(
                `INSERT INTO guest_devices (token, uploads, blocked, created_at, updated_at) VALUES (?,1,0,?,?)
                 ON CONFLICT(token) DO UPDATE SET uploads = uploads + 1, updated_at = excluded.updated_at`
              ).bind(devHash, nowTs, nowTs).run();
            } catch (e) { /* 忽略 */ }
          }
          return ok({ pending: moderate, id: id });
        } catch (e) {
          /* R2 已写入但入库失败：清掉刚写的对象，避免留下无记录的孤儿文件（旧实现直接 500 残留） */
          try { await env.INV_ASSETS.delete(key); } catch (x) { }
          if (thumbKey) { try { await env.INV_ASSETS.delete(thumbKey); } catch (x) { } }
          throw e;
        }
      }

      const { session, res: noAuth } = await requireAuth(env, request);
      if (noAuth) return noAuth;
      if (!env.INV_ASSETS) {
        return fail('未配置 R2 存储：请在 Pages 项目里绑定 R2（绑定名 INV_ASSETS），见 README「媒体中心」', 501);
      }

      const now = Date.now();
      const EXT2KIND = {
        jpg: 'image', jpeg: 'image', png: 'image', webp: 'image', gif: 'image', avif: 'image',
        mp3: 'audio', wav: 'audio', m4a: 'audio', ogg: 'audio', aac: 'audio', flac: 'audio',
        mp4: 'video', webm: 'video', mov: 'video', m4v: 'video',
      };
      const KIND_MAX = { image: MAX_IMAGE_UPLOAD, audio: MAX_UPLOAD, video: MAX_UPLOAD, file: 10 * 1024 * 1024 };
      const ITEM_MIME = {
        jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
        avif: 'image/avif',
        mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', ogg: 'audio/ogg', aac: 'audio/aac', flac: 'audio/flac',
        mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', m4v: 'video/mp4',
      };

      /* ---------- 一次性修复：把「已删但仍在公开前缀」的对象搬回回收站 ----------
         旧版「导入 R2 素材」会把 x/ 行按 visibility 搬回 u/，已删照片因此重新可公开访问。
         代码侧已修，但线上存量需要一次搬迁；此接口可重复执行（只处理 deleted_at 非空且
         前缀不在 x/ 的行）。 */
      if (sub === 'repair-trash' && method === 'POST') {
        const rows = await env.DB.prepare(
          "SELECT id, r2key, thumb_key FROM media WHERE deleted_at IS NOT NULL AND r2key NOT LIKE 'x/%' LIMIT 500"
        ).all();
        let repaired = 0, failed = 0;
        for (const r of (rows.results || [])) {
          let moved = null;
          try {
            moved = await relocateMedia(env, r, 'x/');
            if (!moved) { failed++; continue; }
            await env.DB.prepare(
              'UPDATE media SET r2key = ?, thumb_key = COALESCE(?, thumb_key), updated_at = ? WHERE id = ?'
            ).bind(moved.r2key, moved.thumbKey === undefined ? null : moved.thumbKey, Date.now(), r.id).run();
            await dropRelocatedOld(env, moved);
            repaired++;
          } catch (e) { await rollbackRelocated(env, moved); failed++; }
        }
        return ok({ scanned: (rows.results || []).length, repaired: repaired, failed: failed });
      }

      /* ---------- 列表 ---------- */
      if (!sub && method === 'GET') {
        /* 机会式清理超期回收站对象（Pages 无 Cron Trigger）：按 5% 概率顺带触发，
           避免每次列表请求都多一次 SELECT；清理失败不影响列表。 */
        if (Math.random() < 0.05) {
          const purgeJob = purgeExpiredMedia(env, 30, 50).catch(function () { /* 忽略 */ });
          if (context && typeof context.waitUntil === 'function') context.waitUntil(purgeJob);
          else await purgeJob;
        }
        const gid = url.searchParams.get('group');
        const kind = url.searchParams.get('kind');
        const vis = url.searchParams.get('visibility');
        const q = String(url.searchParams.get('q') || '').trim();
        const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit') || 60)));
        const offset = Math.max(0, Number(url.searchParams.get('offset') || 0));
        const trash = url.searchParams.get('trash') === '1';
        const statusQ = String(url.searchParams.get('status') || '');
        let where = 'WHERE 1=1';
        const args = [];
        if (trash) where += ' AND deleted_at IS NOT NULL';
        else where += ' AND deleted_at IS NULL';
        if (!trash) {
          if (statusQ === 'pending') where += " AND status = 'pending'";
          else if (statusQ !== 'all') where += " AND status = 'approved'";
        }
        if (gid === 'none') where += ' AND group_id IS NULL';
        else if (gid) { where += ' AND group_id = ?'; args.push(gid); }
        if (kind && kind !== 'all') { where += ' AND kind = ?'; args.push(kind); }
        if (vis === 'public' || vis === 'private') { where += ' AND visibility = ?'; args.push(vis); }
        if (url.searchParams.get('fav') === '1') where += ' AND fav = 1';
        if (q) { where += ' AND (name LIKE ? OR IFNULL(note, \'\') LIKE ?)'; args.push('%' + q + '%', '%' + q + '%'); }
        const cntRow = await env.DB.prepare('SELECT COUNT(*) AS c FROM media ' + where).bind(...args).first();
        const rs = await env.DB.prepare(
          'SELECT * FROM media ' + where + (trash ? ' ORDER BY deleted_at DESC' : ' ORDER BY sort ASC, created_at DESC') + ' LIMIT ? OFFSET ?'
        ).bind(...args, limit, offset).all();
        const items = await Promise.all((rs.results || []).map(function (r) { return mediaOut(env, r, now); }));
        return ok({ items: items, total: (cntRow && cntRow.c) || 0, limit: limit, offset: offset });
      }

      /* ---------- 上传（multipart，单文件） ---------- */
      if (sub === 'upload' && method === 'POST') {
        const clen = Number(request.headers.get('content-length') || 0);
        if (clen > MAX_UPLOAD + MAX_FORM_SLACK) return fail('文件过大（上限 25MB），更大的视频请用外链', 413);
        let form;
        try { form = await readFormLimited(request, MAX_UPLOAD + MAX_FORM_SLACK); }
        catch (e) {
          if (e && e.status === 413) return fail('文件过大（上限 25MB），更大的视频请用外链', 413);
          return fail('不是合法的上传请求（需要 multipart/form-data）');
        }
        const file = form.get('file');
        if (!file || typeof file === 'string') return fail('缺少文件');
        const ext = String(file.name || '').split('.').pop().toLowerCase();
        /* HEIC/HEIF 只有部分 Safari 能解码：存下来在宾客的 Chrome/安卓上就是破图，
           宁可在上传时明确拒绝，也不要让人以为传成功了。 */
        if (ext === 'heic' || ext === 'heif') {
          return fail('不支持 HEIC/HEIF：浏览器无法通用显示。iPhone 请在「设置 → 相机 → 格式」选择「兼容性最佳」，或先在相册导出为 JPEG 再上传');
        }
        const kind = EXT2KIND[ext];
        if (!kind) return fail('不支持的文件类型：.' + (ext || '?') + '（图片 jpg/png/webp/gif/avif，音频 mp3/wav/m4a，视频 mp4/webm/mov）');
        if (file.size && file.size > KIND_MAX[kind]) {
          return fail('文件过大（' + (file.size / 1048576).toFixed(1) + 'MB），' + kind + ' 上限 ' + (KIND_MAX[kind] / 1048576) + 'MB');
        }
        const gid = String(form.get('groupId') || '').trim() || null;
        /* 与 PATCH 一致：分组必须存在，否则会产生挂在不存在分组下的记录（按组筛选时消失） */
        if (gid) {
          const gRow = await env.DB.prepare('SELECT id FROM media_groups WHERE id = ?').bind(gid).first();
          if (!gRow) return fail('分组不存在', 404);
        }
        const vis = String(form.get('visibility') || '') === 'private' ? 'private' : 'public';
        /* 内容指纹：同一张图重复上传时直接返回已有记录，不写第二份 R2 */
        const sha = String(form.get('sha256') || '').trim().toLowerCase();
        if (/^[0-9a-f]{64}$/.test(sha)) {
          const dup = await env.DB.prepare('SELECT * FROM media WHERE sha256 = ? AND deleted_at IS NULL LIMIT 1').bind(sha).first();
          if (dup) return ok({ duplicate: true, item: await mediaOut(env, dup, now) });
        }
        const takenAt = Number(form.get('takenAt') || 0) || null;
        const w = Number(form.get('w') || 0) || null;
        const h = Number(form.get('h') || 0) || null;
        const displayName = String(form.get('name') || file.name || '未命名').trim().slice(0, 120) || '未命名';

        const d = new Date();
        const ym = String(d.getFullYear()).slice(-2) + ('0' + (d.getMonth() + 1)).slice(-2);
        /* 前缀即权限：p/ 永远不会被公开路由返回 */
        const prefix = vis === 'private' ? 'p/' : 'u/';
        const base = prefix + ym + '/' + randHex(10);
        const key = base + '.' + ext;
        await env.INV_ASSETS.put(key, await file.arrayBuffer(), {
          httpMetadata: { contentType: ITEM_MIME[ext] || 'application/octet-stream' },
          customMetadata: { name: displayName.slice(0, 120), by: (session && session.name) || '' },
        });

        /* 缩略图：前端 canvas 生成的 320px JPEG，网格用它，首屏流量能降一个数量级 */
        let thumbKey = null;
        const thumb = form.get('thumb');
        if (thumb && typeof thumb !== 'string' && thumb.size && thumb.size <= MAX_THUMB_UPLOAD) {
          thumbKey = base + '.thumb.jpg';
          try {
            await env.INV_ASSETS.put(thumbKey, await thumb.arrayBuffer(), {
              httpMetadata: { contentType: 'image/jpeg' },
              customMetadata: { name: displayName.slice(0, 120) },
            });
          } catch (e) {
            /* 缩略图写入失败：原图已落 R2，不回滚就会留下无 D1 记录的孤儿对象 */
            try { await env.INV_ASSETS.delete(key); } catch (x) { }
            throw e;
          }
        }

        const id = randHex(10);
        const ord = await env.DB.prepare('SELECT COALESCE(MAX(sort), -1) + 1 AS n FROM media WHERE group_id IS ?').bind(gid).first();
        try {
          await env.DB.prepare(
            `INSERT INTO media (id, r2key, thumb_key, name, group_id, kind, mime, size, width, height, sort, visibility, status, uploader, taken_at, sha256, source, created_at, updated_at)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
          ).bind(
            id, key, thumbKey, displayName, gid, kind, ITEM_MIME[ext] || 'application/octet-stream',
            file.size || 0, w, h, (ord && ord.n) || 0, vis, 'approved',
            (session && session.name) || '', takenAt, sha || null, 'admin', now, now
          ).run();
        } catch (e) {
          /* 入库失败就把刚写进 R2 的文件删掉，否则会留下永远访问不到的孤儿 */
          try { await env.INV_ASSETS.delete(key); } catch (x) { }
          if (thumbKey) { try { await env.INV_ASSETS.delete(thumbKey); } catch (x) { } }
          throw e;
        }
        const row = await env.DB.prepare('SELECT * FROM media WHERE id = ?').bind(id).first();
        return ok({ item: await mediaOut(env, row, now) });
      }

      /* ---------- 修改（重命名 / 移动分组 / 备注 / 标签 / 可见性） ---------- */
      if (!sub && method === 'PATCH') {
        const b = await readBody(request);
        const id = String(b.id || '');
        if (!id) return fail('缺少 id');
        const row = await env.DB.prepare('SELECT * FROM media WHERE id = ?').bind(id).first();
        if (!row) return fail('素材不存在', 404);
        const sets = [], args = [];
        if ('name' in b) { sets.push('name = ?'); args.push(String(b.name || '').trim().slice(0, 120) || row.name); }
        if ('groupId' in b) {
          const gid = b.groupId ? String(b.groupId) : null;
          if (gid) {
            const g = await env.DB.prepare('SELECT id FROM media_groups WHERE id = ?').bind(gid).first();
            if (!g) return fail('分组不存在', 404);
          }
          sets.push('group_id = ?'); args.push(gid);
        }
        if ('note' in b) { sets.push('note = ?'); args.push(String(b.note || '').slice(0, 500)); }
        if ('tags' in b) { sets.push('tags = ?'); args.push(JSON.stringify(Array.isArray(b.tags) ? b.tags.slice(0, 20) : [])); }
        let relocated = null;
        if ('visibility' in b) {
          const vis = b.visibility === 'private' ? 'private' : 'public';
          sets.push('visibility = ?'); args.push(vis);
          /* 必须把对象搬到对应前缀：/invite/uploads 只服务 u/，
             只改数据库标记的话，私密文件依旧能凭原地址公开取到。
             两阶段：先复制到新前缀，DB 写成功后再删旧 key（写库失败则回滚新副本）。 */
          relocated = await relocateMedia(env, row, vis === 'private' ? 'p/' : 'u/');
          if (relocated) {
            sets.push('r2key = ?'); args.push(relocated.r2key);
            if (relocated.thumbKey !== undefined) { sets.push('thumb_key = ?'); args.push(relocated.thumbKey); }
          }
        }
        if ('fav' in b) { sets.push('fav = ?'); args.push(b.fav ? 1 : 0); }
        if ('status' in b) {
          const st = b.status === 'pending' ? 'pending' : 'approved';
          sets.push('status = ?'); args.push(st);
        }
        if ('takenAt' in b) { sets.push('taken_at = ?'); args.push(Number(b.takenAt) || null); }
        if ('likes' in b) {
          /* 点赞人只存姓名，限长限量，避免被当成任意文本仓库 */
          const arr = Array.isArray(b.likes) ? b.likes.slice(0, 50).map(function (x) { return String(x).slice(0, 24); }) : [];
          sets.push('likes = ?'); args.push(JSON.stringify(arr));
        }
        if (!sets.length) return fail('没有要更新的字段');
        sets.push('updated_at = ?'); args.push(Date.now(), id);
        try {
          await env.DB.prepare('UPDATE media SET ' + sets.join(', ') + ' WHERE id = ?').bind(...args).run();
        } catch (e) {
          await rollbackRelocated(env, relocated);
          return fail('更新失败，素材已保留原地址', 500);
        }
        await dropRelocatedOld(env, relocated);
        const fresh = await env.DB.prepare('SELECT * FROM media WHERE id = ?').bind(id).first();
        return ok({ item: await mediaOut(env, fresh, now) });
      }

      /* ---------- 拖拽排序 ---------- */
      if (sub === 'reorder' && method === 'POST') {
        const b = await readBody(request);
        const ids = Array.from(new Set(Array.isArray(b.ids) ? b.ids.slice(0, 500).map(String) : []));
        if (!ids.length) return fail('ids 不能为空');
        /* 校验 id 真实存在（90 个一片，避开 D1 单查询 100 绑定上限）；不存在的跳过并如实返回数量 */
        const found = new Set();
        for (let i = 0; i < ids.length; i += 90) {
          const part = ids.slice(i, i + 90);
          const rs = await env.DB.prepare(
            'SELECT id FROM media WHERE id IN (' + part.map(function () { return '?'; }).join(',') + ')'
          ).bind(...part).all();
          (rs.results || []).forEach(function (r) { found.add(r.id); });
        }
        const real = ids.filter(function (id) { return found.has(id); });
        if (!real.length) return fail('素材不存在', 404);
        const nowTs = Date.now();
        if (real.length) {
          /* 一次 batch 代替逐条 UPDATE：最多 500 行的拖拽排序从 N 次 D1 往返降到 1 次 */
          const stmts = real.map(function (id, i) {
            return env.DB.prepare('UPDATE media SET sort = ?, updated_at = ? WHERE id = ?').bind(i, nowTs, id);
          });
          await env.DB.batch(stmts);
        }
        return ok({ count: real.length, missing: ids.length - real.length });
      }

      /* ---------- 删除（单条或批量） ---------- */
      if (!sub && method === 'DELETE') {
        const one = url.searchParams.get('id');
        const many = String(url.searchParams.get('ids') || '');
        const ids = (one ? [one] : many.split(',')).filter(Boolean).slice(0, 200);
        if (!ids.length) return fail('缺少 id');
        /* 默认进回收站：照片误删的代价太高，30 天内都能找回。
           hard=1 才是真删（回收站里的「永久删除」走这个）。 */
        const hard = url.searchParams.get('hard') === '1';
        const done = [];
        const hardList = [];
        for (const mid of ids) {
          const row = await env.DB.prepare('SELECT r2key, thumb_key FROM media WHERE id = ?').bind(mid).first();
          if (!row) continue;
          if (!hard) {
            const nowTs = Date.now();
            /* 回收站语义 = 不再对外可访问：把对象搬到 x/，公开路由会 404。
               两阶段：先复制到 x/，DB 写成功后再删 u//p/ 旧 key。 */
            const moved = await relocateMedia(env, row, 'x/');
            const sets = ['deleted_at = ?', 'updated_at = ?'];
            const args = [nowTs, nowTs];
            if (moved) {
              sets.push('r2key = ?'); args.push(moved.r2key);
              if (moved.thumbKey !== undefined) { sets.push('thumb_key = ?'); args.push(moved.thumbKey); }
            }
            args.push(mid);
            let r;
            try {
              r = await env.DB.prepare(
                'UPDATE media SET ' + sets.join(', ') + ' WHERE id = ? AND deleted_at IS NULL'
              ).bind(...args).run();
            } catch (e) {
              await rollbackRelocated(env, moved);
              throw e;
            }
            if (r.meta && r.meta.changes) { await dropRelocatedOld(env, moved); done.push(mid); }
            else await rollbackRelocated(env, moved);
            continue;
          }
          /* 真删：先收集，循环外统一「先删 D1（batch 事务）→ 再并发删 R2」。
             反过来先删 R2 一旦删库失败，会留下「行在、文件无」的 404 坏记录。 */
          hardList.push({ id: mid, r2key: row.r2key, thumb_key: row.thumb_key });
        }
        if (hardList.length) {
          const nowTs = Date.now();
          const stmts = [];
          for (const h of hardList) {
            stmts.push(env.DB.prepare('DELETE FROM media WHERE id = ?').bind(h.id));
            stmts.push(env.DB.prepare('UPDATE media_groups SET cover = NULL, updated_at = ? WHERE cover = ?').bind(nowTs, h.id));
          }
          await env.DB.batch(stmts);
          const q = [];
          for (const h of hardList) { q.push(h.r2key); if (h.thumb_key) q.push(h.thumb_key); }
          let qi = 0;
          const workers = [];
          for (let w = 0; w < Math.min(8, q.length); w++) {
            workers.push((async function () {
              for (;;) {
                const my = qi++;
                if (my >= q.length) break;
                try { await env.INV_ASSETS.delete(q[my]); } catch (e) { /* 失败留孤儿由 sweep 清理 */ }
              }
            })());
          }
          await Promise.all(workers);
          for (const h of hardList) done.push(h.id);
        }
        return ok({ deleted: done.length, ids: done, hard: hard });
      }

      /* ---------- 回收站：恢复 ---------- */
      if (sub === 'restore' && method === 'POST') {
        const b = await readBody(request);
        const ids = Array.isArray(b.ids) ? b.ids.slice(0, 200).map(String) : [];
        if (!ids.length) return fail('缺少 ids');
        let restored = 0;
        for (const mid of ids) {
          const row = await env.DB.prepare('SELECT id, r2key, visibility, thumb_key FROM media WHERE id = ?').bind(mid).first();
          if (!row || String(row.r2key).slice(0, 2) !== 'x/') continue;
          const moved = await relocateMedia(env, row, row.visibility === 'private' ? 'p/' : 'u/', true);
          const sets = ['deleted_at = NULL', 'updated_at = ?'];
          const args = [Date.now()];
          if (moved) {
            sets.push('r2key = ?'); args.push(moved.r2key);
            if (moved.thumbKey !== undefined) { sets.push('thumb_key = ?'); args.push(moved.thumbKey); }
          }
          args.push(mid);
          let r;
          try {
            r = await env.DB.prepare('UPDATE media SET ' + sets.join(', ') + ' WHERE id = ?').bind(...args).run();
          } catch (e) {
            /* 写库失败：删掉 u//p/ 新副本，对象仍在 x/，记录可再次恢复 */
            await rollbackRelocated(env, moved);
            throw e;
          }
          if (r.meta && r.meta.changes) { restored++; await dropRelocatedOld(env, moved); }
          else await rollbackRelocated(env, moved);
        }
        return ok({ restored: restored });
      }

      /* ---------- 回收站：清空（超过保留期的自动清理也走这里） ---------- */
      if (sub === 'purge' && method === 'POST') {
        const b = await readBody(request);
        const purged = await purgeExpiredMedia(env, b.all ? -1 : 30, 300);
        return ok({ purged: purged });
      }

      /* ---------- 分组 ---------- */
      if (sub === 'groups') {
        if (method === 'GET') {
          const gs = await env.DB.prepare('SELECT * FROM media_groups ORDER BY sort ASC, created_at ASC').all();
          const cs = await env.DB.prepare(
            "SELECT group_id, COUNT(*) AS c FROM media WHERE deleted_at IS NULL AND status = 'approved' GROUP BY group_id"
          ).all();
          const counts = {};
          (cs.results || []).forEach(function (r) { counts[r.group_id || 'none'] = r.c; });
          const tot = await env.DB.prepare(
            "SELECT COUNT(*) AS c FROM media WHERE deleted_at IS NULL AND status = 'approved'"
          ).first();
          /* 封面：优先用组里手动指定的 cover（未删除），否则用组内第一张已审图片。
             两条查询一次取全量：旧实现每组 1~2 次查询（N+1），分组多时往返线性放大。 */
          const coverById = {};
          const cRows = await env.DB.prepare(
            'SELECT m.* FROM media_groups g JOIN media m ON m.id = g.cover WHERE m.deleted_at IS NULL'
          ).all();
          (cRows.results || []).forEach(function (r) { coverById[r.id] = r; });
          const firstByGroup = {};
          const fRows = await env.DB.prepare(
            "SELECT * FROM (SELECT m.*, ROW_NUMBER() OVER (PARTITION BY m.group_id ORDER BY m.sort ASC, m.created_at DESC, m.id ASC) AS rn " +
            "FROM media m WHERE m.group_id IS NOT NULL AND m.kind = 'image' AND m.deleted_at IS NULL AND m.status = 'approved') WHERE rn = 1"
          ).all();
          (fRows.results || []).forEach(function (r) { firstByGroup[r.group_id] = r; });
          const groups = [];
          for (const g of (gs.results || [])) {
            const coverRow = (g.cover && coverById[g.cover]) || firstByGroup[g.id] || null;
            groups.push(Object.assign({}, g, {
              count: counts[g.id] || 0,
              coverUrl: coverRow ? (await mediaOut(env, coverRow, now)).url : '',
            }));
          }
          return ok({ groups: groups, ungrouped: counts.none || 0, total: (tot && tot.c) || 0 });
        }

        if (method === 'POST') {
          const b = await readBody(request);
          const name = String(b.name || '').trim().slice(0, 40);
          if (!name) return fail('分组名称不能为空');
          const dup = await env.DB.prepare('SELECT id FROM media_groups WHERE name = ?').bind(name).first();
          if (dup) return fail('已存在同名分组', 409);
          const id = randHex(8);
          const ord = await env.DB.prepare('SELECT COALESCE(MAX(sort), -1) + 1 AS n FROM media_groups').first();
          await env.DB.prepare('INSERT INTO media_groups (id, name, sort, created_at, updated_at) VALUES (?,?,?,?,?)')
            .bind(id, name, (ord && ord.n) || 0, Date.now(), Date.now()).run();
          return ok({ group: { id: id, name: name, sort: (ord && ord.n) || 0, count: 0, coverUrl: '' } });
        }

        if (method === 'PATCH') {
          const b = await readBody(request);
          const id = String(b.id || '');
          if (!id) return fail('缺少 id');
          const g = await env.DB.prepare('SELECT * FROM media_groups WHERE id = ?').bind(id).first();
          if (!g) return fail('分组不存在', 404);
          const sets = [], args = [];
          if ('name' in b) {
            const name = String(b.name || '').trim().slice(0, 40);
            if (!name) return fail('分组名称不能为空');
            sets.push('name = ?'); args.push(name);
          }
          if ('cover' in b) { sets.push('cover = ?'); args.push(b.cover ? String(b.cover) : null); }
          if (!sets.length) return fail('没有要更新的字段');
          sets.push('updated_at = ?'); args.push(Date.now(), id);
          await env.DB.prepare('UPDATE media_groups SET ' + sets.join(', ') + ' WHERE id = ?').bind(...args).run();
          return ok({ group: { id: id } });
        }

        if (method === 'DELETE') {
          const id = String(url.searchParams.get('id') || '');
          if (!id) return fail('缺少 id');
          /* 只删分组，素材回到「未分组」，绝不连带删文件 */
          const mv = await env.DB.prepare('UPDATE media SET group_id = NULL, updated_at = ? WHERE group_id = ?')
            .bind(Date.now(), id).run();
          await env.DB.prepare('DELETE FROM media_groups WHERE id = ?').bind(id).run();
          return ok({ moved: (mv.meta && mv.meta.changes) || 0 });
        }
        return fail('不支持该请求方法', 405);
      }

      /* ---------- 宾客设备黑名单 ---------- */
      if (sub === 'block' && method === 'POST') {
        const b = await readBody(request);
        const ids = Array.isArray(b.ids) ? b.ids.slice(0, 200).map(String) : [];
        const tokens = Array.isArray(b.tokens) ? b.tokens.slice(0, 200).map(String) : [];
        /* 媒体 → 设备的反查改成分片 IN（90 个/片，避开 D1 单查询 100 绑定上限），不再逐条查询 */
        if (ids.length) {
          for (let i = 0; i < ids.length; i += 90) {
            const part = ids.slice(i, i + 90);
            const rs = await env.DB.prepare(
              'SELECT device FROM media WHERE id IN (' + part.map(function () { return '?'; }).join(',') + ')'
            ).bind(...part).all();
            (rs.results || []).forEach(function (r) { if (r.device) tokens.push(r.device); });
          }
        }
        const uniq = Array.from(new Set(tokens.filter(Boolean)));
        if (uniq.length) {
          const nowTs = Date.now();
          const stmts = uniq.map(function (tk) {
            return env.DB.prepare(
              `INSERT INTO guest_devices (token, uploads, blocked, created_at, updated_at) VALUES (?,0,1,?,?)
               ON CONFLICT(token) DO UPDATE SET blocked = 1, updated_at = excluded.updated_at`
            ).bind(tk, nowTs, nowTs);
          });
          await env.DB.batch(stmts);
        }
        return ok({ blocked: uniq.length });
      }

      if (sub === 'unblock' && method === 'POST') {
        const b = await readBody(request);
        const tokens = Array.from(new Set(Array.isArray(b.tokens) ? b.tokens.slice(0, 200).map(String) : []));
        if (!tokens.length) return ok({ unblocked: 0 });
        const nowTs = Date.now();
        const stmts = tokens.map(function (tk) {
          return env.DB.prepare('UPDATE guest_devices SET blocked = 0, updated_at = ? WHERE token = ?').bind(nowTs, tk);
        });
        const rs = await env.DB.batch(stmts);
        const freed = (rs || []).filter(function (r) { return r && r.meta && r.meta.changes; }).length;
        return ok({ unblocked: freed });
      }

      if (sub === 'blocks' && method === 'GET') {
        const rs = await env.DB.prepare(
          'SELECT token, uploads, created_at, updated_at FROM guest_devices WHERE blocked = 1 ORDER BY updated_at DESC LIMIT 100'
        ).all();
        return ok({ items: rs.results || [] });
      }

      /* ---------- 存储统计 ---------- */
      if (sub === 'stats' && method === 'GET') {
        const rs = await env.DB.prepare(
          'SELECT kind, COUNT(*) AS c, COALESCE(SUM(size), 0) AS s FROM media WHERE deleted_at IS NULL GROUP BY kind'
        ).all();
        const byKind = {};
        let total = 0, bytes = 0;
        (rs.results || []).forEach(function (r) { byKind[r.kind] = { count: r.c, size: r.s }; total += r.c; bytes += r.s; });
        const favRow = await env.DB.prepare('SELECT COUNT(*) AS c FROM media WHERE fav = 1 AND deleted_at IS NULL').first();
        const pendRow = await env.DB.prepare(
          "SELECT COUNT(*) AS c FROM media WHERE status = 'pending' AND deleted_at IS NULL"
        ).first();
        const trashRow = await env.DB.prepare('SELECT COUNT(*) AS c FROM media WHERE deleted_at IS NOT NULL').first();
        return ok({
          total: total, bytes: bytes, byKind: byKind,
          fav: (favRow && favRow.c) || 0,
          pending: (pendRow && pendRow.c) || 0,
          trash: (trashRow && trashRow.c) || 0,
        });
      }

      /* ---------- 清理孤儿对象（R2 有、D1 没有引用） ---------- */
      if (sub === 'sweep' && method === 'POST') {
        let b = {};
        try { b = await readBody(request); } catch (e) { b = {}; }
        const dry = !!b.dry;
        const graceMs = 24 * 3600 * 1000;   // 刚上传的可能是进行中的请求，留一天宽限
        const ref = new Set();
        const rows = await env.DB.prepare('SELECT r2key, thumb_key FROM media').all();
        (rows.results || []).forEach(function (r) {
          if (r.r2key) ref.add(r.r2key);
          if (r.thumb_key) ref.add(r.thumb_key);
        });
        /* 请柬素材走 /api/invite/assets 上传，只被 invite_config 的 JSON 直接引用，
           不在 media 表里。漏掉它们会把仍在用的素材当孤儿删掉且不可恢复。
           读不到配置时**放弃清理**：宁可留下垃圾，也不能误删在用素材。 */
        try {
          const cfg = await env.DB.prepare("SELECT value FROM invite_config WHERE key = 'inviteConfig'").first();
          const cfgText = String((cfg && cfg.value) || '');
          const re = /\/invite\/uploads\/([A-Za-z0-9._\/-]+)/g;
          let mm;
          while ((mm = re.exec(cfgText)) !== null) ref.add(mm[1]);
        } catch (e) {
          return fail('无法读取请柬配置，已放弃清理（避免误删在用素材）', 503);
        }
        const orphans = [];
        for (const prefix of ['u/', 'p/', 'x/']) {
          let cursor;
          for (let i = 0; i < 10; i++) {
            const page = await env.INV_ASSETS.list({ prefix: prefix, cursor: cursor });
            (page.objects || []).forEach(function (o) {
              if (ref.has(o.key)) return;
              const ts = (o.uploaded && o.uploaded.getTime) ? o.uploaded.getTime() : 0;
              if (ts && Date.now() - ts < graceMs) return;
              orphans.push(o.key);
            });
            if (!page.truncated) break;
            cursor = page.cursor;
          }
        }
        let removed = 0;
        if (!dry) {
          for (const k of orphans.slice(0, 200)) {
            try { await env.INV_ASSETS.delete(k); removed++; } catch (e) { /* 单个失败不中断 */ }
          }
        }
        return ok({ scanned: orphans.length, removed: dry ? 0 : removed, dry: dry, sample: orphans.slice(0, 10) });
      }

      /* ---------- 导入 R2 里已有的素材（老上传没有元数据行） ---------- */
      if (sub === 'import' && method === 'POST') {
        /* u/ = 公开，p/ = 私密；两段都要扫，否则私密素材导入不回来 */
        const objs = [];
        for (const prefix of ['u/', 'p/']) {
          let cursor;
          for (let i = 0; i < 10; i++) {
            const page = await env.INV_ASSETS.list({ prefix: prefix, cursor: cursor });
            (page.objects || []).forEach(function (o) { objs.push(o); });
            if (!page.truncated) break;
            cursor = page.cursor;
          }
        }
        const have = new Set();
        const cur = await env.DB.prepare('SELECT r2key FROM media').all();
        (cur.results || []).forEach(function (r) { have.add(r.r2key); });
        let added = 0;
        for (const o of objs) {
          if (have.has(o.key)) continue;
          /* 缩略图随原图一起躺在 R2 里，不能当成独立素材 */
          if (/\.thumb\.jpg$/i.test(o.key)) continue;
          const fname = (o.customMetadata && o.customMetadata.name) || o.key.split('/').pop();
          const ext = String(o.key).split('.').pop().toLowerCase();
          const kind = EXT2KIND[ext] || 'file';
          const vis = o.key.indexOf('p/') === 0 ? 'private' : 'public';
          const ts = (o.uploaded && o.uploaded.getTime) ? o.uploaded.getTime() : Date.now();
          await env.DB.prepare(
            `INSERT INTO media (id, r2key, name, group_id, kind, mime, size, sort, visibility, created_at, updated_at)
             VALUES (?,?,?,?,?,?,?,?,?,?,?)`
          ).bind(
            randHex(10), o.key, String(fname).slice(0, 120), null, kind,
            ITEM_MIME[ext] || 'application/octet-stream', o.size || 0, added, vis, ts, Date.now()
          ).run();
          added++;
        }

        /* 修正历史上「可见性」与「前缀」不一致的记录（早期版本私密也存 u/）。
           必须排除回收站：x/ 是删除态，不是"前缀写错"，把它们按 visibility 搬回 u/
           会让已删素材重新出现在公开地址上（见 F-01）。 */
        let fixed = 0, orphan = 0;
        const all = await env.DB.prepare(
          'SELECT id, r2key, visibility, thumb_key FROM media WHERE deleted_at IS NULL'
        ).all();
        for (const r2 of (all.results || [])) {
          if (String(r2.r2key).slice(0, 2) === 'x/') continue;
          const isPrivate = r2.visibility === 'private';
          const want = isPrivate ? 'p/' : 'u/';
          if (String(r2.r2key).slice(0, 2) === want) continue;
          const moved = await relocateMedia(env, r2, isPrivate ? 'p/' : 'u/');
          if (!moved) { orphan++; continue; }
          try {
            await env.DB.prepare('UPDATE media SET r2key = ?, thumb_key = COALESCE(?, thumb_key), updated_at = ? WHERE id = ?')
              .bind(moved.r2key, moved.thumbKey === undefined ? null : moved.thumbKey, Date.now(), r2.id).run();
          } catch (e) { await rollbackRelocated(env, moved); throw e; }
          await dropRelocatedOld(env, moved);
          fixed++;
        }
        return ok({ added: added, scanned: objs.length, fixed: fixed, skipped: orphan });
      }

      return fail('不支持该请求方法', 405);
    }

  return null;
}

export { handleMedia };
