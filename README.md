# 片刻 · pianke

> 记下此刻，片刻成笺 —— 部署在 **Cloudflare Workers** 上的单用户私人便笺。
> 前端 `Workers Static Assets`，接口 `Hono`，数据 `D1`，附件 `R2`（可选），定时备份 `Cron + WebDAV`。

| 项目 | 说明 |
|---|---|
| 运行环境 | Cloudflare Workers（免费版可用） |
| 前端 | Vite + TypeScript + 手写 CSS，无框架、无 UI 库 |
| 存储 | D1（便笺 / 版本 / 分享 / 设置 / 附件元数据）· R2（附件本体，可选） |
| 部署 | GitHub Actions → `cloudflare/wrangler-action` |
| 许可 | MIT |

---

## 01 系统预览

| 登录（浅色） | 登录（深色） |
|---|---|
| ![](docs/screenshots/login-light.png) | ![](docs/screenshots/login-dark.png) |

| 便笺主界面（浅色） | 便笺主界面（深色） |
|---|---|
| ![](docs/screenshots/app-light.png) | ![](docs/screenshots/app-dark.png) |

| 表情选择器 | 列表右键菜单 |
|---|---|
| ![](docs/screenshots/app-emoji.png) | ![](docs/screenshots/app-contextmenu.png) |

| 设置页 | 背景图与蒙版 |
|---|---|
| ![](docs/screenshots/settings-light.png) | ![](docs/screenshots/settings-bg.png) |

| 分享链接管理 | 公开分享页 | 移动端 |
|---|---|---|
| ![](docs/screenshots/shares-light.png) | ![](docs/screenshots/share-page-light.png) | ![](docs/screenshots/app-mobile.png) |

---

## 02 功能

| 模块 | 能力 |
|---|---|
| 便笺 | 新建 / 编辑 / 删除 / 置顶 / 归档 / 六色纸签（默认灰）；标题取正文首行，可右键重命名 |
| 编辑器 | 所见即所得富文本：粗体 / 斜体 / 下划线 / 删除线 / 列表 / 左中右对齐 / 表情包；无 Markdown 语法 |
| 附件 | 图片 / 视频 / 音频 / 任意文件；拖拽与粘贴上传；图片自动压 WebP；支持 Range 播放视频 |
| 列表 | 全文搜索（命中高亮）、置顶、颜色标记、右键菜单（打开 / 重命名 / 置顶 / 换色 / 分享 / 版本 / 复制 / 导出 / 归档 / 删除） |
| 版本历史 | 按间隔自动存档，可预览、回滚（回滚前自动存档）、删单条、按份数自动清理 |
| 分享 | 公开只读链接，可设访问口令（PBKDF2）与有效期，可撤销，带浏览统计 |
| 设置 | 站点名称与描述、字号 12–48px / 行距 1.2–3.6 / 字体、自动保存延迟、多端刷新间隔、版本策略、分享默认有效期、登录保持天数、背景图与蒙版 |
| 备份 | WebDAV 定时推送（频率 + 保留份数）、手动立即备份、JSON 导入导出、清理未引用附件 |
| 外观 | 浅色 / 深色 / 跟随系统三态，首屏不闪白；侧栏可拖拽调宽；登录页与笔记页可换背景图 |
| 交互 | `Alt+N` 新建、`Ctrl/⌘+K` 搜索、`Ctrl/⌘+S` 立即保存 |

---

## 03 架构

```
浏览器
  ├── GET /             → 静态 index.html（免费，不进 Worker）
  ├── GET /assets/*     → 静态资源（免费，immutable 缓存）
  ├── GET /s/<token>    → Worker 转读 share.html（分享页壳）
  └── /api/*            → Worker（Hono）
                            ├── D1：便笺 / 版本 / 分享 / 设置 / 附件元数据
                            ├── R2：附件本体（可选，未绑定降级 D1 ≤2MB）
                            └── WebDAV：Cron 定时备份
```

