import qrcode from 'qrcode-generator';

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const SESSION_MAX_AGE = 7 * 24 * 60 * 60;
const DEFAULT_LOGO_URL = 'https://b.yenb.cc.cd/one/generated_image_1795775470203_0.jpg';
const enc = (s) => new TextEncoder().encode(String(s));

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    // 扫码热路径：绝大多数请求由前置缓存直接应答，根本不会进到这里
    if (path.startsWith('/q/')) return handleScan(request, env, path);

    // 管理接口：默认 no-store；仅 /api/logo 是同源图片代理，允许边缘缓存
    if (path.startsWith('/api/')) return handleApi(request, env, ctx, path, url);

    // 兜底交回静态资源服务
    return env.ASSETS.fetch(request);
  },
};

/* ---------------- 扫码跳转 ---------------- */

function cacheTtl(env) {
  const n = Number(env.CACHE_TTL || 86400);
  if (!Number.isFinite(n)) return 86400;
  return Math.min(604800, Math.max(30, Math.floor(n)));
}

// 浏览器每次回源（max-age=0），但 Cloudflare 边缘长期缓存。
// 命中缓存时 Worker 与 D1 都不执行；改动时按 qr:<id> 标签清除。
function edgeHeaders(env, id) {
  return {
    'Cache-Control': 'public, max-age=0, must-revalidate',
    'Cloudflare-CDN-Cache-Control': `public, max-age=${cacheTtl(env)}`,
    'Cache-Tag': `qr:${id},qrs`,
  };
}

function plain(text, status, headers) {
  return new Response(text, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', ...headers },
  });
}

const noStoreText = (text, status) =>
  plain(text, status, { 'Cache-Control': 'no-store' });

async function handleScan(request, env, path) {
  let id;
  try {
    id = decodeURIComponent(path.slice(3)).replace(/\/+$/, '');
  } catch {
    return noStoreText('短码不合法', 400);
  }
  if (!ID_RE.test(id)) return noStoreText('短码不合法', 400);

  const h = edgeHeaders(env, id);
  const row = await env.DB
    .prepare('SELECT target_url, enabled FROM qr_codes WHERE id = ?')
    .bind(id)
    .first();

  // 404 / 401 也显式标记为可缓存，停用或删除后同样零 Worker 零 D1
  if (!row) return plain('二维码不存在', 404, h);
  if (Number(row.enabled) !== 1) return plain('该二维码已停用', 401, h);

  return new Response(null, {
    status: 302,
    headers: { Location: row.target_url, ...h },
  });
}

/* ---------------- 管理 API ---------------- */

function noStore(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function getCookie(header, name) {
  for (const part of (header || '').split(';')) {
    const i = part.indexOf('=');
    if (i >= 0 && part.slice(0, i).trim() === name) {
      return part.slice(i + 1).trim();
    }
  }
  return '';
}

function safeEq(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function sign(secret, msg) {
  const key = await crypto.subtle.importKey(
    'raw', enc(secret || ''), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  const buf = await crypto.subtle.sign('HMAC', key, enc(msg));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function isAuthed(request, env) {
  const raw = getCookie(request.headers.get('Cookie'), 'qr_session');
  const [ts, sig] = raw.split('.');
  if (!ts || !sig) return false;
  const now = Math.floor(Date.now() / 1000);
  const t = Number(ts);
  if (!Number.isFinite(t) || t > now + 60 || now - t > SESSION_MAX_AGE) return false;
  return safeEq(sig, await sign(env.SESSION_SECRET, ts));
}

async function doLogin(request, env) {
  const body = await request.json().catch(() => ({}));
  if (!body || body.password !== env.ADMIN_PASSWORD) {
    return noStore({ error: '密码错误' }, 401);
  }
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = await sign(env.SESSION_SECRET, ts);
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Set-Cookie': `qr_session=${ts}.${sig}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MAX_AGE}${secure}`,
    },
  });
}

function doLogout(request) {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Set-Cookie': `qr_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure}`,
    },
  });
}

async function handleApi(request, env, ctx, path, url) {
  if (request.method === 'POST' && path === '/api/login') return doLogin(request, env);
  if (request.method === 'POST' && path === '/api/logout') return doLogout(request);

  if (!(await isAuthed(request, env))) {
    return noStore({ error: '未登录或会话已过期' }, 401);
  }

  if (request.method === 'GET' && path === '/api/logo') return proxyLogo(env);
  if (request.method === 'GET' && path === '/api/config') {
    return noStore({ base: publicBase(env, url) });
  }
  if (request.method === 'GET' && path === '/api/qrs') return listQrs(env);
  if (request.method === 'POST' && path === '/api/qrs') {
    return createQr(request, env, ctx);
  }

  const m = path.match(/^\/api\/qrs\/([^/]+)(?:\/(matrix))?$/);
  if (m) {
    let id;
    try { id = decodeURIComponent(m[1]); } catch { return noStore({ error: '短码不合法' }, 400); }
    if (!ID_RE.test(id)) return noStore({ error: '短码不合法' }, 400);

    if (m[2] === 'matrix' && request.method === 'GET') return qrMatrix(env, url, id);
    if (request.method === 'PATCH') return updateQr(request, env, ctx, id);
    if (request.method === 'DELETE') return deleteQr(env, ctx, id);
  }

  return noStore({ error: '接口不存在' }, 404);
}

