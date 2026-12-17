/** 鉴权域：初始化、登录/登出、会话、管理员增删改查（由 functions/api/[[path]].js 拆分，M-01） */
import {
  randHex, safeEqual, ok, fail, readBody, rateLimited, loginBlocked, loginFail, loginOk,
} from './_edge.js';
import {
  ADMIN_TICKET_TTL, MIN_PWD, PBKDF2_ITERS, SESSION_TTL, bearer, currentSession, issueAdminTicket, pbkdf2, requireAuth,
} from './_api_core.js';

async function handleAuth(h) {
  const { env, request, url, method, group, sub } = h;

    /* ===== 鉴权 ===== */
    if (group === 'auth') {
      // 初始化首个管理员
      if (sub === 'init' && method === 'POST') {
        /* 必须配 BOOTSTRAP_TOKEN 才允许初始化：否则 D1 刚建好、管理员还没创建的
           窗口期内，任何访客都能抢先注册成管理员（空库匿名抢注）。 */
        const boot = String(env.BOOTSTRAP_TOKEN || '').trim();
        if (boot.length < 16) return fail('未配置 BOOTSTRAP_TOKEN（至少 16 位），已禁止初始化', 503);
        if (rateLimited(request, 'init', 10, 10 * 60 * 1000)) return fail('尝试次数过多，请稍后再试', 429);
        const b = await readBody(request);
        if (!safeEqual(String(b.token || ''), boot)) return fail('bootstrap token 不正确', 403);
        const cnt = await env.DB.prepare('SELECT COUNT(*) AS c FROM admins').first();
        if ((cnt && cnt.c) > 0) return fail('已初始化，请先登录', 409);
        const name = String(b.name || '主人家').trim().slice(0, 40);
        const pwd = String(b.pwd || '').trim();
        if (pwd.length < MIN_PWD) return fail('密码至少 ' + MIN_PWD + ' 位');
        const salt = randHex(16);
        const hash = await pbkdf2(pwd, salt, PBKDF2_ITERS);
        const id = randHex(8);
        await env.DB.prepare(
          'INSERT INTO admins (id, name, color, salt, hash, iters, sort, updated_at) VALUES (?,?,?,?,?,?,?,?)'
        ).bind(id, name, 'owner', salt, hash, PBKDF2_ITERS, 0, Date.now()).run();
        return ok({ id, name });
      }

      // 登录（带限速：同 IP 5 分钟内失败 10 次 -> 锁 10 分钟，防在线爆破）
      if (sub === 'login' && method === 'POST') {
        const blocked = loginBlocked(request);
        if (blocked > 0) return fail('失败次数过多，请 ' + blocked + ' 秒后再试', 429);
        const b = await readBody(request);
        const pwd = String(b.pwd || '').trim();
        if (!pwd) return fail('请输入密码');
        const rs = await env.DB.prepare('SELECT id, name, color, salt, hash, iters FROM admins ORDER BY sort, id').all();
        const list = rs.results || [];
        if (!list.length) return fail('尚未初始化管理员', 409);
        /* 并行校验各管理员口令：串行 N 个 120k 迭代 PBKDF2 会把登录墙钟时间 ×N；
           同时配合登录 IP 限速，避免成为 CPU 放大入口。 */
        const hashes = await Promise.all(list.map(function (a) {
          return pbkdf2(pwd, a.salt, a.iters || PBKDF2_ITERS);
        }));
        let hit = -1;
        for (let i = 0; i < list.length; i++) if (hashes[i] === list[i].hash) { hit = i; break; }
        if (hit >= 0) {
          const a = list[hit];
          loginOk(request);
          const token = randHex(24);
          const now = Date.now();
          await env.DB.prepare('INSERT INTO sessions (token, admin_id, name, created_at, expires_at) VALUES (?,?,?,?,?)')
            .bind(token, a.id, a.name, now, now + SESSION_TTL).run();
          /* 机会式清理过期会话（Pages 无 Cron Trigger）：失败不影响登录 */
          try { await env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now).run(); } catch (e) { /* 忽略 */ }
          return ok({ token, user: { id: a.id, name: a.name, color: a.color || 'owner' } });
        }
        loginFail(request);
        return fail('密码错误', 401);
      }

      if (sub === 'logout' && method === 'POST') {
        const t = bearer(request);
        if (t) await env.DB.prepare('DELETE FROM sessions WHERE token = ?').bind(t).run();
        return ok();
      }

      if (sub === 'me' && method === 'GET') {
        const s = await currentSession(env, request);
        if (!s) return fail('无权限或令牌已失效', 403);
        return ok({ user: { id: s.admin_id, name: s.name } });
      }

      /* 邀请函后台免密链接：已登录（Bearer 会话有效）才下发短时 admin 票据（1 小时），
         这样从婚礼记后台点过去不用再输一遍密码；未登录拿不到。
         不再回传长期 ADMIN_TOKEN，避免其长期滞留在 localStorage 与 URL 中。 */
      if (sub === 'admin-link' && method === 'GET') {
        const s = await currentSession(env, request);
        if (!s) return fail('无权限或令牌已失效', 403);
        const t = await issueAdminTicket(env);
        if (!t) return fail('未配置 ADMIN_TOKEN（至少 16 位），邀请函后台不可用', 503);
        return ok({ token: t, expiresIn: Math.floor(ADMIN_TICKET_TTL / 1000) });
      }

      // 管理员管理
      if (sub === 'admins') {
        // 列表公开：锁屏需要显示管理员身份，只返回 id/姓名/颜色，不含任何凭证；
        // 加 IP 限速防批量枚举（S-09），sort 仅内部排序用不下发
        if (method === 'GET') {
          if (rateLimited(request, 'admins', 60, 60 * 1000)) return fail('请求过于频繁，请稍后再试', 429);
          const rs = await env.DB.prepare('SELECT id, name, color FROM admins ORDER BY sort, id').all();
          return ok({ admins: rs.results || [] });
        }
        const { session, res } = await requireAuth(env, request);
        if (res) return res;
        if (method === 'POST') {
          const b = await readBody(request);
          const name = String(b.name || '').trim().slice(0, 40);
          const pwd = String(b.pwd || '').trim();
          if (!name || pwd.length < MIN_PWD) return fail('姓名必填，密码至少 ' + MIN_PWD + ' 位');
          const salt = randHex(16);
          const hash = await pbkdf2(pwd, salt, PBKDF2_ITERS);
          const id = randHex(8);
          const mx = await env.DB.prepare('SELECT COALESCE(MAX(sort),0) AS m FROM admins').first();
          await env.DB.prepare(
            'INSERT INTO admins (id, name, color, salt, hash, iters, sort, updated_at) VALUES (?,?,?,?,?,?,?,?)'
          ).bind(id, name, b.color || '', salt, hash, PBKDF2_ITERS, (mx ? mx.m : 0) + 1, Date.now()).run();
          return ok({ id, name });
        }
        if (method === 'PATCH') {
          const b = await readBody(request);
          if (!b.id) return fail('缺少 id');
          const cur = await env.DB.prepare('SELECT * FROM admins WHERE id = ?').bind(b.id).first();
          if (!cur) return fail('管理员不存在', 404);
          /* 只能改自己的密码。否则任一管理员可改掉别人密码并直接接管其身份。 */
          const newPwd = b.pwd ? String(b.pwd).trim() : '';
          if (newPwd && b.id !== session.admin_id) return fail('只能修改自己的密码', 403);
          if (newPwd && newPwd.length < MIN_PWD) return fail('密码至少 ' + MIN_PWD + ' 位');
          const name = b.name ? String(b.name).trim().slice(0, 40) : cur.name;
          let salt = cur.salt, hash = cur.hash, iters = cur.iters;
          if (newPwd) {
            salt = randHex(16);
            hash = await pbkdf2(newPwd, salt, PBKDF2_ITERS);
            iters = PBKDF2_ITERS;
          }
          await env.DB.prepare('UPDATE admins SET name=?, salt=?, hash=?, iters=?, updated_at=? WHERE id=?')
            .bind(name, salt, hash, iters, Date.now(), b.id).run();
          /* 改密后吊销该管理员的其它会话，否则旧 token 会一直滑动续期 */
          if (newPwd) {
            await env.DB.prepare('DELETE FROM sessions WHERE admin_id = ? AND token <> ?')
              .bind(b.id, session.token).run();
          }
          return ok({ id: b.id, name });
        }
        if (method === 'DELETE') {
          const id = url.searchParams.get('id') || (await readBody(request)).id;
          if (!id) return fail('缺少 id');
          if (id === session.admin_id) return fail('不能删除当前登录的管理员', 400);
          const cnt = await env.DB.prepare('SELECT COUNT(*) AS c FROM admins').first();
          if ((cnt && cnt.c) <= 1) return fail('至少保留一个管理员');
          await env.DB.prepare('DELETE FROM admins WHERE id = ?').bind(id).run();
          await env.DB.prepare('DELETE FROM sessions WHERE admin_id = ?').bind(id).run();
          return ok();
        }
      }
      return fail('接口不存在', 404);
    }

  return null;
}

export { handleAuth };
