# 资费观察 · isp-cn-view

聚合 **中国移动、中国电信、中国联通、中国广电** 公开资费公示数据的静态网站：

- 全国 + 31 个省、自治区、直辖市的资费查询（在售 / 历史归档）
- 每日自动采集，**历史数据不删除**：运营商下架的资费自动归档，变更留档
- 资费变动时间轴：新上架、已下架、信息修改，支持**变更前后版本对比**
- 基于 **WxPusher** 的多用户订阅提醒：运营商 → 地区 → 变动类型，三步勾选，扫码绑定，按 uid 推送
- **GitHub Actions** 自动采集 + **Cloudflare Pages** 静态托管 + **Cloudflare CDN** 加速（GitHub Pages 保留为备用）
- **Cloudflare Workers + KV** 提供订阅、扫码回调与推送 API

## 目录结构

```
public/                      静态站点（Cloudflare Pages 发布目录，GitHub Pages 备用）
  index.html                 资费查询
  timeline.html              变动时间轴
  subscribe.html             订阅提醒向导
  config.js                  前端运行配置（Worker API 地址）
  css/style.css
  js/common.js               公共工具 / 按需加载
  js/app.js                  查询页
  js/timeline.js             时间轴
  js/subscribe.js            订阅向导
  data/                      采集产物（由 Actions 自动提交）
    manifest.json            总览：各运营商、地区数量、最近更新（明文，方便直接查看）
    <carrier>/<region>/index.json.gz       轻量索引（卡片列表只读它）
    <carrier>/<region>/detail/<0-f>.json.gz 详情分片（点开某条才加载）
    history/index.json                     历史月份索引（明文，很小）
    history/YYYY-MM.json.gz                当月的变更事件（含前后快照）
    changes/latest.json.gz                 最近一次采集的变动（用于推送）
    _state/<carrier>.json.gz               采集状态（用于 diff / 归档）
scripts/
  collect.mjs                采集入口（--carriers / --provinces / --baseline）
  build.mjs                  构建索引、历史、manifest
  build-from-files.mjs       合并 CI 各矩阵任务的结果并构建
  notify-worker.mjs          把当日变动推送给 Worker
  collectors/                cmcc / telecom / unicom / broadnet 四个采集器
  lib/                       常量、工具、数据模型
worker/                      Cloudflare Worker（订阅 + 扫码回调 + 推送）
.github/workflows/collect.yml  每日采集 → 构建 → 推送 → 提交 → 部署 Cloudflare Pages + GitHub Pages
```

## 数据与“不丢历史”的设计

每个资费归一化为统一结构（`scripts/lib/item.mjs`）：

| 字段 | 说明 |
| --- | --- |
| `id` | 运营商前缀 + 原始 ID，稳定主键 |
| `name` / `category` / `subcategory` | 名称、类型（套餐、加装包…）、用户类型（个人 / 政企） |
| `price` / `priceText` | 数值价格（排序筛选用）与原始价格文本 |
| `status` | `active` 在售 / `archived` 已下架（归档） |
| `onlineDate` / `offlineDate` | 上线、下线日期 |
| `scope` / `region` / `regions` | 全国 / 省级，归属地区 |
| `fields` | `[字段名, 值]` 列表，保留详情页全部字段 |
| `hash` | 内容哈希，用于判断是否修改 |

采集构建时与上一次的 `_state` 对比：

- 新出现的资费 → `add` 事件
- 内容变化的资费 → `edit` 事件，附带 `changes`、`before`、`after`
- 从公示中消失的资费 → 标记 `archived`，保留索引与详情，产生 `del` 事件，**不删除文件**
- 采集结果为空时跳过写数据，避免异常导致整库被清空
- 每次事件按 `eid` 去重追加到 `history/YYYY-MM.json.gz`，永久保留

**按需加载**：列表页只加载 `manifest.json`（KB 级）和所选地区的 `index.json.gz`（KB~百 KB 级），点击卡片时才请求对应详情分片（16 分片之一）。时间轴只加载所选月份的 JSON。

**存储压缩**：除 `manifest.json` 和 `history/index.json` 外，所有静态数据都以 `.json.gz` 形式保存。浏览器端通过 `DecompressionStream` 解压，站点发布体积从约 **181 MB 降到约 38 MB**；历史事件按月份 gzip，长期增长时也不会迅速逼近静态托管上限。`npm run compress` 可随时手工执行迁移，`npm run size` 检查发布体积（默认 600 MB 警告、800 MB 阻止发布）。

