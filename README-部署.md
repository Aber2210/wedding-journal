# 婚礼记 · Cloudflare Pages 版

把婚礼记从「WorkBuddy 资料库 SDK」迁到 **Cloudflare Pages + D1**，
并把电子请柬换成 `refer` 项目（`D:\Agent\.workbuddy\WorkBuddy\refer\invitation`）。

## 目录结构

```
wedding-cf/
├─ wrangler.toml                  Pages 配置（D1 绑定、R2 素材桶、构建输出 public/）
├─ schema.sql                     D1 建表脚本
├─ functions/
│  ├─ api/[[path]].js             全部 /api/* 接口（数据 CRUD + 鉴权 + 请柬 + 素材上传）
│  ├─ _invite.js                  请柬页渲染：注入 D1 中的请柬配置
│  ├─ invite.js                   路由 /invite
│  └─ invite/[[path]].js          路由 /invite/*（assets 透传 + /invite/uploads/* 取 R2）
├─ public/
│  ├─ index.html                  婚礼记主应用（数据层已改为 /api）
│  ├─ _headers                    静态资源安全响应头
│  └─ invite/
│     ├─ index.html               refer 请柬 + 婚礼记定制（参会指南/图集/视频等）
│     ├─ admin.html               refer 后台（原样拷贝）
│     └─ assets/                  请柬素材（vendor/photos/maps/bgm/视频…）
├─ invite-site/                   由 build/build-invite-site.js 生成的独立请柬站点（勿手改）
└─ build/                         本地预览服务器 + 组装脚本 + 测试
```

## 部署步骤

```bash
cd wedding-cf

# 1. 建 D1 数据库，把返回的 database_id 填进 wrangler.toml
npx wrangler d1 create wedding-journal

# 2. 建表
npx wrangler d1 execute wedding-journal --file=./schema.sql

# 3. 设置密钥（两个都必填，缺失时相关接口直接 503，不会回退到默认值）
npx wrangler pages secret put BOOTSTRAP_TOKEN   # 初始化首个管理员用，至少 16 位随机串
npx wrangler pages secret put ADMIN_TOKEN       # 邀请函后台令牌，至少 16 位随机串

# 4. 部署
npx wrangler pages deploy public --project-name wedding-journal
```

### 已有旧库升级（2026-12-16 整治后必做）

`schema.sql` 只在建新库时足够；**已有 D1 库不会因 `CREATE TABLE IF NOT EXISTS` 自动补列**，按序号跑迁移并记版本：

```bash
npx wrangler@4 d1 execute wedding-journal --file=./migrations/0001_media_v2.sql   # 仅 2026-11 前的旧库
npx wrangler@4 d1 execute wedding-journal --file=./migrations/0002_media_source.sql
# 每条成功后写入版本（见 migrations/README.md）：
#   INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES ('0002_media_source', strftime('%s','now'));
```

> SQLite 的 `ADD COLUMN` 不幂等：列已存在时报 `duplicate column name` 可忽略该句，但要把后面的回填 UPDATE 执行完。
> 本地已用 `node:sqlite` 做迁移演练（`npm run lint` 的 `check-consistency.js` 第 5 节：旧库 0001→0002 回填 + 新库 schema.sql 一次建全）。

### 收尾上线检查清单（2026-12-17）

```bash
cd wedding-cf
npm install                 # 含 eslint；CI/Linux 或 npmmirror
npm run lint                # node --check(104 脚本) + 表清单/生成器/迁移一致性 + ESLint + i18n 同步
npm test                    # 24 套件全绿（~100s）
npm run test:cov            # c8 覆盖率门禁：functions/**/*.js 行覆盖 ≥60%（实测 ~88–90%）
node build/build-invite-site.js   # 重建 invite-site/（4 个渲染模块逐字复制主站）
npx wrangler pages deploy public --project-name wedding-journal
cd invite-site && npx wrangler pages deploy public --project-name wedding-invite
```

上线后 1 分钟冒烟（都应 200/成功，无 404/500）：

- `GET /api/health` → `{ ok: true, db: true, r2: true, ts: … }`
- `GET /invite/assets/bgm.mp3`（115KB MP3，旧 `assets/bgm.wav` 已删除且服务端自动归一）
- `GET /invite/assets/fonts/gufeng-seal-min.woff2`（40KB）、`gufeng-zhuan-min.woff2`（609KB）
- 打开 `/invite/` 开启古风题字：Network 字体总下载约 0.65MB（旧版 4.37MB）
- 登录后台 → 保存一次请柬设置（验证 config rev 写入）→ 打开邀请函后台（Bearer 短时票据生效）
- `ADMIN_TOKEN` 曾以 `?token=` 出现在日志/浏览器历史：按安全惯例用 `pages secret put ADMIN_TOKEN` 轮换一次；
  旧门禁静态票据宽限至 2026-12-24 UTC 自动失效（换访问码后旧票据立即失效）。

## 初始化首个管理员

D1 初始为空，需先建管理员（之后就能在「设置 → 管理员」里增删改）：

```bash
curl -X POST https://<你的域名>/api/auth/init \
  -H 'content-type: application/json' \
  -d '{"token":"<BOOTSTRAP_TOKEN>","name":"主人家","pwd":"你的密码"}'
```

之后访问站点 → 输密码登录。密码以 **盐 + PBKDF2(120000) 哈希** 存在 D1，
前端不再保存也不再计算任何密码哈希（校验全在 Workers 服务端完成）。

## 日常使用

| 功能 | 位置 |
|---|---|
| 登录 / 锁定 | 锁屏；会话 2 小时、空闲自动锁定，token 存 sessionStorage |
| 10 张业务表 | 自动读写 D1（`/api/data`），离线时回落 localStorage；新增 `gifts` 人情簿 |
| 主题与深浅色 | 设置 → 外观（存 D1 `settings` 的 `theme` / `accent`） |
| 电子请柬 | `/invite/`（refer 页面，配置从 D1 注入） |
| 请柬设置 | `#/invadmin/setting`（分享、文案、图片、音乐、视频全在这） |
| 人情簿 | `#/prep/gifts`（礼金/礼品、回礼/感谢、金额掩码、CSV 导出、现金/非现金对账、出席宾客补录） |
| 宾客沟通 | 来宾 → 沟通（5 个模板、专属链接、标记已邀请、交通/住宿/忌口） |
| 参会指南 | 请柬设置 → 参会指南（交通/住宿/着装/礼物，中英双语可回退，可配图/短视频/图集轮播与管理，显示在请柬信息区之后） |
| 预算现金流 | 筹备 → 预算（待付/付款日/分期节点/条款识别/逾期筛选/标记已付/合同附件） |
| 弱网暂存 | 写失败自动入队 localStorage；联网/20s/点击徽标重试，4xx 丢弃、401 保留；Web Locks 跨标签互斥（flush + 入队） |
| 婚礼当日 | `#/flow` → 进入当日模式（实时进度、拖延顺延、负责人电话、投屏/打印） |
| 打印中心 | `#/print`（流程单 / 桌卡 / 席位卡 / 礼簿 / 签到表，A4 预览与打印） |
| 请柬数据 | `#/invadmin/data`（回执 + 祝福 + 邀请函后台入口） |
| 邀请函后台 | `/invite/admin.html`（refer 原版后台，token 用 ADMIN_TOKEN） |