// 把外部 Logo 转成同源响应，Canvas 才能安全导出 PNG（不污染画布）。
// 只代理配置中的固定 URL，不接受任意地址，避免被当成公开图片代理。
async function proxyLogo(env) {
  const src = String(env.LOGO_URL || DEFAULT_LOGO_URL);
  let u;
  try { u = new URL(src); } catch { return noStore({ error: 'LOGO_URL 配置不合法' }, 500); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') {
    return noStore({ error: 'LOGO_URL 只支持 http(s)' }, 500);
  }
  try {
    const upstream = await fetch(u.toString(), {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; QRManager/1.0)',
        'Accept': 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
      },
      cf: { cacheTtl: 3600, cacheEverything: true },
    });
    if (!upstream.ok) return noStore({ error: `Logo 源站返回 ${upstream.status}` }, 502);
    const type = (upstream.headers.get('content-type') || 'image/jpeg').split(';')[0];
    if (!/^image\//.test(type)) return noStore({ error: 'Logo 地址未返回图片' }, 502);
    return new Response(upstream.body, {
      headers: {
        'Content-Type': type,
        'Cache-Control': 'public, max-age=3600',
        'Cache-Tag': 'logo',
      },
    });
  } catch (e) {
    return noStore({ error: `Logo 拉取失败：${e.message}` }, 502);
  }
}

async function listQrs(env) {
  const { results } = await env.DB
    .prepare('SELECT id, name, target_url, enabled, created_at, updated_at FROM qr_codes ORDER BY created_at DESC')
    .all();
  return noStore({ items: results });
}

function normalizeTarget(v) {
  if (typeof v !== 'string' || !v.trim()) return null;
  let u;
  try { u = new URL(v.trim()); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  return u.toString();
}

function randomId() {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => (b % 36).toString(36)).join('');
}

// 每次改动都清掉该短码的边缘缓存；下次扫码回源一次重建缓存
async function purgeQr(ctx, id) {
  try {
    if (ctx?.cache && typeof ctx.cache.purge === 'function') {
      await ctx.cache.purge({ tags: [`qr:${id}`] });
      return null;
    }
    return '当前环境不支持缓存清除（本地 dev 常见），改动将在 CACHE_TTL 到期后全网生效';
  } catch {
    return '缓存清除失败，改动将在 CACHE_TTL 到期后全网生效';
  }
}

async function createQr(request, env, ctx) {
  const b = await request.json().catch(() => ({}));
  const target = normalizeTarget(b.target_url);
  if (!target) return noStore({ error: '目标链接必须是 http(s):// 开头的完整地址' }, 400);

  const name = String(b.name || '').trim().slice(0, 80) || '未命名';
  const id = String(b.id || '').trim() || randomId();
  if (!ID_RE.test(id)) {
    return noStore({ error: '短码只能含字母、数字、下划线、短横线，最长 64 位' }, 400);
  }

  const now = Math.floor(Date.now() / 1000);
  try {
    await env.DB
      .prepare('INSERT INTO qr_codes (id, name, target_url, enabled, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)')
      .bind(id, name, target, now, now)
      .run();
  } catch (e) {
    if (/UNIQUE|constraint/i.test(String(e))) {
      return noStore({ error: '该短码已存在，换一个吧' }, 409);
    }
    throw e;
  }

  const warning = await purgeQr(ctx, id);
  return noStore({ ok: true, id, warning }, 201);
}

async function updateQr(request, env, ctx, id) {
  const b = await request.json().catch(() => ({}));
  const sets = [];
  const vals = [];

  if ('name' in b) {
    sets.push('name = ?');
    vals.push(String(b.name || '').trim().slice(0, 80) || '未命名');
  }
  if ('target_url' in b) {
    const t = normalizeTarget(b.target_url);
    if (!t) return noStore({ error: '目标链接不合法' }, 400);
    sets.push('target_url = ?');
    vals.push(t);
  }
  if ('enabled' in b) {
    sets.push('enabled = ?');
    vals.push(b.enabled ? 1 : 0);
  }
  if (!sets.length) return noStore({ error: '没有可更新的字段' }, 400);

  sets.push('updated_at = ?');
  vals.push(Math.floor(Date.now() / 1000));
  vals.push(id);

  const r = await env.DB
    .prepare(`UPDATE qr_codes SET ${sets.join(', ')} WHERE id = ?`)
    .bind(...vals)
    .run();
  if (!r?.meta?.changes) return noStore({ error: '二维码不存在' }, 404);

  const warning = await purgeQr(ctx, id);
  return noStore({ ok: true, warning });
}

async function deleteQr(env, ctx, id) {
  await env.DB.prepare('DELETE FROM qr_codes WHERE id = ?').bind(id).run();
  const warning = await purgeQr(ctx, id);
  return noStore({ ok: true, warning });
}

/* ---------------- 二维码图片数据 ---------------- */

function publicBase(env, url) {
  return String(env.PUBLIC_BASE_URL || new URL(url).origin).replace(/\/+$/, '');
}

async function qrMatrix(env, url, id) {
  const row = await env.DB.prepare('SELECT id FROM qr_codes WHERE id = ?').bind(id).first();
  if (!row) return noStore({ error: '二维码不存在' }, 404);

  const text = `${publicBase(env, url)}/q/${encodeURIComponent(id)}`;
  try {
    // H 级纠错（约 30% 容错），中心叠加 Logo 后仍可稳定识别
    const qr = qrcode(0, 'H');
    qr.addData(text);
    qr.make();
    const size = qr.getModuleCount();
    let bits = '';
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) bits += qr.isDark(r, c) ? '1' : '0';
    }
    return noStore({ id, size, bits, text });
  } catch (e) {
    return noStore({ error: `二维码生成失败：${e.message}` }, 500);
  }
}
