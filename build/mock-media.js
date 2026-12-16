/* 本地预览用的内存版媒体 API。
   目的：改媒体功能不用每次部署到 Cloudflare 才能验证。
   只实现前端实际调用到的接口，数据只存在内存里，重启即清空。 */
const fs = require("fs");
const path = require("path");

const state = {
  seq: 0,
  media: [],
  groups: [],
  files: new Map(), // r2key -> { buf, type }
  blocked: new Set(),
};

function id(prefix) {
  state.seq++;
  return (prefix || "m") + Date.now().toString(36) + state.seq.toString(36);
}
function now() { return Date.now(); }

/* ---------- multipart ---------- */
function parseMultipart(buf, boundary) {
  const parts = [];
  const delim = Buffer.from("--" + boundary);
  let idx = buf.indexOf(delim);
  while (idx >= 0) {
    const start = idx + delim.length;
    if (buf.slice(start, start + 2).toString() === "--") break;
    const next = buf.indexOf(delim, start);
    if (next < 0) break;
    const chunk = buf.slice(start + 2, next - 2);
    const sep = chunk.indexOf("\r\n\r\n");
    if (sep > 0) {
      const head = chunk.slice(0, sep).toString("utf8");
      const body = chunk.slice(sep + 4);
      const n = /name="([^"]*)"/.exec(head);
      const f = /filename="([^"]*)"/.exec(head);
      const t = /Content-Type:\s*([^\r\n]+)/i.exec(head);
      parts.push({
        name: n ? n[1] : "", filename: f ? f[1] : "",
        type: t ? t[1].trim() : "", data: body,
      });
    }
    idx = next;
  }
  return parts;
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

/* ---------- 输出 ---------- */
function out(m) {
  const priv = m.visibility === "private";
  const sign = priv || !!m.deletedAt;
  const url = sign ? "/api/media/file/" + m.id + "?e=1&s=local" : "/invite/uploads/" + m.r2key;
  const thumbUrl = m.thumbKey
    ? (sign ? "/api/media/file/" + m.id + "?e=1&s=local&t=1" : "/invite/uploads/" + m.thumbKey)
    : "";
  return {
    id: m.id, key: m.r2key, thumbKey: m.thumbKey || "", thumbUrl,
    name: m.name, groupId: m.groupId || null, kind: m.kind, mime: m.mime,
    size: m.size, width: m.width || null, height: m.height || null,
    sort: m.sort, note: m.note || "", tags: m.tags || [],
    fav: !!m.fav, likes: m.likes || [],
    visibility: m.visibility, status: m.status, uploader: m.uploader || "",
    takenAt: m.takenAt || null, deletedAt: m.deletedAt || null,
    createdAt: m.createdAt, updatedAt: m.updatedAt, url,
  };
}
/* 与线上一致：按前缀搬迁（回收站 = x/，私密 = p/，公开 = u/） */
function moveTo(m, want) {
  if (m.r2key.indexOf(want) === 0) return;
  const nk = want + m.r2key.slice(2);
  const f = state.files.get(m.r2key);
  if (f) { state.files.set(nk, f); state.files.delete(m.r2key); }
  let nt;
  if (m.thumbKey) {
    nt = want + m.thumbKey.slice(2);
    const tf = state.files.get(m.thumbKey);
    if (tf) { state.files.set(nt, tf); state.files.delete(m.thumbKey); }
  }
  m.r2key = nk;
  if (nt !== undefined) m.thumbKey = nt;
}
function send(res, status, body) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

