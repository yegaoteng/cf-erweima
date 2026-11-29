const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const DEFAULT_LOGO_URL = 'https://b.yenb.cc.cd/one/generated_image_1795775470203_0.jpg';
const STYLE_KEY = 'qr.style';
const LOGO_KEY = 'qr.withLogo';

let BASE = location.origin;
let ITEMS = [];
let EDIT_ID = '';
let toastTimer = null;

let STYLE = localStorage.getItem(STYLE_KEY) || 'mono';
let WITH_LOGO = localStorage.getItem(LOGO_KEY) === '1';
let LOGO_SMALL = null; // 预处理成 256px 的小图，避免 5760px 大图反复解码

async function api(path, opts = {}) {
  const res = await fetch('/api' + path, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
  });
  let data = {};
  try { data = await res.json(); } catch { /* ignore */ }
  if (!res.ok) throw new Error(data.error || `请求失败 (${res.status})`);
  return data;
}

function toast(text) {
  const el = $('#toast');
  el.textContent = text;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 2200);
}

function show(sel) { $(sel).classList.remove('hidden'); }
function hide(sel) { $(sel).classList.add('hidden'); }

/* ---------- 登录 ---------- */

async function onLogin(e) {
  e.preventDefault();
  $('#loginErr').textContent = '';
  try {
    await api('/login', { method: 'POST', body: JSON.stringify({ password: $('#password').value }) });
    $('#password').value = '';
    hide('#login');
    show('#app');
    await initData();
  } catch (err) {
    $('#loginErr').textContent = err.message;
  }
}

async function onLogout() {
  await api('/logout', { method: 'POST' }).catch(() => {});
  hide('#app');
  show('#login');
}

/* ---------- Logo ---------- */

function setLogoStatus(text, isErr) {
  const el = $('#logoStatus');
  el.textContent = text;
  el.classList.toggle('err-text', !!isErr);
}

function loadImage(src, cross) {
  return new Promise((resolve, reject) => {
    const im = new Image();
    if (cross) im.crossOrigin = 'anonymous';
    im.onload = () => resolve(im);
    im.onerror = () => reject(new Error('图片加载失败'));
    im.src = src;
  });
}

// 大图先等比裁切缩成 256px PNG（同源 dataURL），后面绘制/导出都用它
async function shrinkLogo(img) {
  const S = 256;
  const cv = document.createElement('canvas');
  cv.width = S; cv.height = S;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, S, S);
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  const side = Math.min(iw, ih);
  ctx.drawImage(img, (iw - side) / 2, (ih - side) / 2, side, side, 0, 0, S, S);
  return loadImage(cv.toDataURL('image/png'), false);
}

async function applyLogo(img, label) {
  LOGO_SMALL = await shrinkLogo(img);
  $('#logoPreview').src = LOGO_SMALL.src;
  show('#logoPreview');
  setLogoStatus(label);
  redrawAll();
}

async function useRemoteLogo() {
  setLogoStatus('正在加载默认链接…');
  try {
    let im;
    try {
      // 走 Worker 同源代理，保证 Canvas 不被跨域污染
      im = await loadImage('/api/logo?v=1', false);
    } catch {
      // 代理不可用时兜底直连（要求源站允许 CORS，否则会失败并提示上传）
      im = await loadImage(DEFAULT_LOGO_URL, true);
    }
    await applyLogo(im, '默认链接已就绪');
  } catch {
    setLogoStatus('默认链接不可用，请上传本地图片', true);
    toast('默认 Logo 加载失败，可上传本地图片');
  }
}

async function onLocalLogo(e) {
  const f = e.target.files?.[0];
  if (!f) return;
  if (!f.type.startsWith('image/')) return toast('请选择图片文件');
  if (f.size > 10 * 1024 * 1024) return toast('图片请控制在 10MB 以内');
  setLogoStatus('正在读取本地图片…');
  try {
    const dataUrl = await new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result);
      fr.onerror = () => reject(new Error('读取失败'));
      fr.readAsDataURL(f);
    });
    const im = await loadImage(dataUrl, false);
    await applyLogo(im, '本地图片已就绪');
    toast('Logo 已更新');
  } catch {
    setLogoStatus('本地图片读取失败', true);
  }
  e.target.value = '';
}

/* ---------- 二维码绘制 ---------- */

function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function isFinder(r, c, n) {
  return (r < 7 && c < 7) || (r < 7 && c >= n - 7) || (r >= n - 7 && c < 7);
}

// 三个定位角始终保持纯深色高对比，彩色/渐变只作用于数据区
function moduleColor(style, r, c, n) {
  if (isFinder(r, c, n)) {
    if (style === 'festive') return '#7f1d1d';
    if (style === 'color') return '#1e3a8a';
    return '#0f172a';
  }
  const t = (r + c) / (2 * (n - 1));
  if (style === 'color') return `hsl(${Math.round(212 + 72 * t)}, 82%, ${Math.round(46 - 6 * t)}%)`;
  if (style === 'festive') return `hsl(${Math.round(2 + 36 * t)}, ${Math.round(72 - 10 * t)}%, ${Math.round(38 + 8 * t)}%)`;
  return '#0f172a';
}

