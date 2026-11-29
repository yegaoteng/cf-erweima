# 动态二维码管理平台（Cloudflare Worker + D1）

自用型动态二维码：二维码图片内容**永远固定**为 `https://你的域名/q/短码`，在后台随时改跳转地址、停用、启用、删除，都不用重新生成或重新印刷图片。数据存 D1，界面蓝色主题，PNG 可按**单色 / 蓝紫渐变 / 节日红金**三种风格导出，并可叠加中心 Logo。

## 核心：扫码时 Worker 和 D1 都不跑

这是靠 Cloudflare 的 **Workers Cache**（缓存在 Worker 之前）做到的，不是普通的 `caches.default`：

```
扫码 GET /q/poster-a
   │
   ├─ 边缘缓存 HIT ──────────────▶ 直接返回 302 / 401（Worker 0 次、D1 0 次、无 CPU 计费）
   │
   └─ MISS（首次 或 改动后第一次）
        └─▶ Worker 查 D1 一行 ─▶ 302 + Cache-Tag: qr:poster-a ─▶ 写回边缘缓存

后台改链接 / 停用 / 删除
   └─▶ /api/* (no-store) ─▶ 更新 D1 ─▶ ctx.cache.purge({tags:["qr:poster-a"]}) ─▶ 下次扫码回源一次

管理台 HTML / CSS / JS
   └─▶ Workers Static Assets 由边缘直接返回，不进 Worker
```

关键设计：

- `wrangler.toml` 里的 `[cache] enabled = true` 一行开启前置缓存，命中时 Worker 完全不执行。
- 302 / 401 / 404 都显式带可缓存头。401 和 404 默认不可缓存，这里用 `Cloudflare-CDN-Cache-Control` 显式标记，所以**停用或删除之后同样零 Worker 零 D1**。
- 每个响应带 `Cache-Tag: qr:<id>,qrs`；任何改动都按 `qr:<id>` 精确清除，无需 Zone ID、API Token、自定义域或 Cache Rules。
- 响应同时给浏览器 `Cache-Control: public, max-age=0, must-revalidate`，只让 Cloudflare 长缓存、不让浏览器缓存 302，保证改完链接**立刻生效**。
- 管理数据接口 `/api/*` 一律 `Cache-Control: no-store`，不会被边缘缓存；唯一例外是 `/api/logo`（同源图片代理，允许缓存 1 小时），且它只在管理台打开时请求，**不影响扫码热路径**。
- 登录用 HMAC 签名的 HttpOnly Cookie，管理接口全部校验。生产环境建议再套一层 Cloudflare Access 加固。

> 唯一会跑 Worker 的时刻：首次扫码、以及每次改动后的第一次扫码。这是「可随时改目标地址」必然的代价，已经是理论最优。

**因为热路径不执行 Worker，本项目不做实时扫码计数**（计数会强制每次跑 Worker 写 D1）。需要数据请看 Cloudflare Web Analytics 或 Workers 日志。

## 切换风格导出 PNG

管理台「导出风格」工具条作用于**所有卡片**：切换后列表缩略图实时重绘，点任意「下载 PNG」就按当前设置导出。设置存在浏览器 localStorage，下次打开自动沿用。

| 风格 | 效果 |
| --- | --- |
| 经典单色 | 白底 + 深色模块，印刷最稳 |
| 蓝紫渐变 | 数据区从蓝渐变到紫，三个定位角保持纯深蓝 |
| 节日红金 | 暖米底、红→金渐变模块、金色细框与四角点缀 |

三种风格都保持定位角纯色高对比，不影响识别。

**中心 Logo** 与风格可自由组合（例如「节日红金 + Logo」）：

- 默认使用 `LOGO_URL`（已填你给的 `https://b.yenb.cc.cd/one/generated_image_1795775470203_0.jpg`）。Worker 通过 `/api/logo` 把它代理成**同源**响应再交给 Canvas，这样 `toBlob()` 不会因跨域污染而失败。
- 只代理配置里的固定 URL，不接受任意地址，也不会变成公开图片代理。
- 若源站拒绝 Worker 拉取或不允许 CORS，界面会提示；点「上传本地」选一张图片即可（走 FileReader → dataURL，同样不会污染画布）。
- 大图会先裁切缩到 256px 再绘制，5760×5760 的原图不会拖慢导出。

为了叠加 Logo 仍可扫，二维码矩阵已改为 **H 级纠错**（约 30% 容错），Logo 占中心约 22% 边长。短码内容没变，所以：