只有 `/api/*` 与 `/s/*` 会消耗 Workers 请求额度；页面与静态资源不占。

| 层 | 关键文件 |
|---|---|
| 入口与定时任务 | `src/index.ts`（`/api` 路由、`/s` 分享页、`scheduled`） |
| 接口 | `src/api.ts` |
| 认证 | `src/auth.ts`（PBKDF2 + pepper、HMAC 签名 Cookie） |
| 加密 | `src/seal.ts`（AES-GCM，存 WebDAV 密码） |
| 数据 | `src/db.ts` · `src/history.ts` · `src/shares.ts` · `src/attachments.ts` · `src/backgrounds.ts` |
| 配置与备份 | `src/settings.ts` · `src/backup.ts` · `src/import-export.ts` |
| 迁移 | `migrations/0001~0003.sql` |

---

## 04 目录结构

```
.
├── src/                     Worker 源码（13 个模块）
├── web/                     前端源码
│   ├── index.html           应用入口
│   ├── share.html           公开分享页入口
│   ├── public/              theme-boot.js（防闪白）、_headers（CSP 等安全头）
│   └── src/                 main / share-page / settings-view / shares-view / richtext / style.css …
├── migrations/              D1 迁移（0001 表结构、0002 版本与分享、0003 自定义标题与背景图）
├── docs/screenshots/        预览截图（本文引用）
├── scripts/inject-d1-id.mjs CI 注入 D1 database_id
├── .github/workflows/       deploy.yml（push main 自动部署）、ci.yml（PR 检查）
├── wrangler.jsonc           Worker 配置（绑定 / 静态资源 / Cron）
└── .dev.vars.example        本地环境变量模板
```

---

## 05 本地开发

```bash
# 依赖
npm ci

# 本地密钥
copy .dev.vars.example .dev.vars        # macOS/Linux: cp
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"   # 填进 SESSION_SECRET

# 初始化本地库 + 起服务
npm run db:local
npm run dev                             # Vite :5173 + wrangler dev :8787（/api 自动代理）
```

访问 <http://127.0.0.1:8787>，首次进入创建账号。只用同源版本：`npm run build && npx wrangler dev`。

| 命令 | 作用 |
|---|---|
| `npm run dev` | 前端 HMR + 本地 Worker |
| `npm run build` | 打包前端到 `dist/` |
| `npm run typecheck` | Worker + 前端类型检查 |
| `npm run db:local` / `db:remote` | 应用 D1 迁移（本地 / 远程） |
| `npm run deploy` | 手动构建并部署 |

---

## 06 部署

> 面向有基础的同学：命令可直接复制。云账号、CI、权限这些默认你熟悉；遇到报错看最后一节「排错」。

### 01 前置条件

| 项 | 要求 |
|---|---|
| Cloudflare 账号 | 免费版即可，需能创建 Workers 与 D1 |
| GitHub 仓库 | 空仓库，用于托管代码与跑 Actions |
| Node.js | ≥ 20（`node -v`） |
| 本地 Wrangler | `npx wrangler -v` 能用即可（随 `npm ci` 安装） |

```bash
git init && git add . && git commit -m "feat: 片刻 pianke"
git remote add origin https://github.com/<user>/pianke.git
git push -u origin main
```

### 02 创建 D1 数据库

```bash
npx wrangler login          # 浏览器授权
npx wrangler d1 create notes-db
```

输出里的 `database_id` 记下来，第 04 步要用：

```
✅ Successfully created DB 'notes-db' in region APAC
database_id = "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
```

> 库名 `notes-db` 是历史命名，与产品名无关，不需要改。它只出现在 `wrangler.jsonc` 与 npm scripts 里。

### 03 创建 API Token

Dashboard → 头像 → **My Profile → API Tokens → Create Custom Token**：

| 权限 | 范围 | 是否必填 |
|---|---|---|
| Account · Workers Scripts · Edit | 你的账号 | 必填 |
| Account · D1 · Edit | 你的账号 | 必填 |
| Account · Workers R2 Storage · Edit | 你的账号 | 绑定 R2 时必填 |
| Zone · Workers Routes · Edit | 你的域名 | 只有用自定义域名时（Workers 自定义域一般不需要） |