function drawCenterLogo(ctx, dim, img) {
  const box = Math.round(dim * 0.22);
  const x = (dim - box) / 2;
  const y = (dim - box) / 2;
  const pad = Math.max(3, Math.round(dim * 0.012));

  ctx.save();
  ctx.shadowColor = 'rgba(15,23,42,.18)';
  ctx.shadowBlur = dim * 0.02;
  ctx.shadowOffsetY = dim * 0.006;
  ctx.fillStyle = '#ffffff';
  roundRect(ctx, x, y, box, box, box * 0.18);
  ctx.fill();
  ctx.restore();

  ctx.strokeStyle = 'rgba(37,99,235,.25)';
  ctx.lineWidth = Math.max(1, dim * 0.004);
  roundRect(ctx, x, y, box, box, box * 0.18);
  ctx.stroke();

  const size = box - 2 * pad;
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  const side = Math.min(iw, ih);
  ctx.save();
  roundRect(ctx, x + pad, y + pad, size, size, box * 0.12);
  ctx.clip();
  ctx.drawImage(img, (iw - side) / 2, (ih - side) / 2, side, side, x + pad, y + pad, size, size);
  ctx.restore();
}

function drawQR(canvas, m, scale, opts = {}) {
  const style = opts.style || STYLE;
  const withLogo = opts.logo !== undefined ? opts.logo : WITH_LOGO;
  const quiet = 4;
  const n = m.size;
  const dim = (n + quiet * 2) * scale;
  canvas.width = dim;
  canvas.height = dim;

  const ctx = canvas.getContext('2d');
  ctx.fillStyle = style === 'festive' ? '#fff8ed' : '#ffffff';
  ctx.fillRect(0, 0, dim, dim);

  // 节日风：安静区内画金色细框与四角小点，不碰定位角
  if (style === 'festive') {
    const pad = scale * 1.6;
    ctx.strokeStyle = '#d4a13a';
    ctx.lineWidth = Math.max(2, scale * 1.2);
    ctx.strokeRect(pad, pad, dim - 2 * pad, dim - 2 * pad);
    ctx.fillStyle = '#d4a13a';
    const p = pad * 2;
    for (const [cx, cy] of [[p, p], [dim - p, p], [p, dim - p], [dim - p, dim - p]]) {
      ctx.beginPath();
      ctx.arc(cx, cy, Math.max(1.5, scale * 0.9), 0, Math.PI * 2);
      ctx.fill();
    }
  }

  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (m.bits[r * n + c] !== '1') continue;
      ctx.fillStyle = moduleColor(style, r, c, n);
      ctx.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale);
    }
  }

  if (withLogo && LOGO_SMALL) drawCenterLogo(ctx, dim, LOGO_SMALL);
}

function redrawAll() {
  document.querySelectorAll('.qr-card').forEach((card) => {
    const cv = card.querySelector('canvas.qr-thumb');
    if (card._matrix && cv) drawQR(cv, card._matrix, 3);
  });
}