## 模式判定：在线 / 离线

页面启动时不只按协议判断，而是**实测一次后端**（GET `/api/auth/admins`，2.5s 超时）：

| 环境 | 判定 | 登录方式 |
|---|---|---|
| `file://` 直接打开 | 离线 | 本地校验，默认密码 **8888** |
| 静态服务器 / 预览面板（`localhost` / `127.0.0.1` / 局域网 IP） | 离线（`/api` 不存在 → 404） | 同上 |
| Cloudflare Pages | 在线 | 服务端校验（D1 里的加盐哈希） |

**为什么要实测**：只看 `location.protocol` 会把静态预览误判成"在线"，
于是登录去打不存在的 `/api`（一直报密码错误）、请柬跳 `/invite/`（404）。
现在这两种情况都会自动回落离线。

锁屏页会明确显示当前是什么模式；离线时直接告诉你默认密码是 8888。

> 公网静态托管（如 GitHub Pages）仍会回落本机模式，但**不再接受内置口令 8888**：
> 内置口令只在本机/局域网预览地址生效，避免部署站点在探测超时时被通用口令打开本机缓存。

## 排查

**「默认密码进不去」**
- 锁屏显示了「离线模式」却仍登不进 → 密码被改过，清掉浏览器该站点的 localStorage 即可回到 8888。
- 锁屏显示「已连接服务端」→ 与 8888 无关，密码由 D1 校验。
  若服务端还没有任何管理员，锁屏会直接给出初始化命令（D1 初始是空的，必须先 init）。

**「请柬页打不开」**
- 离线模式 → 打开的是同目录 `invite/index.html`（refer 真实页面，但用 refer 的**默认配置**；
  后台改的设置要部署到 Cloudflare 后由服务端注入才生效）。
- 在线模式 → `/invite/`，由 `functions/_invite.js` 注入配置。若 404，
  检查 `public/invite/index.html` 是否随 Pages 一起部署上去了。

## 请柬配置怎么生效

`/invite/` 由 `functions/_invite.js` 处理：读取 refer 的 `index.html`，
在 `<head>` 最早处注入 `window.__WEDDING_CONFIG__`。refer 源码里是
`Object.assign(默认值, window.__WEDDING_CONFIG__ || {})`，
所以注入值覆盖默认值 —— **refer 的文件一行都不用改**。

### refer 模板基线与升级检查（A-04）

当前 `public/invite/index.html` 基线（2026-12-17 登记）：

- SHA-256：`18d2f1d0b075796e7140ea56363db1ff77fdf3d10a47fad5f976ba27774b46b8`
- 注入锚点（测试/服务端断言依赖，缺失会报错或在 `test_invite` 中失败）：
  1. `<head>` 锚点（`injectAt` 注入配置/预奏脚本/样式，未命中抛错）；
  2. `Object.assign(…)` 合并默认配置（预奏脚本 hook 依赖它处理 `gallery`）；
  3. `const I18N = (function(b,o)…`（文案覆盖包装）；
  4. 印章 `.slice(0,2)`（古风 4 字印改写为 `.slice(0,4)`，未命中写入 `cfgErr` / 本地预览 `console.warn`）；
  5. 默认 `bgmUrl: "assets/bgm.wav"`（由 `_invite.js` 归一为 `assets/bgm.mp3`）。
- 升级流程：替换 `public/invite/index.html`（与 `admin.html`/`assets`）后先更新本处哈希，再跑
  `npm run lint`、`npm test`（`test_invite` 会核对锚点与「refer 未改动」断言）与 E2E；
  若任一锚点变化，按测试报错位置修正 `functions/_invite.js` / `build/serve.js` 的注入逻辑。

配置项（对应后续「请柬设置」页要暴露的字段）：

`couple{a,b}` · `dateISO` · `venue` · `photo` · `heroBg{url,dim,blur}` ·
`storyVideo{sources[],poster}` · `bgmUrl` · `lang` · `heroShape{type,opacity,scale,y}` ·
`amap{lng,lat,name}` · `gallery[]{src,label,pos,vtext,seal}` · `storyImages[]{src,pos,cap}`

## 请柬后台结构

侧栏「请柬」拆成两个子页，左侧还有二级导航：

```
请柬
├─ 请柬设置   #/invadmin/setting
│   ├─ 分享与访问（默认展开）  链接 / 复制 / 预览 / 生成分享卡片 / 访问码
│   ├─ 基本信息                新人姓名、婚期 ISO、场地、语言、经纬度
│   ├─ 首页主视觉              主图 photo、hero 背景 heroBg{url,dim,blur}、3D 前景 heroShape
│   ├─ 背景音乐与视频          bgmUrl、storyVideo{sources,poster}
│   ├─ 相册与故事配图          gallery[]（src/label/vtext/seal）、storyImages[]、题字遮层开关
│   ├─ 字体与排版              6 种字体预设 / 自定义字体名 / 全局字号 / 主标题字号
│   ├─ 外观配色                6 个 CSS 变量取色（底色·浅粉·玫瑰·深玫瑰·鼠尾草·墨色）
│   └─ 邀请函文案（70 条）     中英双语 + 默认值预览 + 搜索/只看已改/导入导出，9 个分区
└─ 请柬数据   #/invadmin/data
    ├─ 打开 Console（数据看板）  免密跳 /invite/admin.html（已登录则带 token）
    └─ 回执（rsvp）              姓名 / 人数 / 是否出席 / 留言 / 时间 / 删除
```

设置页**不放**后台入口；数据看板入口只保留在「请柬数据」页一处
（`data-invadmin`，点击走 `openInviteAdmin()` → `GET /api/auth/admin-link` 换取带 token 的地址）。

### 字体 / 字号 / 配色怎么生效

`_invite.js` 除了注入 `window.__WEDDING_CONFIG__`，还会按 `cfg.style` 生成一段
`<style id="wb-inv-style">` 插到 `</head>` 前：