## 本地开发

要求 Node.js 20+（建议 22）。

```bash
npm install
npm run dev        # 用 serve 启动 public/，默认 http://localhost:4173
```

也可以直接 `python -m http.server 4173 -d public`。

手动采集示例：

```bash
# 全部运营商、全部省份（耗时较长，见下文）
node scripts/collect.mjs

# 只采某一家 / 某几个省（省名或 6 位行政区划代码均可）
node scripts/collect.mjs --carriers=cbn
node scripts/collect.mjs --carriers=cmcc --provinces=北京,河北

# 首次建立基线：只入库，不生成变动事件（首次全量采集会自动作为基线）
node scripts/collect.mjs --baseline

# 只采原始数据到指定文件，不写站点数据
node scripts/collect.mjs --carriers=cucc --skip-build --out=tmp/cucc.json

# 仅用已有数据重建 manifest 与历史索引
npm run build
```

> 提示：`--provinces` 为局部采集时，只更新所选省份的资费，全国资费与其它省份保持不变。

### 四家采集方式

| 运营商 | 数据来源 | 实现要点 |
| --- | --- | --- |
| 中国移动 `cmcc` | `h.app.coc.10086.cn` 资费公示接口 | AES-256-CBC 加密 + MD5 签名；Node `https.request` 开启 legacy TLS renegotiation；全国资费从参考省抓一次，避免 31 省重复；`tariffAttr=2/3` 为省级 |
| 中国电信 `ctcc` | `www.189.cn/tariffZone/` | 瑞数 WAF：以普通进程启动本机 Edge/Chrome（`--remote-debugging-port`）后通过 CDP 接管，再在页面内发 XHR，由页面自身安全脚本加密参数 |
| 中国联通 `cucc` | `mxx.client.10010.com`（来源页 `imgxx.client.10010.com`） | 表单 POST；分类树逐级取 ID 后分批查详情；相同原始 ID 多省出现时只取一次详情并保留完整 `regions`，构建时按采集到的省份关系写入各省索引，**不做全国提升**（不生成 `national` 目录）；停售套餐归档 |
| 中国广电 `cbn` | `m.10099.com.cn/contact-web/api` | JSON POST，`Access` 头为排序键值串的 SHA-1（含 timestamp）；按 33 个地区 × 分类查询；`stateFlag` / 下线日期判断归档 |

采集耗时（GitHub Actions + WARP 实测）：广电约 2 分钟、电信约 3 分钟、移动约 16 分钟、联通约 32 分钟；CI 使用 4 个矩阵任务并行采集四家运营商，每家独立超时 355 分钟。

### 环境变量

| 变量 | 用途 |
| --- | --- |
| `PW_EXECUTABLE_PATH` / `CHROME_PATH` | 电信采集器使用的浏览器可执行文件路径（默认自动查找 Edge/Chrome/Chromium） |
| `CMCC_ARCHIVED=1` | 移动采集时同时请求 `isPublic=2` 的停售/归档资费（默认只取在售） |
| `SITE_URL` | 构建深链、推送消息里的站点地址 |
| `SUBSCRIBE_API_URL` | Cloudflare Worker 的地址，用于 `notify-worker.mjs` |
| `SUBSCRIBE_API_SECRET` | 与 Worker 的 `ADMIN_SECRET` 相同的通知密钥 |

## GitHub Actions 自动采集

工作流：`.github/workflows/collect.yml`

- 每天北京时间 07:37（UTC 23:37）由 Cloudflare Worker Cron Trigger 调用 GitHub API `workflow_dispatch` 触发（GitHub 原生 `schedule` 已移除，避免反复延迟）；也支持手动 `workflow_dispatch`（可选单个运营商、限定省份、基线模式）
- `collect` 矩阵任务分别采集 `cmcc / ctcc / cucc / cbn`，各自上传 `result-<carrier>.json`；采集前默认尝试连接 Cloudflare WARP（手动触发可用 `use_warp=false` 关闭），WARP 未生效时自动回退直连
- `merge` 任务下载全部结果 → `build-from-files.mjs` 对比旧状态并写入静态数据 → gzip 压缩 → 体积检查 → 推送 WxPusher 订阅者 → 提交 `public/data` 到仓库 → 上传站点产物
- `deploy` 任务将站点产物发布到 GitHub Pages（备用）
- `deploy-cloudflare` 任务将站点产物发布到 Cloudflare Pages（当前主站）
- 电信任务在 `xvfb-run` 下运行真实浏览器