> Token 只显示一次，创建后立即复制。权限给到 Account 级即可，不要用 Global API Key。

### 04 配置 GitHub Secrets

仓库 → **Settings → Secrets and variables → Actions → New repository secret**：

| Secret 名称 | 值 | 是否必填 |
|---|---|---|
| `CLOUDFLARE_API_TOKEN` | 第 03 步创建的 Token | 必填 |
| `CLOUDFLARE_ACCOUNT_ID` | 32 位十六进制，不带横线；Dashboard 右侧栏或 `npx wrangler whoami` | 必填 |
| `D1_DATABASE_ID` | 第 02 步输出的 `database_id` | 必填 |
| `SESSION_SECRET` | ≥ 32 位随机串（下方命令生成） | 必填 |

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

> `SESSION_SECRET` 承担三件事：会话签名、密码哈希 pepper、加密 WebDAV 密码。
> **更换它会导致所有设备掉线，且已保存的 WebDAV 密码需要重填。**

### 05 配置绑定与变量

| 配置项 | 位置 | 值 | 是否必填 |
|---|---|---|---|
| Worker 名 | `wrangler.jsonc` → `name` | `pianke`（决定 `*.workers.dev` 子域） | 内置 |
| D1 绑定 | `wrangler.jsonc` → `d1_databases` | `binding: DB` → `notes-db` | 内置 |
| 静态资源 | `wrangler.jsonc` → `assets` | `directory: ./dist`，`run_worker_first: ["/api/*","/s/*"]` | 内置 |
| Cron | `wrangler.jsonc` → `triggers.crons` | `0 * * * *`（每小时 tick，是否备份由设置决定） | 内置 |
| **R2 桶名** | GitHub → Variables | `R2_BUCKET_NAME`，例如 `notes-media` | 可选 |

**启用 R2（推荐）：只配一个仓库变量，绑定与建桶都由 CI 完成**

1. 仓库 → **Settings → Secrets and variables → Actions → Variables → New repository variable**
   - Name：`R2_BUCKET_NAME`
   - Value：`notes-media`（桶名，小写字母/数字/连字符，3–63 位）
2. 给 API Token 补权限：Account · **Workers R2 Storage · Edit**（否则部署报 `Authentication error`）
3. 重跑 workflow（`git push` 或 Actions → Run workflow）
4. 验证：`curl -s https://pianke.<子域>.workers.dev/api/session` 里出现 `"mediaStorage":"r2"`

CI 做的事：

| 步骤 | 动作 |
|---|---|
| `Ensure R2 bucket exists` | `wrangler r2 bucket create $R2_BUCKET_NAME`（已存在则忽略错误） |
| `Inject R2 binding` | `scripts/enable-r2.mjs` 把绑定写进 `wrangler.jsonc` 的**检出副本**，仓库里的配置不用手改 |

> 想关闭 R2：把变量删掉或置空，重跑即可（附件回到 D1，单文件 ≤2MB）。
> 已经上传到 R2 的老附件在关闭绑定后读不到，记录仍在。

**手动绑定（不想用变量时）**：建桶后在 `wrangler.jsonc` 里手工加，注意 `triggers` 后要补逗号：

```bash
npx wrangler r2 bucket create notes-media
```

```jsonc
  "triggers": {
    "crons": ["0 * * * *"]
  },

  "r2_buckets": [
    { "binding": "MEDIA", "bucket_name": "notes-media" }
  ]
}
```

### 06 首次部署

```bash
git push origin main        # 或 Actions 页 Manual run workflow
```

`.github/workflows/deploy.yml` 依次执行：

