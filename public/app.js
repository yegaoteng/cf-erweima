const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let BASE = location.origin;
let ITEMS = [];
let EDIT_ID = '';
let toastTimer = null;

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

/* ---------- 二维码绘制 ---------- */

function drawQR(canvas, m, scale) {
  const quiet = 4;
  const dim = (m.size + quiet * 2) * scale;
  canvas.width = dim;
  canvas.height = dim;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, dim, dim);
  ctx.fillStyle = '#0f172a';
  for (let r = 0; r < m.size; r++) {
    for (let c = 0; c < m.size; c++) {
      if (m.bits[r * m.size + c] === '1') {
        ctx.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale);
      }
    }
  }
}

function downloadPng(m) {
  const cv = document.createElement('canvas');
  drawQR(cv, m, 10);
  cv.toBlob((blob) => {
    if (!blob) return toast('PNG 生成失败');
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `qr-${m.id}.png`;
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

    // 缩略图异步取矩阵，结果缓存在卡片上供下载 PNG 复用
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

(async function boot() {
  try {
    await initData();
    show('#app');
  } catch (err) {
    if (/未登录/.test(err.message)) show('#login');
    else { show('#login'); $('#loginErr').textContent = err.message; }
  }
})();