function downloadPng(m) {
  if (WITH_LOGO && !LOGO_SMALL) {
    toast('请先加载 Logo，或关闭「中心叠加 Logo」');
    return;
  }
  const cv = document.createElement('canvas');
  drawQR(cv, m, 12, { style: STYLE, logo: WITH_LOGO });
  cv.toBlob((blob) => {
    if (!blob) return toast('PNG 生成失败，请换成默认链接或本地图片');
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `qr-${m.id}-${STYLE}${WITH_LOGO ? '-logo' : ''}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('PNG 已下载');
  }, 'image/png');
}

/* ---------- 列表 ---------- */

async function initData() {
  const cfg = await api('/config');
  BASE = cfg.base;
  $('#baseHint').textContent = BASE;
  await loadList();
  if (WITH_LOGO) useRemoteLogo();
}

async function loadList() {
  const { items } = await api('/qrs');
  ITEMS = items;
  $('#count').textContent = String(items.length);
  const list = $('#list');
  list.innerHTML = '';

  if (!items.length) {
    list.innerHTML = '<div class="empty">还没有二维码，先在上面创建一个吧 👆</div>';
    return;
  }

  for (const it of items) {
    const card = document.createElement('div');
    card.className = 'qr-card';
    card.dataset.id = it.id;
    card.innerHTML = `
      <div class="qr-head">
        <canvas class="qr-thumb"></canvas>
        <div class="qr-meta">
          <div class="qr-name">${esc(it.name)}</div>
          <div class="qr-id">/q/${esc(it.id)}</div>
          <span class="status ${it.enabled ? 'on' : 'off'}">${it.enabled ? '启用中' : '已停用'}</span>
        </div>
      </div>
      <div class="qr-target" title="${esc(it.target_url)}">→ ${esc(it.target_url)}</div>
      <div class="qr-actions">
        <button class="btn tiny" data-act="copy">复制扫码链接</button>
        <button class="btn tiny" data-act="png">下载 PNG</button>
        <button class="btn tiny" data-act="edit">改链接</button>
        <button class="btn tiny" data-act="toggle">${it.enabled ? '停用' : '启用'}</button>
        <button class="btn tiny danger" data-act="del">删除</button>
      </div>`;
    list.appendChild(card);

    api('/qrs/' + encodeURIComponent(it.id) + '/matrix')
      .then((m) => { card._matrix = m; drawQR(card.querySelector('canvas'), m, 3); })
      .catch(() => { card.querySelector('canvas').replaceWith(Object.assign(document.createElement('div'), { className: 'qr-thumb muted', textContent: '生成失败' })); });

    card.addEventListener('click', (e) => onAction(e, card, it));
  }
}

async function onAction(e, card, it) {
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (!act) return;
  const id = it.id;

  try {
    if (act === 'copy') {
      const link = `${BASE}/q/${encodeURIComponent(id)}`;
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(link);
        toast('扫码链接已复制');
      } else {
        window.prompt('复制这个链接：', link);
      }
      return;
    }
    if (act === 'png') {
      const m = card._matrix || await api('/qrs/' + encodeURIComponent(id) + '/matrix');
      downloadPng(m);
      return;
    }
    if (act === 'edit') {
      EDIT_ID = id;
      $('#editId').textContent = id;
      $('#editUrl').value = it.target_url;
      $('#editErr').textContent = '';
      show('#modal');
      $('#editUrl').focus();
      return;
    }
    if (act === 'toggle') {
      const r = await api('/qrs/' + encodeURIComponent(id), {
        method: 'PATCH', body: JSON.stringify({ enabled: !it.enabled }),
      });
      toast(r.warning || (it.enabled ? '已停用，扫码返回 401' : '已启用'));
      await loadList();
      return;
    }
    if (act === 'del') {
      if (!window.confirm(`确定删除「${it.name}」(${id})？删除后该二维码立即失效。`)) return;
      const r = await api('/qrs/' + encodeURIComponent(id), { method: 'DELETE' });
      toast(r.warning || '已删除');
      await loadList();
    }
  } catch (err) {
    toast(err.message);
  }
}

/* ---------- 创建 / 编辑 ---------- */

async function onCreate(e) {
  e.preventDefault();
  const msg = $('#createMsg');
  msg.textContent = '';
  const fd = new FormData(e.target);
  const body = {
    name: String(fd.get('name') || '').trim(),
    target_url: String(fd.get('target_url') || '').trim(),
    id: String(fd.get('id') || '').trim(),
  };
  try {
    const r = await api('/qrs', { method: 'POST', body: JSON.stringify(body) });
    e.target.reset();
    msg.textContent = r.warning || `已创建 /q/${r.id}，可以下载 PNG 了`;
    await loadList();
  } catch (err) {
    msg.textContent = err.message;
  }
}

async function onEditSave() {
  const val = $('#editUrl').value.trim();
  $('#editErr').textContent = '';
  try {
    const r = await api('/qrs/' + encodeURIComponent(EDIT_ID), {
      method: 'PATCH', body: JSON.stringify({ target_url: val }),
    });
    hide('#modal');
    toast(r.warning || '链接已更新，原二维码继续可用');
    await loadList();
  } catch (err) {
    $('#editErr').textContent = err.message;
  }
}

/* ---------- 启动 ---------- */

$('#loginForm').addEventListener('submit', onLogin);
$('#logout').addEventListener('click', onLogout);
$('#createForm').addEventListener('submit', onCreate);
$('#reload').addEventListener('click', () => loadList().catch((e) => toast(e.message)));
$('#editCancel').addEventListener('click', () => hide('#modal'));
$('#editSave').addEventListener('click', onEditSave);
$('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') hide('#modal'); });
$('#editUrl').addEventListener('keydown', (e) => { if (e.key === 'Enter') onEditSave(); });

$('#style').value = STYLE;
$('#withLogo').checked = WITH_LOGO;
$('#style').addEventListener('change', (e) => {
  STYLE = e.target.value;
  localStorage.setItem(STYLE_KEY, STYLE);
  redrawAll();
});
$('#withLogo').addEventListener('change', (e) => {
  WITH_LOGO = e.target.checked;
  localStorage.setItem(LOGO_KEY, WITH_LOGO ? '1' : '0');
  if (WITH_LOGO && !LOGO_SMALL) useRemoteLogo();
  else redrawAll();
});
$('#useRemote').addEventListener('click', () => {
  WITH_LOGO = true;
  $('#withLogo').checked = true;
  localStorage.setItem(LOGO_KEY, '1');
  useRemoteLogo();
});
$('#logoFile').addEventListener('change', (e) => {
  WITH_LOGO = true;
  $('#withLogo').checked = true;
  localStorage.setItem(LOGO_KEY, '1');
  onLocalLogo(e);
});

(async function boot() {
  try {
    await initData();
    show('#app');
  } catch (err) {
    if (/未登录/.test(err.message)) show('#login');
    else { show('#login'); $('#loginErr').textContent = err.message; }
  }
})();