/* ---------- 静态文件：/invite/uploads/<key> ---------- */
function serveFile(req, res, pathname) {
  const key = decodeURIComponent(pathname.replace(/^\/invite\/uploads\//, ""));
  if (key.indexOf("p/") === 0 || key.indexOf("x/") === 0) { res.writeHead(404); res.end("not found"); return true; }
  const f = state.files.get(key);
  if (!f) { res.writeHead(404); res.end("not found"); return true; }
  res.writeHead(200, {
    "content-type": f.type || "application/octet-stream",
    "cache-control": "no-store",
    "content-length": f.buf.length,
    "content-security-policy": "default-src 'none'; sandbox",
  });
  res.end(f.buf);
  return true;
}

/* ---------- /api/media/* ---------- */
async function handleApi(req, res, pathname, search) {
  const u = new URLSearchParams(search || "");
  const seg = pathname.replace(/^\/api\/media\/?/, "").split("/").filter(Boolean);
  const sub = seg[0] || "";
  const method = req.method.toUpperCase();

  if (method === "OPTIONS") { res.writeHead(204); res.end(); return true; }

  /* 文件（私密素材） */
  if (sub === "file" && method === "GET") {
    const m = state.media.find((x) => x.id === seg[1]);
    if (!m) { res.writeHead(404); res.end("not found"); return true; }
    const wantThumb = u.get("t") === "1";
    const f = state.files.get(wantThumb && m.thumbKey ? m.thumbKey : m.r2key);
    if (!f) { res.writeHead(404); res.end("not found"); return true; }
    res.writeHead(200, {
      "content-type": wantThumb ? "image/jpeg" : (m.mime || f.type || "application/octet-stream"),
      "cache-control": "no-store", "content-length": f.buf.length,
    });
    res.end(f.buf);
    return true;
  }

  if (sub === "guest-config") {
    send(res, 200, { ok: true, enabled: false, moderate: true, groupId: "", hasCode: false });
    return true;
  }

  if (sub === "groups") {
    if (method === "GET") {
      const counts = {};
      state.media.forEach((m) => {
        if (m.deletedAt || m.status !== "approved") return;
        const k = m.groupId || "none";
        counts[k] = (counts[k] || 0) + 1;
      });
      const groups = state.groups.map((g) => {
        const first = state.media.find((m) => m.groupId === g.id && m.kind === "image" && !m.deletedAt);
        return Object.assign({}, g, { count: counts[g.id] || 0, coverUrl: first ? out(first).thumbUrl || out(first).url : "" });
      });
      const visible = state.media.filter((m) => !m.deletedAt && m.status === "approved").length;
      send(res, 200, { ok: true, groups, ungrouped: counts.none || 0, total: visible });
      return true;
    }
    if (method === "POST") {
      const b = JSON.parse((await readBody(req)).toString() || "{}");
      const name = String(b.name || "").trim();
      if (!name) return send(res, 400, { ok: false, error: "分组名称不能为空" }), true;
      if (state.groups.some((g) => g.name === name)) return send(res, 409, { ok: false, error: "已存在同名分组" }), true;
      const g = { id: id("g"), name, sort: state.groups.length, createdAt: now() };
      state.groups.push(g);
      send(res, 200, { ok: true, group: Object.assign({}, g, { count: 0, coverUrl: "" }) });
      return true;
    }
    if (method === "PATCH") {
      const b = JSON.parse((await readBody(req)).toString() || "{}");
      const g = state.groups.find((x) => x.id === b.id);
      if (!g) return send(res, 404, { ok: false, error: "分组不存在" }), true;
      if (b.name) g.name = String(b.name).trim();
      send(res, 200, { ok: true, group: g });
      return true;
    }
    if (method === "DELETE") {
      const gid = u.get("id");
      let moved = 0;
      state.media.forEach((m) => { if (m.groupId === gid) { m.groupId = null; moved++; } });
      state.groups = state.groups.filter((g) => g.id !== gid);
      send(res, 200, { ok: true, moved });
      return true;
    }
  }

  if (sub === "stats" && method === "GET") {
    const live = state.media.filter((m) => !m.deletedAt);
    const byKind = {};
    let bytes = 0;
    live.forEach((m) => {
      byKind[m.kind] = byKind[m.kind] || { count: 0, size: 0 };
      byKind[m.kind].count++; byKind[m.kind].size += m.size || 0; bytes += m.size || 0;
    });
    send(res, 200, {
      ok: true, total: live.filter((m) => m.status === "approved").length, bytes, byKind,
      fav: live.filter((m) => m.fav).length,
      likes: live.reduce((n, m) => n + (m.likes || []).length, 0),
      pending: live.filter((m) => m.status === "pending").length,
      trash: state.media.filter((m) => m.deletedAt).length,
    });
    return true;
  }

  if (sub === "reorder" && method === "POST") {
    const b = JSON.parse((await readBody(req)).toString() || "{}");
    (b.ids || []).forEach((mid, i) => {
      const m = state.media.find((x) => x.id === mid);
      if (m) m.sort = i;
    });
    send(res, 200, { ok: true, count: (b.ids || []).length });
    return true;
  }

  if (sub === "restore" && method === "POST") {
    const b = JSON.parse((await readBody(req)).toString() || "{}");
    let restored = 0;
    (b.ids || []).forEach((mid) => {
      const m = state.media.find((x) => x.id === mid);
      if (m && m.deletedAt) {
        m.deletedAt = null;
        moveTo(m, m.visibility === "private" ? "p/" : "u/");
        restored++;
      }
    });
    send(res, 200, { ok: true, restored });
    return true;
  }

  if (sub === "purge" && method === "POST") {
    const b = JSON.parse((await readBody(req)).toString() || "{}");
    const before = state.media.length;
    state.media = state.media.filter((m) => {
      const drop = m.deletedAt && (b.all || now() - m.deletedAt > 30 * 864e5);
      if (drop) { state.files.delete(m.r2key); if (m.thumbKey) state.files.delete(m.thumbKey); }
      return !drop;
    });
    send(res, 200, { ok: true, purged: before - state.media.length });
    return true;
  }

  if (sub === "blocks" && method === "GET") {
    send(res, 200, { ok: true, items: Array.from(state.blocked).map((t) => ({ token: t, uploads: 0 })) });
    return true;
  }
  if (sub === "block" && method === "POST") {
    const b = JSON.parse((await readBody(req)).toString() || "{}");
    let n2 = 0;
    (b.ids || []).forEach((mid) => {
      const m = state.media.find((x) => x.id === mid);
      if (m && m.device) { state.blocked.add(m.device); n2++; }
    });
    (b.tokens || []).forEach((t) => { state.blocked.add(t); n2++; });
    send(res, 200, { ok: true, blocked: n2 });
    return true;
  }
  if (sub === "unblock" && method === "POST") {
    const b = JSON.parse((await readBody(req)).toString() || "{}");
    (b.tokens || []).forEach((t) => state.blocked.delete(t));
    send(res, 200, { ok: true, unblocked: (b.tokens || []).length });
    return true;
  }

  if (sub === "sweep" && method === "POST") {
    let b = {};
    try { b = JSON.parse((await readBody(req)).toString() || "{}"); } catch (e) { b = {}; }
    const ref = new Set();
    state.media.forEach((m) => { ref.add(m.r2key); if (m.thumbKey) ref.add(m.thumbKey); });
    const orphans = [];
    for (const [k, f] of state.files) {
      if (ref.has(k)) continue;
      if (f.uploaded && now() - f.uploaded < 24 * 3600 * 1000) continue;
      orphans.push(k);
    }
    let removed = 0;
    if (!b.dry) orphans.forEach((k) => { state.files.delete(k); removed++; });
    send(res, 200, { ok: true, scanned: orphans.length, removed, dry: !!b.dry, sample: orphans.slice(0, 10) });
    return true;
  }

  if (sub === "import" && method === "POST") {
    send(res, 200, { ok: true, added: 0, scanned: 0, fixed: 0, skipped: 0 });
    return true;
  }

  if (sub === "upload" && method === "POST") {
    const ct = String(req.headers["content-type"] || "");
    const m = /boundary=(.+)$/.exec(ct);
    if (!m) return send(res, 400, { ok: false, error: "不是合法的上传请求" }), true;
    const parts = parseMultipart(await readBody(req), m[1].replace(/^"|"$/g, ""));
    const file = parts.find((p) => p.name === "file" && p.filename);
    if (!file) return send(res, 400, { ok: false, error: "缺少文件" }), true;
    const ext = (file.filename.split(".").pop() || "").toLowerCase();
    if (ext === "heic" || ext === "heif") {
      return send(res, 400, { ok: false, error: "不支持 HEIC/HEIF：浏览器无法通用显示，请改用 JPEG" }), true;
    }
    const kindMap = { jpg: "image", jpeg: "image", png: "image", webp: "image", gif: "image", avif: "image",
      mp3: "audio", wav: "audio", m4a: "audio", ogg: "audio", aac: "audio",
      mp4: "video", webm: "video", mov: "video", m4v: "video" };
    const kind = kindMap[ext];
    if (!kind) return send(res, 400, { ok: false, error: "不支持的文件类型：." + ext }), true;

    const field = (k) => { const p = parts.find((x) => x.name === k); return p ? p.data.toString("utf8") : ""; };
    const vis = field("visibility") === "private" ? "private" : "public";
    const groupId = field("groupId") || null;
    const name = field("name") || file.filename;
    const sha = field("sha256");

    if (sha) {
      const dup = state.media.find((x) => x.sha256 === sha && !x.deletedAt);
      if (dup) return send(res, 200, { ok: true, duplicate: true, item: out(dup) }), true;
    }

    const key = (vis === "private" ? "p/" : "u/") + "2601/" + id("k") + "." + ext;
    state.files.set(key, { buf: file.data, type: file.type || "application/octet-stream", uploaded: now() });
    let thumbKey = null;
    const thumb = parts.find((p) => p.name === "thumb" && p.filename);
    if (thumb) {
      thumbKey = key.replace(/\.[^.]+$/, "") + ".thumb.jpg";
      state.files.set(thumbKey, { buf: thumb.data, type: "image/jpeg", uploaded: now() });
    }
    const dev = field("device");
    if (dev && state.blocked.has(dev)) return send(res, 403, { ok: false, error: "这台设备已被限制上传" }), true;
    const item = {
      id: id("m"), r2key: key, thumbKey, name, groupId, kind,
      mime: file.type || "application/octet-stream", size: file.data.length,
      width: Number(field("w")) || null, height: Number(field("h")) || null,
      sort: state.media.length, note: "", tags: [], fav: false, likes: [],
      visibility: vis, status: "approved", uploader: "主人家",
      takenAt: Number(field("takenAt")) || null, sha256: sha || null,
      createdAt: now(), updatedAt: now(), deletedAt: null, device: dev || null,
    };
    state.media.push(item);
    send(res, 200, { ok: true, item: out(item) });
    return true;
  }

  if (method === "PATCH" && !sub) {
    const b = JSON.parse((await readBody(req)).toString() || "{}");
    const m = state.media.find((x) => x.id === b.id);
    if (!m) return send(res, 404, { ok: false, error: "素材不存在" }), true;
    if ("name" in b) m.name = String(b.name || "").trim() || m.name;
    if ("groupId" in b) m.groupId = b.groupId || null;
    if ("visibility" in b) {
      const to = b.visibility === "private" ? "private" : "public";
      const want = to === "private" ? "p/" : "u/";
      if (m.r2key.indexOf(want) !== 0) {
        const nk = want + m.r2key.slice(2);
        const f = state.files.get(m.r2key);
        if (f) { state.files.set(nk, f); state.files.delete(m.r2key); }
        let nt;
        if (m.thumbKey) {
          nt = want + m.thumbKey.slice(2);
          const tf = state.files.get(m.thumbKey);
          if (tf) { state.files.set(nt, tf); state.files.delete(m.thumbKey); }
        }
        m.r2key = nk; m.thumbKey = nt === undefined ? m.thumbKey : nt;
      }
      m.visibility = to;
    }
    if ("fav" in b) m.fav = !!b.fav;
    if ("likes" in b) m.likes = Array.isArray(b.likes) ? b.likes.slice(0, 50) : [];
    if ("status" in b) m.status = b.status === "pending" ? "pending" : "approved";
    if ("takenAt" in b) m.takenAt = Number(b.takenAt) || null;
    m.updatedAt = now();
    send(res, 200, { ok: true, item: out(m) });
    return true;
  }

  if (method === "DELETE" && !sub) {
    const many = u.get("ids") || u.get("id") || "";
    const ids = many.split(",").filter(Boolean);
    const hard = u.get("hard") === "1";
    let done = 0;
    ids.forEach((mid) => {
      const m = state.media.find((x) => x.id === mid);
      if (!m) return;
      if (!hard) {
        if (!m.deletedAt) { m.deletedAt = now(); moveTo(m, "x/"); done++; }
      } else {
        state.files.delete(m.r2key);
        if (m.thumbKey) state.files.delete(m.thumbKey);
        state.media = state.media.filter((x) => x.id !== mid);
        done++;
      }
    });
    send(res, 200, { ok: true, deleted: done, hard });
    return true;
  }

  if (method === "GET" && !sub) {
    const gid = u.get("group");
    const kind = u.get("kind");
    const q = (u.get("q") || "").trim();
    const vis = u.get("visibility");
    const status = u.get("status");
    const trash = u.get("trash") === "1";
    const limit = Math.min(500, Number(u.get("limit") || 60));
    const offset = Math.max(0, Number(u.get("offset") || 0));

    let list = state.media.slice();
    if (trash) list = list.filter((m) => m.deletedAt);
    else list = list.filter((m) => !m.deletedAt);
    if (!trash) {
      if (status === "pending") list = list.filter((m) => m.status === "pending");
      else if (status !== "all") list = list.filter((m) => m.status === "approved");
    }
    if (gid === "none") list = list.filter((m) => !m.groupId);
    else if (gid) list = list.filter((m) => m.groupId === gid);
    if (kind && kind !== "all") list = list.filter((m) => m.kind === kind);
    if (vis) list = list.filter((m) => m.visibility === vis);
    if (u.get("fav") === "1") list = list.filter((m) => m.fav);
    if (q) list = list.filter((m) => (m.name || "").indexOf(q) >= 0);

    list.sort((a, b) => (trash ? b.deletedAt - a.deletedAt : (a.sort - b.sort) || (b.createdAt - a.createdAt)));
    send(res, 200, { ok: true, items: list.slice(offset, offset + limit).map(out), total: list.length, limit, offset });
    return true;
  }

  send(res, 404, { ok: false, error: "本地 mock 未实现：" + method + " /api/media/" + sub });
  return true;
}

module.exports = { handleApi, serveFile, state, _parseMultipart: parseMultipart };