| 设置项 | 生成的 CSS |
|---|---|
| 字体 | `:root{--serif:…}`（refer 全站字体走这个变量） |
| 全局字号 | `html{font-size:16px×n}` + `body{font-size:15px×n}`（refer 大量用 rem） |
| 主标题字号 | `.hero-names{font-size:calc(clamp(…) × n)}` |
| 配色 | `:root{--cream/--pink/--rose/--rose-deep/--sage/--ink:…}` |

安全：字体名只保留中英文/数字/引号等合法字符，色值只接受 `#hex`，
否则可能被用来闭合 `</style>` 注入脚本（测试里有对应用例）。

### 文案覆盖的覆盖范围

请柬主页面上**用户可见、值得改的文字**都在 `INV_I18N_GROUPS` 里，共 **70 条 × 中英双语**。
页面 `const I18N` 实际有 73 键/语言，其中 8 条为自动推算或历史死键（`hero.date`、`info.when.month/wk`、`countdown.en`、`rsvp.count1-4`），
刻意不暴露，避免"改了不生效"。分区：首页 Hero / 邀请函正文 / 我们的故事 /
相册与灯箱 / 婚礼信息 / 倒计时 / 回执与祝福 / 页脚与音乐。

默认值由 `build/sync-i18n.js` 从请柬页抽取并写入主应用（`INV_I18N_DEF`）：
改完请柬默认文案后运行 `npm run sync:i18n`；`npm run lint` 会执行 `--check`，不同步即失败。

设计要点：

- **多设置项用可折叠卡片分组**，默认只展开「分享与访问」，避免一屏塞 60 多个输入框；
- 每张卡片的表单控件都带 `data-inv` 或 `t_` 前缀，保存时统一 `invCollect()` 收集，不需要逐项手写；
- 保存走 `PUT /api/invite/config`（离线回落到 localStorage KV `inviteCfg`）；
- 文案区支持**关键词搜索**、中英切换、「只看已修改」与按语言重置；
- 每条文案显示**默认值预览 / 字数 / 恢复默认**，自动识别 `{date}` `{venue}` `{name}` 等变量并可点击插入；
- 支持**导出 / 导入 JSON**（导出当前语言的非空覆盖项，导入后仍需保存）；
- 图片 / 音乐 / 视频字段右侧有**「素材」按钮**，弹出 refer 自带素材库
  （10 张图 / `bgm.mp3` / `story.mp4`）直接点选，也可在面板底部粘贴外链；
  多选的视频字段点一次追加一行，不会覆盖已有源。
- 素材清单硬编码在 `public/index.html` 的 `INV_ASSETS`（离线也能用，不额外发请求）。
  往 `public/invite/assets/` 加了新文件后，往这个数组补一条即可。
- 目前没有 R2 上传，要换自己的照片就先传到 `public/invite/assets/`，重新部署后点选。

## 分享卡片

「请柬设置 → 分享与访问 → 生成分享卡片」：1080×1920 竖版 PNG（主图 + 新人名 +
婚期地点 + 请柬二维码），内容 / 主图 / 二维码开关都可在弹窗里自定义，
「保存卡片内容」存进请柬配置（`S.invCfg.shareCard`），下次打开还记得。
二维码由 `public/index.html` 内置的零依赖 `QRCODE` 生成器现场绘制
（Byte 模式 / 纠错 M / 版本 1~6 / 8 掩码择优，`build/test_qr.js` 用 jsQR 做解码往返验证），
编码的是请柬地址（配置了访问码时自动带 `?code=`）。导出走 `canvas.toBlob` 下载，
主图若用外链且对方不允许跨域，导出会被浏览器拦截 —— 此时改用素材库里的图，或直接截图。

## 改请柬设计要动哪些文件？

基于当前结构（refer 源码不改、靠服务端注入覆盖），改设计分三种情况：

**① 只改内容 / 参数（99% 的场景）—— 只动「请柬设置」，一个文件都不用改。**
文字、照片、音乐、视频、字体、字号、配色、相册题字开关……全部是
`/invite/config` 里的一份 JSON，由 `functions/_invite.js` 在请求时注入。

**② 改"注入层"的表达方式 —— 只动 `functions/_invite.js`。**
比如：想让某个 refer 不支持的 CSS 变量生效、加新的字体预设、给某个文案 key
换成整个 DOM 节点而不是纯文本。这些都集中在 `_invite.js` 的
`styleCSS()` / I18N 合并 / `window.__WEDDING_CONFIG__` 注入三段里。
改完**只需重新部署**，后台与数据零改动。

| 你想做的事 | 改哪个文件 | 其它要动的 |
|---|---|---|
| 改文案 / 图片 / 音乐 / 字体 / 配色 | 不改代码，用「请柬设置」 | 无 |
| 加字体 / 配色预设选项 | `public/index.html`（`INV_FONTS`/`INV_COLORS`）+ `functions/_invite.js`（`FONT_STACKS`/`styleCSS`） | 两处同名表保持一致 |
| 加新配置参数 | `public/index.html`（表单 + `invCollect()`）+ `functions/_invite.js`（注入） | refer 源码要认识这个参数 |
| 改相册题字遮层默认值 | `functions/_invite.js`（`albumText` 那段） | 后台开关已在「相册与故事配图」 |
| 改 refer 交互 / 版式本身 | `public/invite/`（refer 源码） | ①若改了 `I18N` 的 key，同步 `INV_I18N_GROUPS`（test_cf 会比对兜底）；②若改了 `:root` CSS 变量名，同步 `styleCSS()`；③分享卡片如引用版式，可顺手调 `drawShareCard()` |
| 换分享卡片版式 | `public/index.html` 的 `drawShareCard()` | 无 |

原则：**refer 源码能不改就不改**（改了以后 refer 升级就要手工合并）；
凡能注入表达的，进 `_invite.js`；凡只是填参数的，进「请柬设置」。
`build/` 下所有 `test_*.js` 是你的回归保险，改完跑一遍就知道有没有牵连。

## 云端备份（R2）

「设置 → 云端备份（R2）」点「立即备份到 R2」：把 `records` / `invite_config` / `media` /
`media_groups` / `guest_devices` / `admins`（只含姓名等非敏感字段，**不含 salt / hash**）
导成一份 JSON 存到 R2 的 `b/` 前缀下，只保留最近 14 份，旧的自动清理。

> `b/` 前缀不会被公开路由返回（公开路由只放行 `u/`），所以备份文件无法凭 URL 下载。
> 建议婚礼前一周、当天早上各点一次。需要恢复时在「云端备份」列表里点「下载」取回 JSON，
> 再按表回灌；应用内的「导入 JSON」只认本机「导出 JSON」的格式，两者不能互换。

## 健康检查

`GET /api/health` 不需要鉴权，只回 `{ ok, db, r2, ts }`，用于 uptime 监控：