- 已经印出去的旧 PNG **依然有效**（指向同一个 `/q/短码`）
- 重新下载的 PNG 矩阵更密一些，但扫码结果相同

渲染全部在浏览器 Canvas 完成，不依赖外部 CDN，也不增加任何扫码时的 Worker / D1 开销。四种组合的效果示意见 `examples/风格预览.png`（第 4 张中心的 LOGO 为占位示意，实际会显示 `LOGO_URL` 那张图）。

## 快速开始

要求：**Wrangler ≥ 4.69**，`compatibility_date ≥ 2026-05-01`（本项目已设为 2026-11-28）。

```bash
npm install

# 1. 创建 D1 并把输出的 database_id 填进 wrangler.toml
npx wrangler d1 create qr-manager-db

# 2. 建表
npm run db:init

# 3. 设置密钥（会覆盖 wrangler.toml 里的占位值）
npx wrangler secret put ADMIN_PASSWORD
npx wrangler secret put SESSION_SECRET   # 一串长随机字符串，openssl rand -hex 32

# 4. 部署
npm run deploy
```

打开部署给的网址，用 `ADMIN_PASSWORD` 登录即可。

### 本地开发

```bash
cp .dev.vars.example .dev.vars   # 填上密码和密钥
npm run db:local
npm run dev
```

本地 `wrangler dev` 不支持前置缓存清除是正常现象，接口会返回 `warning: 当前环境不支持缓存清除…`，功能照常可用；部署到线上后自动生效。

### 绑定自定义域名（推荐）

二维码里存的是 `/q/短码`，建议给 Worker 绑一个短域名（如 `qr.example.com`），码更稀疏、更好扫。若同时用多个域名访问，务必在 `wrangler.toml` 里显式设置 `PUBLIC_BASE_URL`，保证生成的二维码指向固定域名。

## 验证缓存是否生效

```bash
curl -I https://qr.example.com/q/poster-a
curl -I https://qr.example.com/q/poster-a
```

第一次 `cf-cache-status: MISS`（Worker + D1 各跑一次），第二次应为 `cf-cache-status: HIT`，此时不执行 Worker、不查 D1。改一次链接后再请求，会再 MISS 一次然后恢复 HIT。停用后请求应返回 `HTTP 401`，且同样能命中 HIT。

**排障**：若第二次仍是 `BYPASS`，先确认 Wrangler ≥ 4.69、`compatibility_date` ≥ 2026-05-01。若仍不行，把 `src/index.js` 里 `edgeHeaders()` 的 `Cache-Control` 改成 `public, max-age=60`（浏览器最多缓存 60 秒），保留 `Cloudflare-CDN-Cache-Control` 不动即可。除 `/api/logo` 外，`/api/*` 一定是 `BYPASS`，这是刻意设计的。

## 配置项

| 配置 | 说明 |
| --- | --- |
| `ADMIN_PASSWORD` | 管理台登录密码，**务必用 secret** |
| `SESSION_SECRET` | Cookie 签名密钥，**务必用 secret** |
| `CACHE_TTL` | 边缘缓存秒数，默认 86400。改动会主动 purge，可设大；若 purge 不可用则靠它兜底 |
| `PUBLIC_BASE_URL` | 二维码短链前缀，多域名时必填 |
| `LOGO_URL` | 中心 Logo 图片地址，默认已填你给的链接。换图改这里即可 |
| `cache.cross_version_cache` | 默认注释。开启后部署新版仍复用旧缓存；改动了 `/q/` 逻辑时不要开 |

## 目录结构

```
qr-manager/
├── wrangler.toml          # Workers Cache / Static Assets / D1 / LOGO_URL
├── schema.sql             # D1 建表
├── src/index.js           # 扫码跳转 + 管理 API + H 级纠错矩阵 + Logo 同源代理
├── public/
│   ├── index.html         # 管理台（蓝色主题 + 导出风格工具条）
│   ├── style.css
│   └── app.js             # 三种风格渲染 + Logo 叠加 + PNG 下载
└── package.json
```

## 几点提醒

- 短码只允许字母、数字、`_`、`-`，最长 64 位；目标地址只允许 `http(s)://`，避免 `javascript:` 之类的手滑。
- 删掉的短码可以被重新创建，创建时也会清一次缓存，不会残留旧跳转。
- PNG 由浏览器 Canvas 本地渲染导出，不依赖任何外部 CDN。若默认 Logo 链接被源站拦截，用管理台「上传本地」即可，不必改代码。
- 扫码停用返回的是纯文本 401；如果想换成自定义提示页，改 `handleScan` 里那一行即可，记得保留同样的缓存头。
