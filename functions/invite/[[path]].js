/**
 * /invite/* 路由分发：
 *   /invite/admin.html  -> _admin.js（免密注入 + 访问记录删除）
 *   其它（含 /invite/ 与 /invite/assets/*） -> _invite.js（请柬页 + 静态资源透传）
 */
import { onRequest as inviteRequest } from '../_invite.js';
import { onRequest as adminRequest } from '../_admin.js';

/* /invite/uploads/<key>：从 R2 取后台上传的素材（key 带随机串，可长久缓存） */
async function serveUpload(context, seg) {
  /* URL 是 /invite/uploads/u/<ym>/<rand>.<ext>，R2 里存的 key 不含 uploads 这一层 */
  const key = seg.slice(1).join('/');
  /* 私密素材放在 p/ 前缀下：这个路由是公开的，必须直接拒绝，
     否则"私密"只是把地址藏起来，拿到 key 就能绕过签名直取。 */
  if (key.indexOf('u/') !== 0) return new Response('not found', { status: 404 });
  const bucket = context.env && context.env.INV_ASSETS;
  if (!bucket) return new Response('未绑定 R2（INV_ASSETS）', { status: 501 });
  const obj = await bucket.get(key);
  if (!obj) return new Response('not found', { status: 404 });
  const h = new Headers();
  const ct = (obj.httpMetadata && obj.httpMetadata.contentType) || 'application/octet-stream';
  h.set('content-type', ct);
  h.set('content-length', String(obj.size));
  h.set('cache-control', 'public, max-age=31536000, immutable');
  h.set('content-disposition', 'inline');
  /* 上传内容是用户提供的二进制：用 sandbox CSP 彻底禁止其作为文档执行脚本 */
  h.set('content-security-policy', "default-src 'none'; sandbox");
  return new Response(obj.body, { status: 200, headers: h });
}

export async function onRequest(context) {
  const seg = (context.params && context.params.path ? context.params.path : []).filter(Boolean);
  const last = seg.length ? String(seg[seg.length - 1]).toLowerCase() : '';
  const isUpload = seg[0] === 'uploads' && seg.length > 1;
  /* 注意：旧实现这里直接 return，导致 /invite/uploads/* 完全没有安全头 */
  const res = isUpload
    ? await serveUpload(context, seg)
    : (last === 'admin.html' ? await adminRequest(context) : await inviteRequest(context));

  /* 安全头：public/_headers 不作用于函数响应，这里统一补 */
  const h = new Headers(res.headers || {});
  if (!h.has('x-content-type-options')) h.set('x-content-type-options', 'nosniff');
  if (!h.has('x-frame-options')) h.set('x-frame-options', 'SAMEORIGIN');
  if (!h.has('referrer-policy')) h.set('referrer-policy', 'strict-origin-when-cross-origin');
  if (!h.has('permissions-policy')) h.set('permissions-policy', 'camera=(), microphone=()');
  return new Response(res.body, { status: res.status, headers: h });
}