```bash
curl -s https://你的域名/api/health
```

D1 或 R2 不可用时返回 503，便于外部报警。不返回任何业务数据。

## 安全

已内置：

- **密码存储**：PBKDF2-SHA256（12 万次迭代 + 每管理员独立盐）存 D1，库泄露不等于密码泄露；
  新建/修改口令**最少 8 位**（服务端强制），旧账号的短口令仍可登录但改密时会被要求加长；
- **会话**：随机 24 字节 token 存 D1 `sessions`，2 小时滑动续期（仅在剩余不足一半时写库），
  绝对上限 7 天，前端只持 token（sessionStorage）；在线模式 30 分钟无操作自动锁屏；
- **密钥 fail-closed**：`ADMIN_TOKEN` / `BOOTSTRAP_TOKEN` 未配置或短于 16 位时，
  相关接口直接返回 503。**不再有内置默认令牌**，旧文档里的 `krist-wedding-2026` 已失效；
- **初始化**：`/api/auth/init` 必须带 `BOOTSTRAP_TOKEN`，且仅在 `admins` 为空时可用；
  已初始化后再调用返回 409（防止环境里长期留着一个建号后门）；
- **权限**：管理员只能改自己的密码；改密后该账号的其它会话立即失效；不能删除当前登录账号；
- **登录限速**：同 IP 5 分钟内失败 10 次锁 10 分钟（`/api/auth/login`，429）。
  实现统一在 `functions/_edge.js`（登录失败 / 公开写接口 / 请柬门禁共用同一限速器，S-04）；
  内存计数仅单 isolate 生效；要严格限速可在 Cloudflare 控制台加 WAF Rate Limiting 规则；
- **公开写接口限速**：`/api/rsvp` 10 次/分钟/IP、`/api/visit` 60 次/分钟/IP，请求体上限 64KB；
  `GET /api/auth/admins`（锁屏用，仅返回 id/姓名/颜色）60 次/分钟/IP，防批量枚举（S-09）；
- **宾客上传配额**：设备配额与每日全站配额在「入库 INSERT…SELECT…WHERE」中原子校验（C-05），
  并发请求不会超发；预检查仅用于返回更准确的 429 提示；
- **请柬访问码**：在「请柬设置 → 分享与访问」里填写后，由**服务端**校验：
  未通过时 `/invite/` 返回门禁页（401），`?code=` 正确后 302 重定向回无参数地址
  并下发 7 天 `HttpOnly + Secure` cookie；`/api/rsvp`、`/api/visit` 同样校验该 cookie。
  留空 = 公开访问。连续 10 次错误码触发 10 分钟限速（429）。
  匿名读 `/api/invite/config` 不返回 `accessCode`（只回 `hasAccessCode`），
  已通过门禁的页面源码里也不会出现访问码本身。
  注意：`/invite/assets/*` 下的静态图片不做门禁，门禁保护的是请柬内容与回执；
- **注入面**：字体名、字号、颜色、古风题字参数（含 `gufeng.color`）全部走白名单/数值钳制后
  才拼进 CSS；所有 SQL 走参数绑定；
- **注入自检**：模板结构变化导致注入失败时会返回 500 而不是静默失效；命中的锚点清单只在
  `INVITE_DEBUG=1` 时通过 `x-wb-inject` 响应头输出（S-10，生产默认关闭）；
- **CORS**：**默认为同源**（不发送任何 CORS 头）。需要跨域或本地 `file://` 调试时，
  把来源写进 `ALLOWED_ORIGIN`（逗号分隔；`file://` 请显式写 `null`，或用 `*` 全放行）；
- **安全响应头**：静态资源走 `public/_headers`；API、`/invite/*` 与 `/invite/uploads/*`
  在代码里补齐 nosniff / SAMEORIGIN / Referrer-Policy / Permissions-Policy，
  上传素材额外带 `Content-Security-Policy: default-src 'none'; sandbox`；
- **上传限制**：图片 ≤15MB、音频/视频 ≤25MB；解析 multipart **之前**先看 `Content-Length`，
  避免 80MB 视频把 Workers 内存打爆（更大的视频请用外链）；
- **导出安全**：CSV 单元格转义 Excel/WPS 公式前缀（`= + - @`），并带 `Content-Disposition: attachment`；
- **个人信息最小化**：访问日志的 IP 只存去标识化值（IPv4 抹掉最后一段、IPv6 只留前 4 组），
  记录保留 90 天后由写入路径顺带清理；请柬页底部有收集告知。

已知取舍（个人婚礼站点可接受，供知悉）：

- 没上严格 CSP：主应用是单文件内联脚本，`unsafe-inline` 意义不大；
  若要上，需把内联脚本抽成文件 + nonce，工程量不小、收益有限；
- 会话 token 在 sessionStorage，关浏览器即失效（这是设计而非漏洞）；
- `ADMIN_TOKEN` 是长期共享密钥，只保存在服务端与打开后台时的短时票据（1 小时）里；
  后台接口已改 `Authorization: Bearer`（兼容旧 `?token=`），仍建议定期轮换 secret；
- 限速器为单 isolate 内存计数（S-04）：登录失败锁定 / 公开写接口 / 门禁尝试 / 管理员名单共用
  `_edge.js` 的实现；多实例下阈值会放宽，严格限速请在 Cloudflare 控制台配 WAF Rate Limiting；
- 过期会话与超期回收站清理（C-07）：Pages 无 Cron Trigger，改为「登录成功时清过期会话 +
  媒体列表请求 5% 概率触发 `purgeExpiredMedia`」；量级为婚礼规模，够用；
- 宾客上传配额（设备/每日）已用 `INSERT…SELECT…WHERE` 原子校验（C-05），但仍属 best-effort 防滥用；
- 请柬静态图片不做访问码门禁（见上）；
- D1 / Pages 的数据面在境外，向境内宾客收集姓名与留言存在跨境传输问题。
  若严格合规，应迁到境内（EdgeOne Pages + CloudBase）并完成 ICP 备案。

## 多主题

设置 → **外观** 里是「深浅模式 × 主题配色」两层：

| 层 | 取值 | 落点 |
|---|---|---|
| 深浅模式 | 浅色 / 深色 / 跟随系统 | `data-theme`，D1 `settings.theme` |
| 主题配色 | classic / rose / morandi / festive / ink | `data-accent`，D1 `settings.accent` |

五套配色只覆盖品牌色变量（`--red` / `--gold` / `--pink`），
通过 `html[data-accent="rose"]` 这类属性选择器叠加在深浅色之上，
所以**任意主题 × 任意深浅都能组合**，不需要写 10 套完整皮肤。