> 仓库当前已提交四家运营商的全量基线数据（移动 46,643、电信 22,304、联通省级索引 222,662、广电 6,340，共 297,949 条）。其中联通原始唯一资费 10,189 条，按采集到的多省关系展开到 31 个省级目录，不设全国目录。从空仓库或没有 `_state` 的演示快照首次运行时，工作流会自动进入基线模式，不产生“新增/下架”风暴；之后每次运行才记录每日增量。

首次启用步骤：

1. 将项目推送到 GitHub 仓库（默认分支如 `main`）。
2. **Settings → Actions → General → Workflow permissions** 选择 **Read and write permissions**（供机器人提交数据）。
3. 在 **Settings → Secrets and variables → Actions** 配置：
   - Variables：`SITE_URL=https://isp-cn-view.acei.loc.cc`、`SUBSCRIBE_API_URL=https://isp-cn-api.acei.loc.cc`、`CLOUDFLARE_PAGES_PROJECT=isp-cn-view`、`CLOUDFLARE_ACCOUNT_ID=<账号ID>`
   - Secrets：`CLOUDFLARE_API_TOKEN`、`SUBSCRIBE_API_SECRET`
4. 先手动触发一次工作流（默认会作为基线，不产生大量“新上架”事件）。
5. 之后每天自动运行，数据变化会直接提交到 `public/data/`。

### Cloudflare Pages 部署（当前主站）

当前线上：

- 网站：`https://isp-cn-view.acei.loc.cc`
- Worker API：`https://isp-cn-api.acei.loc.cc`

DNS 配置：

| 类型 | 名称 | 内容 | 代理 |
| --- | --- | --- | --- |
| CNAME | `isp-cn-view` | `isp-cn-view.pages.dev` | 开启 |
| AAAA | `isp-cn-api` | `100::` | 开启 |

`deploy-cloudflare` 任务通过 `cloudflare/wrangler-action` 自动发布 `public/`。也可以手动执行：

```bash
npx wrangler pages deploy public --project-name=isp-cn-view --branch=main
```

Cloudflare Pages 本身已走 Cloudflare 边缘网络；如需进一步缓存，可配置 Cache Rules：

- `/data/*`：Edge TTL 2–6 小时，Browser TTL 10 分钟
- `/css/*`、`/js/*`：Edge TTL 数小时至一天

> GitHub Actions 仍会同时部署 GitHub Pages 作为兜底；日常访问以 Cloudflare Pages 为准。当前压缩后发布体积约 38 MB，远低于 Pages 限制。

## WxPusher 订阅与推送

### 1. 部署 Cloudflare Worker

当前 Worker 已使用 `SUBS` KV 命名空间部署到 `https://isp-cn-api.acei.loc.cc`。

```bash
cd worker
# 如果更换账号/重新创建 KV：
npx wrangler kv namespace create SUBS
# 把输出的 id 填入 wrangler.toml 的 [[kv_namespaces]] id

npx wrangler secret put WXPUSHER_APP_TOKEN     # WxPusher 应用 appToken（当前未配置）
npx wrangler secret put ADMIN_SECRET           # 通知/统计 API 密钥（已配置）
npx wrangler secret put WXPUSHER_CALLBACK_TOKEN # 可选：回调 URL 校验 token
npx wrangler secret put GITHUB_DISPATCH_TOKEN   # Cron Trigger 调用 GitHub workflow_dispatch 用
npx wrangler deploy
```

`worker/wrangler.toml` 已包含 `isp-cn-api.acei.loc.cc/*` 路由、站点变量、GitHub 仓库配置，以及 `[triggers] crons = ["37 23 * * *"]`（UTC 23:37 = 北京时间 07:37）。Worker 的 `scheduled` 处理会调用 GitHub `workflow_dispatch`，需要配置 Secret `GITHUB_DISPATCH_TOKEN`（GitHub token，具备 Actions write 权限）。

本地调试：复制 `worker/.dev.vars.example` 为 `worker/.dev.vars` 填入测试值，然后 `npm run worker:dev`。