| # | 步骤 | 作用 |
|---|---|---|
| 1 | `npm ci` | 装依赖（用 `package-lock.json` 锁定版本） |
| 2 | `npm run typecheck` | Worker + 前端类型检查，失败即停 |
| 3 | `npm run build` | 打包前端到 `dist/` |
| 4 | `node scripts/inject-d1-id.mjs` | 把 `D1_DATABASE_ID` 注入 `wrangler.jsonc`（仓库只有占位 UUID） |
| 5 | `wrangler d1 migrations apply notes-db --remote` | 应用迁移 |
| 6 | `wrangler deploy` + `secrets` | 部署 Worker，写入 `SESSION_SECRET` |
| 7 | `curl /api/health` | 健康检查 |

### 07 初始化与域名

| 步骤 | 操作 |
|---|---|
| 1 | 打开 `https://pianke.<你的子域>.workers.dev` |
| 2 | 首次进入创建账号（账号 2–32 位，密码 ≥ 8 位） |
| 3 | 进「设置」按需改：站点名称、字号行距、登录保持天数（默认 7 天）、背景图、WebDAV |
| 4 | 自定义域名：Worker → Settings → Domains & Routes → Add custom domain |

### 08 后续更新

| 场景 | 操作 |
|---|---|
| 改代码 | `git push` → Actions 自动重新构建部署 |
| 加了迁移 | 同一条流水线自动 `migrations apply` |
| 改 Secret | 更新仓库 Secret 后重跑 workflow |
| 忘密码 | 见「排错」表 |
| 手动部署 | `npm run build && npx wrangler deploy` |

---

## 07 设置项

`#settings` 页面里的全部可调项：

| 分组 | 字段 | 默认 | 说明 |
|---|---|---|---|
| 站点 | 系统名称 | 片刻 | 显示在登录页、侧栏、浏览器标题、分享页 |
| 站点 | 站点描述 | 记下此刻，片刻成笺 | 登录页副标题 |
| 编辑器 | 字号 | 16px | 12–48 |
| 编辑器 | 行距 | 1.85 | 1.2–3.6 |
| 编辑器 | 字体 | 系统无衬线 | 可切衬线 |
| 编辑器 | 自动保存延迟 | 700ms | 150–10000 |
| 同步 | 多端刷新间隔 | 30s | 0 关闭 |
| 版本历史 | 自动存档间隔 | 10min | 0 = 每次保存都存档 |
| 版本历史 | 每篇保留版本数 | 50 | 1–500 |
| 分享 | 默认有效期 | 7 天 | 0 = 永久 |
| 账号与安全 | 登录保持天数 | 7 | 1–365，仅影响之后新登录 |
| 背景图 | 登录页 / 笔记页 / 蒙版浓度 | 无 / 无 / 55% | PNG·JPEG·WebP·AVIF ≤ 6MB |
| WebDAV | 地址 / 账号 / 密码 / 子目录 / 频率 / 保留份数 | 空 / 空 / 空 / notes/ / 24h / 14 | 密码 AES-GCM 加密存 D1 |

---

## 08 接口

除 `GET /api/health`、`/api/config`、`/api/session`、`/api/public/*` 外，其余均需登录 Cookie。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 健康检查 |
| GET | `/api/config` | 站点名称 / 描述 / 背景图状态（公开） |
| GET | `/api/session` | 登录态、是否需初始化 |
| POST | `/api/setup` `/api/login` `/api/logout` `/api/password` | 账号 |
| GET·PUT | `/api/settings` | 读取 / 保存设置 |
| POST | `/api/settings/background?target=login\|app` | 上传背景图 |
| DELETE | `/api/settings/background/:target` | 删除背景图 |
| GET | `/api/public/background/:target` | 公开读取背景图 |
| GET·POST | `/api/notes` | 列表（`?q=` 搜索、`?archived=1`）/ 新建 |
| GET·PATCH·DELETE | `/api/notes/:id` | 读写删；PATCH 传 `title` 即重命名，传空恢复自动标题 |
| GET·POST | `/api/notes/:id/versions` | 版本列表 / 手动存档 |
| POST | `/api/notes/:id/versions/:vid/restore` | 回滚 |
| GET·POST | `/api/shares` · POST `/api/shares/:id/revoke` · DELETE `/api/shares/:id` | 分享管理 |
| GET·POST | `/api/public/shares/:token` | 公开访问（POST 口令换取内容） |
| POST | `/api/attachments?noteId=` | 上传（原始二进制 + `X-File-Name`） |
| GET | `/api/attachments/:id` | 下载（支持 Range） |
| POST | `/api/attachments/prune` | 清理未引用附件 |
| GET·POST | `/api/export` · `/api/import?mode=merge\|replace` | 导入导出 |
| POST | `/api/backup/run` | 立即执行 WebDAV 备份 |