新增一套主题只需两步：在 `ACCENTS` 数组加一项，再补一段
`[data-accent="xxx"]{--red:…;--gold:…;--pink:…}` 即可。

## 从旧版（WorkBuddy 资料库）迁移数据

1. 旧版打开 → 设置 → **导出 JSON（未加密）**，得到快照；
2. 新版部署并登录后，设置 → **导入 JSON**，数据会经 `/api/data` 写进 D1。

（`exportJSON/importJSON` 走的是 `addRow`，已自动落到新后端。）

## 本地预览（推荐用这个，不要直接双击 html）

> 「美好时光」在本地预览里**可以直接用**：`/api/media` 走 `build/mock-media.js` 的内存实现，
> 上传、分组、拖动、回收站、投屏都能试，数据只存在内存里，重启即清空。
> 其余业务数据仍是离线本机模式，不受影响。

**请柬页不能用 `file://` 打开。** refer 用了 `<script type="module">` + importmap
加载 `three.mjs` / `htm.mjs`，ES module 在 `file://` 下会被浏览器 CORS 策略直接拦截，
表现就是**一直停在 loading**。必须走 http：

```bash
# 方式一：双击项目根目录的「启动本地预览.bat」（会自动找 node 并开浏览器）
# 方式二：命令行
node build/serve.js
```

然后访问：

| 地址 | 说明 |
|---|---|
| http://localhost:8080/ | 婚礼记主应用（离线模式，默认密码 8888） |
| http://localhost:8080/invite/ | 电子请柬（refer，默认配置） |
| http://localhost:8080/invite/admin.html | 邀请函后台（token 同上，数据为空） |

`build/serve.js` 是零依赖的静态服务器，关键点是把 `.mjs` 发成 `text/javascript`
（发成别的类型浏览器会拒绝执行 module）。

它还内置了一份 **`/api` mock**，所以本地也能打开邀请函后台（输入启动时控制台打印的「邀请函后台 token」即可进（也可用 `ADMIN_TOKEN=你自己的串 node build/serve.js` 固定），
数据为空 —— 故意不塞假数据，免得和真实回执混在一起）。
`/api/auth/*` 一律返回 404，这样主应用会正确判定为离线、用默认密码 8888 登录，
而不是误以为"在线但没有管理员"。

- 只改后台界面、不想看请柬效果时，`file://` 直接打开也行（会自动进离线模式）；
- 要连真实 D1 后端：`npx wrangler pages dev public`。

## 邀请函后台（refer admin）

- **令牌**：必须通过 `npx wrangler pages secret put ADMIN_TOKEN` 设置（至少 16 位）。
  未配置时后台接口返回 503，不再有内置默认值。
- **免密进入**：在婚礼记后台已登录的情况下，点任一「打开邀请函后台」入口，
  前端会先用当前会话调 `/api/auth/admin-link` 换 admin 凭证，拼成
  `/invite/admin.html?token=…`，服务端注入到 localStorage，refer 的 `boot()`
  直接读到就跳过输入。token 随后会被 `history.replaceState` 从地址栏抹掉。
  未登录时换不到凭证，仍会要求输入。
- **CORS**：`/api` 出口统一补 CORS 头，**默认同源、不发送任何 CORS 头**（`ALLOWED_ORIGIN` 为空时）。
  需要跨域或本地 `file://` 调试时，把来源显式写进 `ALLOWED_ORIGIN`（逗号分隔；
  `file://` 请写 `null`，或用 `*` 全放行）。注意：写操作仍需 `?token=` 或 Bearer 会话，
  放开 CORS 不等于放开权限。
- **访问记录删除**：refer 原版「访问明细」只有时间/IP/设备三列，没有删除入口。
  服务端注入脚本给它补了：每行一个「删除」按钮，外加
  「清掉本机测试」（删 127.0.0.1 / ::1）和「清空全部记录」。
  接口是 `/api/visit-del?token=…&id=… | &ip=… | &all=1`。
- **Console 观感调整**（`functions/_admin.js` 注入，refer 源码不改）：
  去掉「访客来源」竖向条形图（`.geo-bar-wrap`）、标题「访客地理分布 · 3D 地图」改为
  「访客地理分布」、「出席意向 · 按日统计」整卡移除（「出席比率」饼图占满整行）。

## 请柬素材（照片 / 音乐 / 视频）怎么换？

三种方式，**都不用改代码、不用改 refer 源码**：

| 方式 | 怎么做 | 适用场景 |
|---|---|---|
| **① 后台上传（最方便，已可用）** | 请柬设置里任意图片/音乐/视频字段点「素材」→ 面板里「上传」，选本机文件即传 | 日常换照片、换 BGM |
| **② 外链** | 同一面板底部粘贴 `https://...` 地址 → 使用 | 已有图床/CDN/网盘直链 |
| **③ 预置 + 重新部署** | 文件放进 `public/invite/assets/`，再把文件名补进 `public/index.html` 的 `INV_ASSETS` 数组，重新部署 | 大批量素材、随版本一起管理 |

### 上传是怎么落地的

- 后台（主站）上传走 `POST /api/media/upload`，**必须已登录**（Bearer 会话）；
  上传成功后同时写 R2（文件本体）与 D1（`media` 表的元数据），所以能改名、分组、排序；
- 文件存 **Cloudflare R2**，绑定名 `INV_ASSETS`，key 形如 `u/2609/<随机20位>.jpg`；
  随机名 + 一年强缓存，改名/换图不会出现旧缓存；
- 公开素材的对外地址是 `/invite/uploads/<key>`，由 `functions/invite/[[path]].js` 从 R2 取；
  私密素材走 `/api/media/file/<id>?e=&s=`（HMAC 签名，2 小时有效，`<img>` 也能用）；
- 类型白名单：图片 jpg/png/webp/gif/avif（≤15MB，**不收 HEIC**，见下）、
  音频 mp3/wav/m4a/ogg/aac（≤25MB）、视频 mp4/webm/mov/m4v（≤25MB）；
  可执行文件等非白名单类型直接拒（不写 R2）；
- 面板里会列出**「美好时光」里已公开的素材**，可直接点选复用，也能删除（会提示引用失效）；
- **独立请柬站点共享同一个 R2 桶**（绑同一个 `INV_ASSETS` 即可），主站传完独立站直接可用。

## 美好时光（照片 / 音乐 / 视频的总仓库）

导航「美好时光」就是媒体中心：相册的浏览、收藏、点赞与素材的分组、排序、改名、删除是同一套数据，
不再有第二个入口（旧的 `#/media` 链接会自动跳到 `#/moments`）。
交互参考 Immich 的相册+网格与 Lychee 的拖拽排序：