Worker 路由：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/health` | 健康检查 |
| GET | `/api/public-config` | 是否启用订阅 |
| POST | `/api/subscriptions` | 创建订阅：`{selections:{carriers,regions,kinds}}`，调用 WxPusher 创建带 `extra=sub_token` 的参数二维码，返回 `qrUrl`、`link`、`token` |
| GET | `/api/subscriptions/:token` | 查询扫码绑定状态（订阅页每 10 秒轮询） |
| POST | `/api/wxpusher/callback` | WxPusher 回调：`action=app_subscribe`，将 `data.uid` 与 `data.extra` 绑定，写入 `user:<uid>` |
| POST | `/api/notify` | 管理密钥调用：接收 `changes/latest` 的变动内容（构建产物为 `.json.gz`），按订阅范围匹配用户，按 uid 分组调用 WxPusher `send/message` 发送汇总 |
| GET | `/api/admin/stats` | 管理密钥调用：用户数、订阅数、最近推送与最近 Cron 派发结果 |

订阅范围取值：

- `carriers`: `cmcc | ctcc | cucc | cbn`
- `regions`: `*`（全部地区）、`national`（全国资费）或 6 位省级代码（如 `110000`）
- `kinds`: `add`（新上架）、`del`（已下架）、`edit`（信息修改）

### 2. 配置 WxPusher 应用

1. 在 [WxPusher 官网](https://wxpusher.zjiecode.com/) 注册并创建应用，获取 `appToken`（部分应用能力需要审核通过，请按平台要求填写应用信息）。
2. 在应用的回调配置中填写：`https://<你的 Worker 域名>/api/wxpusher/callback?token=<WXPUSHER_CALLBACK_TOKEN>`，订阅事件回调 `app_subscribe`。如 WxPusher 要求验证回调，可按其文档返回要求的内容；本 Worker 对非 `app_subscribe` 事件返回 `code:1000`。
3. 提醒能力依赖 WxPusher 的“带参数二维码”与“按 uid 推送”。Worker 创建二维码时传 `extra=sub_token`、`validTime=300`（5 分钟），用户微信扫码关注后，回调携带 `uid + extra` 即完成绑定；如果未配置回调地址，Worker 会通过 WxPusher 的 `scan-qrcode-uid` 查询接口兜底绑定（前端每 10 秒轮询一次）。

安全说明：`appToken` 只保存在 Worker Secrets，不会下发到浏览器；`/api/notify` 与 `/api/admin/stats` 使用 `x-api-secret`（常量时间比较）；创建订阅接口有每 IP 每分钟 12 次的限流；**仅二维码/待绑定记录有效期为 5 分钟**，绑定后的订阅保存在用户记录中，长期有效，可随时重新扫码换绑。

### 3. 连接站点与自动化

1. `public/config.js` 的 `apiBase` 已设为 `https://isp-cn-api.acei.loc.cc`。
2. GitHub 仓库 Variables 的 `SUBSCRIBE_API_URL` 也已设为该地址；Secret `SUBSCRIBE_API_SECRET` 与 Worker 的 `ADMIN_SECRET` 保持一致。
3. 订阅页 `subscribe.html` 三步勾选：运营商（多选）→ 地区（全国 / 各省 / 全部地区，多选）→ 变动类型（多选）→ 生成二维码，微信扫码，页面自动检测绑定成功。
4. 每天采集构建完成后，`notify-worker.mjs` 会读取 `changes/latest.json.gz` 并交给 Worker 匹配推送；没有变动时不会调用推送。也可手动试推：

```bash
SUBSCRIBE_API_URL=https://xxx.workers.dev SUBSCRIBE_API_SECRET=xxx node scripts/notify-worker.mjs
# 查看统计
curl -H "x-api-secret: xxx" https://xxx.workers.dev/api/admin/stats
```

## 说明与免责声明

- 本项目仅聚合公开资费公示页面，资费准确性、完整性与最终解释权归各运营商所有；办理业务请以运营商官方渠道为准。
- 各运营商页面结构、接口与反爬策略可能变化，采集失败时工作流会保留原有数据并继续其它运营商；如长期失败需要更新对应 `scripts/collectors/*.mjs`。
- 采集频率为每日一次，时间轴日期以采集当天（北京时间）为准，不等同于运营商内部上下线精确时刻。
- 请合理使用，遵守目标网站的使用条款与所在地法律法规。