---

## 09 安全模型

| 面 | 做法 |
|---|---|
| 密码 | PBKDF2-SHA256（12k 迭代，受免费版 10ms CPU 限制）+ 服务端 pepper 二次 HMAC |
| 会话 | 无状态 HMAC-SHA256 签名 Cookie，HttpOnly / SameSite=Lax / Secure(https)，有效期按设置 |
| 登录限流 | 同 IP 15 分钟内 5 次失败 → 429 |
| 富文本 | 白名单清洗（`script`、`on*`、外链图片一律剥掉），只保留 `text-align` 内联样式 |
| 附件 | MIME 白名单；`svg`/`html`/`js` 拒收；非媒体类型强制 `Content-Disposition: attachment` |
| 媒体读取 | 需登录，`Cache-Control: private`；背景图是唯一公开资源 |
| 响应头 | CSP、`X-Frame-Options: DENY`、`nosniff`、`Referrer-Policy: no-referrer`（`web/public/_headers`） |
| 单用户 | 无注册接口，首个账号由初始化流程创建；不要当多租户服务用 |

---

## 10 免费额度

| 资源 | 免费额度 | 本项目用量 |
|---|---|---|
| Workers 请求 | 100k/天 | 只有 `/api/*`、`/s/*` 计入 |
| Workers CPU | 10ms/次 | 小查询，登录哈希压到 12k 迭代 |
| D1 | 5GB · 500 万行读/天 · 10 万行写/天 | 正文 + ≤2MB 小附件 |
| R2 | 10GB · 100 万 Class A/月 · 1000 万 Class B/月 | 图片 / 视频 / 文件 |
| Cron | 免费版支持 | 每小时 1 次 tick |

---

## 11 排错

| 现象 | 原因 / 处理 |
|---|---|
| `Authentication error` | Token 权限不足：需 Workers Scripts Edit + D1 Edit（+ R2 Edit） |
| `database_id` 相关报错 | 没配 `D1_DATABASE_ID` 或格式不对；`npx wrangler d1 list` 核对 |
| 部署成功但接口 500 | 迁移没跑：本地 `npm run db:remote`，或重跑 workflow |
| 接口 401 且刚登录 | `SESSION_SECRET` 在部署后被改过，重新登录即可 |
| 登录提示「尝试次数过多」 | 同 IP 15 分钟内失败 5 次；等 15 分钟或清 `login_attempts` 表 |
| 上传视频 413 | 未绑 R2（D1 上限 2MB），按第 05 步启用 |
| 图片打不开 / 404 | 附件被删除或便笺被删；附件随便笺级联删除 |
| WebDAV 备份失败 | 设置页「立即备份」看返回；URL 指向目录（末尾带 `/`），账号密码与权限核对 |
| 分享页打不开 | 链接过期 / 已撤销；`/s/*` 必须在 `run_worker_first` 里（已默认包含） |
| 忘密码 | 见下方命令，然后刷新重新初始化 |
| 页面样式是旧的 | HTML 已设 `no-cache`，资源带 hash；强刷 `Ctrl+Shift+R` |

重置密码（便笺数据不受影响）：

```bash
npx wrangler d1 execute notes-db --remote \
  --command "DELETE FROM settings WHERE key IN ('password_hash','password_salt','username')"
```

---

## 12 许可

MIT