| 能力 | 怎么用 |
|---|---|
| 上传 | 左上「上传素材」可多选；也可以把文件直接拖进页面；上传中显示单文件进度 |
| 分组（相册） | 左侧「＋」新建分组；把卡片拖到分组上即可移入；删除分组只解绑，不删文件 |
| 拖动排序 | 卡片之间拖动，出现红线的位置就是落点；排序写回 `media.sort` |
| 重命名 | 双击卡片名称（或卡片右上铅笔、查看器里的「重命名」） |
| 删除 | 卡片右上垃圾桶，或选中多项后「删除」；会同时删 R2 对象，不可恢复 |
| 多选批量 | 点卡片左上圆圈选中，Shift 点可连选；批量条支持移动分组 / 设为公开 / 私密 / 删除 |
| 搜索与筛选 | 顶部按名称/备注搜索，按类型（图片/音频/视频）筛选，按手动/最新/名称/大小排序 |
| 预览 | 点卡片打开查看器，`←` `→` 翻页、`Esc` 关闭；可复制链接直接粘进请柬自定义媒体 |
| 公开 / 私密 | 公开 = 存 `u/` 前缀，走 `/invite/uploads/<key>`，可被请柬直接引用；私密 = 存 `p/` 前缀，公开路由对 `p/` 直接 404，只能走签名地址 |
| 导入旧素材 | 左栏底部「导入已有的 R2 素材」，把历史上没有元数据的对象补进媒体库 |
| 收藏 / 点赞 | 卡片右下角 ★ 与 ♥；顶部 KPI 汇总收藏数与点赞数，工具栏可「只看收藏」 |
| 旧相册迁移 | 早期「美好时光」把照片以 base64 存在 D1 里，页面顶部会列出这些旧照片，点「迁移到 R2」批量转存，成功后删除旧记录 |
| 回收站 | 删除默认进回收站（30 天）：对象会搬到 `x/` 前缀，公开地址立即 404，只能凭签名地址预览；「最近删除」可恢复（搬回 `u/` 或 `p/`）或永久删除 |
| 待审核 | 宾客上传的照片先挂起，左栏「待审核」逐张或批量通过后才出现在请柬里 |
| 拍摄时间 | 读取 JPEG 的 EXIF DateTimeOriginal，排序支持「按拍摄时间」；没有 EXIF 的照片回落上传时间 |
| 重复检测 | 上传前算 SHA-256，同一张图重复上传直接返回已有记录，不写第二份文件 |
| 投屏轮播 | 工具栏「投屏」进入全屏轮播（只播当前筛选下的图片），→ 翻页、Esc 退出、鼠标静止后隐藏控件，适合婚礼现场大屏 |
| 时间轴视图 | 工具栏右侧切换 网格 / 时间轴；时间轴按拍摄日（无 EXIF 则按上传日）分组，标「今天 / 昨天 / 年月日 · 周几」 |
| 孤儿清理 | 左栏「清理孤儿文件」：扫出 R2 里没有被任何记录引用的对象（上传中断留下的），先 dry-run 报告再删除，24 小时内的新对象不动 |

### 宾客上传（婚礼当天）

在「请柬后台 → 请柬设置 → 分享与访问」里：

| 开关 | 说明 |
|---|---|
| 宾客上传照片 | 开启后请柬左下角出现「📷 上传照片」入口，指向 `/invite/upload.html` |
| 上传后需要审核 | 推荐开启。未审核的照片只出现在「待审核」，请柬里看不到 |
| 上传到哪个分组 | 建议建一个「宾客上传」分组；把请柬相册也指向它，通过审核就会即时出现在请柬里 |

实现要点：
- 上传接口是 `POST /api/media/guest`，**不需要登录**，但必须已通过请柬访问码（`inviteCodeOk`），
  并有限速（10 次/分钟/IP）；**只收图片**（jpg / png / webp / gif / avif），单张 ≤15MB；视频请直接发给新人。
- 上传页是独立静态页（`public/invite/upload.html`），不加载 refer 模板，老手机也能秒开。
- 宾客姓名可选，会记在 `media.uploader`，便于事后道谢或追责。
- **防滥用**：客户端生成一个设备 ID（存 localStorage），服务端存其 HMAC。
  两道配额：每台设备每天 30 张、全部宾客每天 200 张（都可配置），超了返回 429；
  待审核列表选中后可「拒绝并拉黑」，被拉黑的设备再传直接 403，左栏「拉黑名单」可解除。

### 请柬相册直接引用媒体分组

「请柬设置 → 相册与故事配图 → 相册来源」选一个分组后，服务端在渲染请柬时按
`group_id + 已公开 + 已审核 + 未删除` 查出图片，覆盖 `cfg.gallery`。
所以分组里增删照片不需要再回来改请柬设置；相册的顺序就是分组里的拖拽顺序。

> 只在「公开」的素材才会出现在请柬里。私密素材即便在分组中也会被过滤掉。

### 缩略图与格式限制

- 上传时浏览器会就地生成一张 **320px JPEG** 一起提交，网格只加载它，查看器才加载原图。
  一页 200 张的首屏流量从「几百 MB」降到「几 MB」。历史素材没有缩略图，自动回落原图。
- **不收 HEIC / HEIF**：浏览器无法通用显示（iPhone 默认就是这个格式），存下来在宾客的
  Chrome / 安卓上就是破图。前端会直接跳过并提示，服务端也返回明确的中文说明。
- 私有素材与它的缩略图都跟随可见性放在 `p/` 或 `u/` 前缀下；切换公开 / 私密时服务端会把
  R2 对象真的搬过去（不是只改数据库标记），所以原公开地址会立即失效。

> 文件名、分组、收藏、点赞都只存在 D1 的 `media` 表，改这些**不会重传文件**，也不会让请柬里的旧地址失效
> （R2 key 不变）。改「公开/私密」会改变访问方式，私密素材不能直接写进请柬。
>
> 如果之前已经建过 `media` 表（本功能的早期版本），补两列即可：
> `ALTER TABLE media ADD COLUMN fav INTEGER NOT NULL DEFAULT 0;`
> `ALTER TABLE media ADD COLUMN likes TEXT;`
> `ALTER TABLE media ADD COLUMN thumb_key TEXT;`
>
> 完整升级脚本见 `migrations/0001_media_v2.sql`（含回收站 / 审核 / 拍摄时间 / 指纹等列），
> 老库执行一次即可；新建库直接跑 `schema.sql`。

### 首次启用（一次性）

```bash
# 1. 建桶（已建过可跳过）
npx wrangler r2 bucket create wedding-invite-assets
# 2. 补媒体表（CREATE TABLE IF NOT EXISTS，可重复执行）
npx wrangler d1 execute wedding-journal --file=./schema.sql
```

然后 Cloudflare 控制台 → Pages → 项目 → **设置 → 函数 → R2 绑定**：
变量/绑定名填 `INV_ASSETS`，桶选 `wedding-invite-assets`（`wrangler.toml` 里已声明）。
**没绑也能正常看请柬**，只是「美好时光」会提示「未配置 R2」。

> 离线模式（`file://` 或本地预览未连后端）不能上传，面板会给出提示 —— 上传需要服务端与 R2。
> 注意：本地预览服务器是 mock，`/api` 不是真的，上传请用已部署的站点。

## 古风竖排题字（篆体 · 乌丝栏 · 落款章）

在 refer 原版「信札式题字」结构上做的增强版，后台 **请柬设置 → 相册与故事配图 → 古风竖排题字** 开启：

- 竖排、从右往左读：右列主句（高）+ 左列次句（低），列间乌丝栏界格线；
- 右列下方朱红篆刻落款章，**2×2 印面**（4 字按传统「右上→右下→左上→左下」排布），
  支持阳文（朱底白字）/ 阴文（白底朱字）；
- 默认文案「梦里挑灯看剑 / 梦回吹角连营」、印章「龙凤双印」，全部可在后台改；
- 开启后覆盖每张相册图片的单独题字（全部显示同一句），3D 大图查看器同样生效；
- 点击「CLICK · 3D VIEW」进 3D 弹层不影响题字，Esc / 点击遮罩关闭后一切照旧。

### 篆体字形（重要）

访客设备上没有篆体，所以字形文件必须随请柬一起部署（`public/invite/assets/fonts/`）：

| 文件 | 来源字体（本机 `%LOCALAPPDATA%\Microsoft\Windows\Fonts`） | 字表 | 体积 |
|---|---|---|---|
| `gufeng-seal-min.woff2` | `chongxi_seal.otf`（崇羲小篆，印章专用） | `build/font-charset-seal.txt`（常用印文/吉语，含简→繁码位映射） | 40 KB（<50KB 预算） |
| `gufeng-zhuan-min.woff2` | `JFZSKSealScript_V3.5.ttf`（京奉篆书） | `build/font-charset-poem.txt`（词频前 2000 汉字 + 婚礼/示例诗句常用字 + 标点） | 609 KB |
| `gufeng-moqu-min.woff2` | `墨趣古风体.ttf` | 同上 | 974 KB |
| `gufeng-xingkai-min.woff2` / `gufeng-shaohua-min.woff2` | 汉仪行楷繁 / 平方韶华体 | 固定小字表 | 26 KB / 10 KB |

- **体积验收（W3-3）**：开启古风默认只下 `seal + zhuan`（约 0.65MB，较旧版 4.37MB 下降约 85%）；
  选墨趣时约 1.01MB（较旧版 5.19MB 下降约 80%）。`test_invite.js` 有体积预算断言。
- **字表外的字**：按字体栈回落到 `STKaiti/KaiTi` 等系统楷体（仍可读，只是不是篆形）。
  印文若用了字表外生僻字，优先从 `build/font-charset-seal.txt` 补字重切（体积预算 50KB 内）。
- **重新切字**（需要 Python 3 + `fonttools` + `brotli`）：

  ```bash
  pip install fonttools brotli
  python build/subset-fonts.py
  # 可用 --fonts-dir 指定源字体目录；字表改 build/font-charset-*.txt
  ```

- 旧版单字临时切法（`lab/tmp/subset.py`）已由 `build/subset-fonts.py` 取代；
  切字仍保留 `vmtx/vhea` 等竖排度量表，竖排布局不受影响。

### 实验页（lab/，不参与部署）

`lab/gufeng-vtext/index.html` 是独立调参页（不混入正式文件、不会部署）：
轮播 + 3D 大图 + 全部样式可编辑 + 一键生成注入代码。
本地看它需要 http 服务（file:// 下浏览器拦字体）：

```bash
cd wedding-cf && python -m http.server 8099   # 打开 http://localhost:8099/lab/gufeng-vtext/
```

### 生效范围

- **线上**：保存请柬设置后由 `functions/_invite.js` 注入（主站与独立请柬站共用一套配置与字体，独立站字体路径自动去 `/invite` 前缀）；
- **本地离线预览**（`build/serve.js`）：读本机缓存的请柬配置，行为与线上一致；
- **印章 4 字**：refer 原码把印章截断为 2 字，注入时改为 4 字（全文唯一一处，测试有覆盖）。

## 时光相册图片上的文字遮层是什么？

refer 的复古信札风格给相册每张图叠了四层装饰文字：

| 层 | 内容 | 来源 |
|---|---|---|
| 竖排题字 | 「霜天印证同心结 / 壬寅冬」双列参差 | `gallery[].vtext` |
| 朱红印章 | 「囍」 | `gallery[].seal` |
| 英文角标 | 「Winter, 2022」 | `gallery[].label`（图片上直接渲染） |
| 3D 提示 | 「CLICK · 3D VIEW」（提示点击打开 3D 查看器） | refer 硬编码 |

**当前默认全部隐藏**：`albumText` 开关（请柬设置 → 相册与故事配图 → 图片上的题字遮层）
关闭时，`functions/_invite.js` 清空 `vtext/seal` 数据（VText 组件自动不渲染），
并注入一段 CSS 隐藏角标与 3D 提示（`.gallery3d .ph>span`）。
`label` 数据保留 —— 查看器里图片下方的图注（"Winter, 2022 · 1/6"）还在用。
想恢复信札风，把开关切到「显示」即可。
本地预览由 `build/serve.js` 注入同样的隐藏规则，所见与线上一致。

## 给请柬一个单独网址（不同于主入口）

请柬目前挂在主站路径 `/invite/` 下。想要独立网址（如 `wedding-invite.pages.dev`
或 `invite.你的域名.com`），**不用动现有结构**：跑一个组装脚本，把请柬部分
原样发布成第二个 Pages 项目，两站共读同一个 D1：

```bash
node build/build-invite-site.js          # 生成 invite-site/（勿手改，可重复生成）
cd invite-site
npx wrangler pages deploy public --project-name=wedding-invite
```

然后在 Cloudflare 控制台（Pages → wedding-invite → 设置）：

1. **函数 → D1 绑定**：绑定名 `DB`，数据库选【同一个】婚礼记库 ——
   请柬配置、回执、访问记录与主站完全同源，主站「请柬设置」改完两边同时生效；
2. **环境变量（可选）**：`MAIN_SITE = https://你的主站域名` ——
   独立站没有 `/api`，请柬页的上报（`/api/visit`、`/api/rsvp`）会被
   `functions/api/[[path]].js` 原样转发回主站处理；
3. **自定义域（可选）**：自定义域 → 绑 `invite.你的域名.com`。

工作原理：`build/build-invite-site.js` 把 `public/invite/*` 复制为站点根资源，
生成根路由 `functions/[[path]].js`（复用 `_invite.js`/`_admin.js` 的渲染与注入逻辑，
请柬在 `/`、Console 在 `/admin.html`）。主站一切照旧，互不影响。

日常重新部署独立站 = 改完请柬资源后重跑上面两行命令。

## 来宾名单与座位表（婚礼筹备 · 宾客）

**来宾名单**

- 按分组（亲戚 / 朋友 / 父母朋友 / 同学同事）分节，每组标题显示
  「几户 · 几人」（如 `亲戚 2 户 · 4 人`），一眼看出该组来了多少家庭、多少人；
- 右上角「列式 / 卡片式」下拉可切换视图，选择记在 `S.ui.guestListStyle`（刷新后保留）：
  - **列式**：姓名 / 人数 两列 + 出席标签 + 行内 席位/编辑/删除 图标，适合快速过名单；
  - **卡片式**：姓氏头像 + 姓名 + 人数·出席 + 排座状态，适合投屏或打印前浏览。

**座位表**

- 每张桌渲染成**圆形桌卡**：中心「囍」+ 桌名，桌沿一圈座位小圆点，
  **安排了人的座位圆点变红**，下方有「已坐 x / y」进度条；
- **添加桌子**：席位卡片底部「添加桌子」按钮，新桌自动编号、默认 10 座；
  **删除桌子**：进桌详情 → 编辑 → 删除（主桌不可删，按钮禁用）；
- **桌位详情**（点任一桌卡进入）：
  - 浏览态：大圆桌俯视图，已坐座位显示宾客姓名名牌，空位显示「+」；
    点空位 → 搜索宾客入座；点姓名 → 宾客详情；
  - 编辑态（右上角「编辑」）：改桌名（留空显示 桌N）、改座位数（6-16）、删除此桌；
    座位数不能小于当前已占用的最大座位号；
- 数据落 `tableDefs` KV（数组 `[{id, name, seats}]`），`id "1"` 固定为主桌；
  宾客排座仍在宾客行上的 `桌号` + `座位号` 两列。

## 测试

```bash
# 项目已带 .npmrc，默认走 npmmirror 国内镜像；如仍慢可再执行：
# npm config set registry https://registry.npmmirror.com
npm install                # 首次：安装 jsdom / jsqr
npm test                   # 一键跑全部 22 个套件（当前 100% 通过）
node build/test_cf.js      # 16 项 · file:// 离线态：锁屏/登录/请柬两子页/字体配色/文案全量/打开请柬入口/古风题字配置
node build/test_http.js    # 5 项 · 静态服务器（/api 404）必须回落离线，8888 能登录
node build/test_online.js  # 9 项 · /api 可用时走服务端鉴权，无管理员时给出 init 引导
node build/test_invite.js  # 24 项 · 服务端：配置注入/文案合并/样式注入/相册遮层开关/古风题字/XSS 防护
node build/test_admin.js   # 23 项 · 后台免密注入/访问记录删除/Console 观感调整/登录限速/CORS/admin-link
node build/test_qr.js      # 6 项 · 零依赖二维码 jsQR 解码往返
node build/test_share.js   # 9 项 · 分享卡片弹窗/自定义内容/二维码开关/配置持久化/素材面板
node build/test_upload.js  # 12 项 · 素材上传：鉴权/R2 未绑定/类型与体积校验/列表/删除/对外访问
node build/test_security.js # 51 项 · 真实 SQLite：字段级合并(P0)/鉴权 fail-closed/CORS/CSV 注入/访问码门禁
node build/test_guest.js   # 14 项 · 来宾名单（几户几人/卡片列式切换）+ 座位表（桌卡红点/桌详情/加删桌）
```

- `test_cf.js` / `test_http.js` / `test_online.js` 用 jsdom，分别覆盖三种运行环境；
`test_admin.js` 直接用 `new Function` 加载 Functions 源码并 mock `env.DB` / `env.ASSETS`；
- `test_invite.js` 直接 mock `env.DB` 与 `env.ASSETS` 调 `onRequest`，不需要真连 Cloudflare；
- **坑**：jsdom 里没有 `Response`，mock `fetch` 时要用 duck-typed 对象
  （`{ok, status, text(), json()}`），用 `new win.Response()` 会抛错，
  而且抛错会被 `catch` 吞掉 → 测试"通过"但原因错了。

## 与原版的关键差异

| 项 | 原版（资料库） | CF 版 |
|---|---|---|
| 数据后端 | `__SMART_PAGE__.database` | D1（经 `/api/data`） |
| 鉴权 | 前端 PBKDF2 比对云端哈希 | **服务端**校验，前端只存会话 token |
| 密码明文 | 设置表曾残留明文 | 全程无明文，前端不接触密码哈希 |
| 请柬 | 内置 `#/invite` | refer 项目 `/invite/` |
| 未登录加载数据 | 仅拉 settings | **任何业务数据都不拉**（settings 也受保护） |

## P1 验收

- 自动化：`npm test` **22 个套件 / 359 项断言全部通过**；`npm run lint` 92 个脚本 0 失败；`sync-i18n --check` 通过；
- 完整验收、部署清单与残余风险见 [`../docs/P1-验收报告.md`](../docs/P1-验收报告.md)。

## 给 AI 助手（或 CI）用的最小权限 API Token

让 WorkBuddy 能自动部署/验证，需在 Cloudflare 建一个**最小权限** API Token
（ dash.cloudflare.com → My Profile → API Tokens → Create Token → Custom token ）：

| 权限 | 级别 | 用途 |
|---|---|---|
| Account → Cloudflare Pages → Edit | 必需 | `wrangler pages deploy public --project-name wedding-journal` |
| Account → D1 → Edit | 必需 | 临时测试库（`deploy --temporary` 自动建库、执行 schema） |
| Account → Workers Scripts → Edit | 可选 | 仅临时 Worker（`wrangler deploy --temporary`）需要 |
| Account → Workers R2 Storage → Edit | 可选 | 仅当要让 AI 测试后台上传素材时需要 |

- Account Resources：Include → 你的账号；Zone Resources：不用配（无自定义域时）。
- Token 建好后**只发给助手一次**（环境变量方式使用，不落盘）；用完可随时在 dashboard **Revoke**，泄漏风险可控。
- 有了 Token 后，部署 + 线上验证可全自动化（助手部署后直接跑线上断言）；
  没有 Token 时手动部署也完全可以：`npx wrangler pages deploy public --project-name wedding-journal`
