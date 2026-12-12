# 甲如 JiaRu — 让每一次抬手都遇见未来

**Web 端美甲试色应用**：浏览器直接打开，上传照片试色、文字描述生成款式、或开启摄像头实时试戴。照片与摄像头帧默认留在本地处理。

[![Next.js](https://img.shields.io/badge/Next.js-16.4.6-black?logo=next.js)](https://nextjs.org) [![React](https://img.shields.io/badge/React-19.2.4-61DAFB?logo=react)](https://react.dev) [![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6?logo=typescript)](https://www.typescriptlang.org) [![Tailwind](https://img.shields.io/badge/Tailwind-4.x-06B6D4?logo=tailwindcss)](https://tailwindcss.com) ![whitepaper](https://img.shields.io/badge/whitepaper-v1.2.981-blue) ![business-model](https://img.shields.io/badge/business%20model-deployed-2ea043) ![completion](https://img.shields.io/badge/completion-PRODUCT%20HOLD-critical)

<p align="center">
  <img src="public/nail-gallery/hero-hand.jpg" width="30%" alt="手部真实素材">
  <img src="public/nail-gallery/ai-look-1.jpg" width="30%" alt="灵感款一">
  <img src="public/nail-gallery/ai-look-3.jpg" width="30%" alt="灵感款二">
</p>
<p align="center"><sub>仓库内真实素材：手部参考图 · Seedream 灵感图（<code>public/nail-gallery/</code>）</sub></p>

> 当前状态同步至技术白皮书 **v1.2.981（2026-12-12）**；模型质量与下一步以白皮书和当前 Goal 为准。逐轮实验与历史失败见 [`dev-log/`](dev-log/) 和 [`docs/archive/`](docs/archive/)。

---

## 一眼看懂

```mermaid
flowchart LR
  subgraph 入口
    P["上传照片"]
    W["文字描述"]
    C["摄像头"]
  end
  subgraph 页面
    E["/editor 试色"]
    G["/ai-generate 生图"]
    A["/ar-tryon 试戴"]
  end
  subgraph 处理
    R["浏览器 ONNX Worker<br/>Stage A + Stage B → 像素级 mask"]
    H["MediaPipe Hands<br/>21 关键点几何"]
    X["Canvas 贴合 / 纹理提取 / 五指分配"]
    S["第三方生图 API"]
  end
  P --> E
  P --> A
  W --> G
  C --> A
  E --> R
  A --> R
  A --> H
  R --> X
  H --> X
  G --> S
  X --> O["本地 PNG / 实时预览"]
  S --> O
```

**状态图例**：✅ 已完成或已发布　🚧 进行中　📌 待验证　⬜ 占位　⛔ 发布阻塞

---

## 现在做到哪一步

| 维度 | 当前口径 |
| --- | --- |
| 浏览器业务模型 | ✅ **已发布**：`nail-texture-seg-geometry64-browser-aa4-v2`，manifest `deploymentStatus: "deployed"`，经 register/switch 登记 |
| 推理链 | Stage A 512 letterbox 候选 → Stage B radial-refine（2048 角向 + 4×4 边缘覆盖率，另有可选 RMS 有界半径平滑字段）→ 像素 mask → 五指分配 → 纹理提取（alpha 双线性重采样）；发布对拍绑定 **WASM** 单后端 |
| 识别入口 | 参考图、编辑器、个性化分析共享浏览器 ONNX 优先链路；甲尖方向优先按指位手部几何取值，无手部几何时退回收尖判据；仅有手部关键点、无遮罩的补位纹理默认跳过，逐指确认后才应用；本机 Python/GPU 服务作降级与显式重试，降级时 UI 明确提示人工确认 |
| 正式质量现值 | 真值 v5 / 范围 v3（100 图 / 634 甲）；严格五折 **397 / 634**，低于 **539 / 634** 门。自动候选保持 **364 / 516**；第136轮侧缘真值辅助上限 398 / 516 未过门、不晋升候选。最新第166次相对坐标配对严格 **0 / 503**、正确补贴仍 0，质量门失败已关闭 |
| 商用完成门 | ⛔ **PRODUCT HOLD**，completion audit 返回 `ok=true / decision=complete` 前保持 |
| 模型下一步 | 第166次配对的独立输入／参数／预算审计与逐甲诊断在途，下一项据实际证据确定；本轮模型预算已用尽（剩余 0），正式发布门保持 PRODUCT HOLD |
| 工程门 | 安全/图库127项、浏览器27项、隐私网络3项、生产HTTP10项及部署保护18项通过；Windows Nginx回环运行11组/49条业务断言通过。真实短信、公网部署及目标环境容量仍待验；全量原记录1718项中1691过/26失败/1跳过，23项环境失败经定向复验闭合，剩余3项见12月2日日志 |
| 历史证据重放 | 部分冻结报告依赖的脚本在工作区缺失；重放前需恢复绑定脚本或按批准流程处置，详见12月2日日志 |

```mermaid
flowchart LR
  A["训练域<br/>100 图 / 634 甲"] -->|当前 397 / 634| B["严格联合 ≥539 / 634"]
  B --> C["新来源 val≥30<br/>正负留出≥100<br/>三变体零误检"]
  C --> D["四类真机<br/>Beta ≥100 张"]
  D --> E["双批准权重回滚"]
  E --> F["decision=complete<br/>解除 HOLD"]
  style A fill:#4a3413,stroke:#d29922,color:#ffffff
  style F fill:#173a26,stroke:#2ea043,color:#ffffff
  style B fill:#3a1d21,stroke:#f85149,color:#ffffff
```

`▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓░░░░░░░` 严格联合 397 / 539（分母 634）。业务发布已完成，商用完成门仍待闭合。

---

## 功能一览

| 模块 | 入口 | 状态 | 一句话 |
| --- | --- | :---: | --- |
| 首页与统一导航 | `/` | ✅ | 桌面顶部 5 项、移动底部 5 项；风格卡直达个性化分析 |
| 自动深色模式 | 全站／外观设置 | ✅ | 默认跟随设备；桌面顶部、手机「我的」可选浅色／深色／跟随系统，偏好持久保留；图片与导出保持原色 |
| 上传试色编辑器 | `/editor` | 🚧 | 甲面框 + 纹理套装点选贴合、对象面板、键盘操作、会话草稿、原尺寸本地导出；识别提供「本地 \| 云端」模式 |
| AI 美甲生图 | `/ai-generate` | ✅ | Agnes Image 2.5 Flash 默认 / 火山方舟 Seedream 5.0 pro·lite 可选，10 风格 × 50 段提示词、参考图图生图、配额与预算熔断（Seedream 浏览器呈现待确认） |
| 灵感图库 | `/gallery` | 🚧 | 6张本地灵感图、收录五态；双库关联清理、5秒持久撤销、刷新/跨标签恢复及失败重试已接入，8项隔离浏览器回归通过 |
| AR 实时试戴 | `/ar-tryon` | 📌 | 五指贴色与纹理试戴、甲根锚定、长宽比保真、逐指翻转与校准、V7 甲根颜色保护；仅凭手部关键点补出且无遮罩的参考图纹理默认跳过，逐指勾选后才应用；手势贴合候选 M1–M4（朝向先验、ROI 兜底、关键帧分割融合、工程门冻结）默认关闭，四类真机物理验收待采集；真实相机贴合待多设备真机 |
| 纹理自动识别 | `/editor`、`/ar-tryon`、`/nail-analysis` | ✅ | 浏览器业务模型已发布，全站识别入口统一 |
| 个性化分析 | `/nail-analysis` | 📌 | 纯本地规则引擎（ITA° / 手型 / 甲型 / 色系）+ 可解释推荐；真实照片与真机验收待补 |
| 账号与隐私 | `/login`、`/account`、`/privacy` | 🚧 | 手机号/微信、JWT+SQLite、限流与CSRF；阿里云短信发送已实现，真实收码和生产回归待验；改进计划与主动网络功能分别说明 |
| 独立 AR 演示 | `/ar-demo` | ⬜ | 开发环境桥接本机Python demo；生产构建返回404 |
| 消费者端新版设计提案 | 独立预览 `127.0.0.1:4318` | 📌 | 手机 / 平板优先的设计评审原型，真实模型与云同步未接入，详见[设计说明](docs/consumer-redesign-design-brief.md) |

### 编辑器里的 5 套真实纹理

| 黑耀碎闪 | 奶茶金饰 | 玫红爆闪珍珠 | 蓝粉珍珠混搭 | 裸粉白星法式 |
| :---: | :---: | :---: | :---: | :---: |
| <img src="public/nail-textures/midnight-glitter/finger-1.png" width="88"> | <img src="public/nail-textures/milk-tea-gold-charm/finger-1.png" width="88"> | <img src="public/nail-textures/rose-glitter-pearl/finger-1.png" width="88"> | <img src="public/nail-textures/navy-pink-pearl/finger-1.png" width="88"> | <img src="public/nail-textures/nude-pink-french/finger-1.png" width="88"> |

每套 5 指 RGBA PNG，从真实照片经本机抠图提取，自带 alpha 轮廓、甲尖朝上。

---

## 快速开始

| 前置 | 要求 |
| --- | --- |
| Node.js | ≥ 22.15（`node:sqlite` 需要） |
| npm | ≥ 10，Windows 下用 `npm.cmd` |
| Python | 3.13（数据治理 / 模型相关测试需要，须置于 PATH 首位） |
| 浏览器 | 摄像头功能须经 `localhost` 或正式 HTTPS 访问 |

```powershell
git clone https://github.com/yaoyinyu/JiaRu.git
cd JiaRu
npm.cmd install
npm.cmd run dev          # 自动启用实验性 HTTPS：https://localhost:3000
```

```powershell
npm.cmd run build
npm.cmd run start
```

| 验证命令 | 用途 | 最近记录 |
| --- | --- | --- |
| `npm.cmd run lint` | ESLint | 0 problems |
| `npm.cmd run typecheck` / `typecheck:tests` | 产品 + 测试双 tsconfig | 通过 |
| `npm.cmd run test` | 全量串行测试 | 2311项：2307过/3失败/1跳过；3项均为既有基线失败（`neu-toggle-contract` 1项、`applyPlacementAdjust` 2项），见11月24日与12月2日日志 |
| `npm.cmd run test:ci` | 13 份独立产品 / 发布契约套件 | 已接入 CI |
| `npx.cmd playwright test` | 登录资料、编辑器/AR及图库删除浏览器回归 | 本轮4份套件27/27通过；源码快照与AR并行变更记录见12月2日日志 |
| `npm.cmd run audit:secrets` | 工作树高置信度凭据检查；`-- --staged`检查暂存区 | 仅输出位置和类型，支持提交前检查 |
| `npm.cmd run check:production-security` | 校验当前进程生产安全配置 | 无供应商请求；真实部署仍须验收 |
| `node scripts/check-deployment-database.mjs --db <现有绝对库路径>` | 发布用户库独立预检；显式`--backup-dir`执行一致性备份与临时恢复核验 | 新旧版本共用同库绝对路径；发布者按部署手册执行，启动脚本保持原合同 |
| `npm.cmd audit --json` | 完整依赖公告审计 | 2026-12-02隔离副本锁定依赖0项；根安装与运行实例待升级 |
| `npm.cmd run audit:encoding` | 文本编码审计 | 1 处 `model/training/oneoff/` 历史脚本既有失败（replacement-character） |
| `npm.cmd run build` | Next.js 生产构建 | 通过 |

CI（Windows runner）执行 `npm ci` → 双 typecheck → lint → `test:ci` → build；全量测试依赖本地数据与 Python，在本机串行执行。全量测试与生产构建须串行，避免临时目录与子进程竞争造成假失败。

公网部署需固定HTTPS公开地址和同机可信代理，`start`仅监听回环地址。域名、证书、短信、端口封闭、本地数据迁移及回退检查见[安全部署与验收](docs/security-deployment.md)。本轮源码/锁文件已更新；现有本机依赖与运行中服务保持原状态，切换前按手册执行升级与验收。

---

## 项目结构

| 目录 | 内容 |
| --- | --- |
| `src/app/` | App Router 页面（11 个）与 `/api/*` 路由 |
| `src/components/` | AR 视图、编辑器画布、纹理选择器、图库与共享交互基元 |
| `src/lib/` | 识别子系统、纹理与几何、认证、个性化分析、异步任务等纯逻辑 |
| `src/workers/` | 纹理识别与 AR 甲面分割 Web Worker 入口 |
| `public/models/` | 生产 manifest、发布登记快照；`*.onnx` 存于本地、由 `.gitignore` 隔离 |
| `public/nail-textures/`、`public/nail-gallery/` | 5 套 × 5 指纹理、6 张灵感图（运行时必需资产） |
| `model/` | 训练、数据治理、审核脚本与本地报告（数据、权重、产物不入库） |
| `scripts/`、`tests/`、`e2e/` | 发布治理与安全检查脚本、单元/契约测试、Playwright业务回归 |
| `docs/`、`dev-log/` | 白皮书与专项规则、148 篇按天日志（2026-06-21 至今） |

仓库只跟踪可运行代码、测试、配置模板、运行时必需资产与必要说明；模型权重、数据集、审核截图、训练输出及可重建的机器报告留在本机并由 `.gitignore` 隔离。

---

## 核心能力速记

| 能力 | 关键做法 |
| --- | --- |
| AR 渲染 | MediaPipe Hands 21 关键点 + 4 传感器朝向 + 贝塞尔甲形 + 长宽比保真纹理（甲根锚定、逐指 180° 翻转、quality-first-v7 甲根精确面积采样与 1–2px 保护、逐指合成层缓存与单帧重建预算、无遮罩补位逐指确认） |
| 试色编辑器 | 上传校验 → 甲面辅助定位 → 点选套装贴合 → 逐框微调 → 原尺寸离屏导出 PNG |
| AI 生图 | 双引擎、8 种比例 × 尺寸档位、请求快照隔离 / 上一版 / 取消终态、失败分类、身份与配额保护 |
| 浏览器识别 | ONNX Runtime Web + Web Worker（超时自动降级）→ 候选质量排序 → 五指分配 → 带 mask 纹理提取与自动摆正（甲尖按指位定向、alpha 双线性重采样） |
| 账号安全 | HS256 JWT+SQLite、阿里云短信、按IP限流、固定公开Origin与可信代理、正文读取限额、错误脱敏、独立隐私偏好 |

---

## 环境变量

| 组 | 变量 | 用途 |
| --- | --- | --- |
| AI 生图 | `AGNES_API_KEY`、`AGNES_API_BASE_URL`、`AGNES_IMAGE_MODEL` | Agnes（默认引擎） |
| | `VOLCENGINE_ARK_API_KEY`、`ARK_SEEDREAM_PRO_MODEL`、`ARK_SEEDREAM_LITE_MODEL` | Seedream 引擎 |
| | `AI_QUOTA_*` | 游客 / 登录用户 / 全局配额与并发熔断 |
| 账号与安全 | `JWT_SECRET`、`JIARU_DB_PATH`、`WECHAT_APP_ID` / `WECHAT_APP_SECRET` | 生产`JWT_SECRET`须≥16位；升级保留有效密钥和同一个现有用户库的绝对路径，按部署手册预检及备份 |
| | `SMS_PROVIDER=aliyun`、`SMS_ACCESS_KEY_ID`、`SMS_ACCESS_KEY_SECRET`、`SMS_SIGN_NAME`、`SMS_TEMPLATE_CODE` | 真实短信；HTTP始终只反馈发送状态，未配置返回503 |
| | `JIARU_PUBLIC_ORIGIN`、`JIARU_TRUST_PROXY=1`、`JIARU_RL_*` | 生产固定HTTPS地址、同机可信代理与限流阈值 |
| | `JIARU_DEV_HOSTS`、`JIARU_ALLOWED_ORIGINS`、`JIARU_DEV_SMS` | 精确开发主机/Origin；离线发码仅供显式隔离开发库，操作见部署手册 |
| 识别与部署 | `NEXT_PUBLIC_NAIL_TEXTURE_MODEL_MANIFEST_URL` | manifest 路径（有默认值） |
| AR 渲染 | `NEXT_PUBLIC_AR_ROOT_COLOR_PROTECTION` | 甲根颜色保护回退开关；默认启用，设为 `off` 恢复现行采样，变更后需重新构建 |
| | `NEXT_PUBLIC_AR_WORKER_CANDIDATE`、`AR_WORKER_MODEL_FILE` | AR Worker 隔离构建预览（设为 `1` 时产物切到 `.next-ar-worker`，build 与 start 需同一设置）；离线构建可指定官方 hand_landmarker 模型文件路径，预构建复核 SHA-256 |
| | `NEXT_PUBLIC_AR_GPU_OUTPUT_BATCH` | 默认关闭；设为 `1` 并配合 Worker 候选构建，单手使用 GPU 末端输出批处理，双手沿原路径；当前性能与待验项见 [AR性能状态](docs/ar-render-performance-status.md) |
| | `NEXT_PUBLIC_AR_HANDS_NATIVE_TRACK` | 默认关闭；设为 `1` 并重新构建，Hands 优先消费相机轨道原生帧，保留一个最新待处理帧；能力缺失或读取失败后回退视频路径。与下方SDK包修复一并启用；启用时后备调度上限30帧/秒，默认路径保持24帧/秒；验收进度见 [AR性能状态](docs/ar-render-performance-status.md) |
| | `NEXT_PUBLIC_AR_HANDS_FRESH_VIDEO` | 默认关闭；设为 `1` 并重新构建，视频后备路径改用真实新帧准入循环（`src/lib/ar-hands-video-loop.ts`），保留原调度上限并减少重复识别；验收进度见 [AR性能状态](docs/ar-render-performance-status.md) |
| | `NEXT_PUBLIC_AR_HANDS_SAME_SDK_WORKER` | 默认关闭；设为 `1` 并重新构建，将同版 Hands 放入后台线程，使用原模型、WASM及 owned-v1 字节修复。相机新帧心跳期间完成首次编译预备，预备结果不上屏；原5秒停帧、150ms时效及主线程回退保持。资源生成或核对：`node scripts/prepare-mediapipe-hands-worker-runtime.mjs`（加 `--check` 只读）；验收进度见 [AR性能状态](docs/ar-render-performance-status.md) |
| | `NEXT_PUBLIC_AR_HANDS_LIGHT_WORKER` | 默认关闭；设为 `1` 并重新构建，在 Hands 路径启用环境光异步采样，保留同步采样回退；验收结果和剩余事项见 [AR性能状态](docs/ar-render-performance-status.md) |
| | `NEXT_PUBLIC_AR_HANDS_MATERIAL_WORKER` | 默认关闭；设为 `1` 并重新构建，在 Hands 路径独立启用材质 Worker，无需跟踪 Worker；保留主线程一帧最多一指故障回退。最新验证与待验项见 [AR性能状态](docs/ar-render-performance-status.md) |
| | `NEXT_PUBLIC_AR_HANDS_PRECOMPILE` | 默认关闭；设为 `1` 并配合同版 Hands Worker（仅单手）后重新构建，按需加载绑定8项运行时资产的60程序／55份着色器库以缩短冷启动；扩展缺失、准备超时、加载失败或程序不匹配沿原SDK继续。开启前须先运行 `node scripts/prepare-mediapipe-hands-owned-runtime.mjs` 与 `node scripts/prepare-mediapipe-hands-worker-runtime.mjs` 生成 `hands/owned-v1/` 与 `hands/worker-v1/`（可重建、不入库），构建时会用 `scripts/check-ar-hands-program-library.mjs` 核对资产哈希；验收进度见 [AR性能状态](docs/ar-render-performance-status.md) |
| | `NEXT_PUBLIC_MEDIAPIPE_HANDS_OWNED_PACKETS` | 默认关闭；设为 `1` 并重新构建，使用 `hands/owned-v1/` 下的创建端字节副本修复，供 AR 和参考图 Hands 共用。原模型与 WASM 保持；生成或只读核对使用 `node scripts/prepare-mediapipe-hands-owned-runtime.mjs`（加 `--check` 只读），验收进度见 [AR性能状态](docs/ar-render-performance-status.md) |
| | `NEXT_PUBLIC_AR_MATERIAL_BURST` | 默认关闭；设为 `1` 并配合 Worker 候选，最多保留10个逐指最新材质描述，上一任务回包后连续提交；实际 Worker 任务保持一个在途，CPU回退每帧一指；验收进度见 [AR性能状态](docs/ar-render-performance-status.md) |
| | `NEXT_PUBLIC_AR_SEG_FUSION` | 默认关闭；设为 `1` 并重新构建，启用复杂手势的分割融合候选，是 `NEXT_PUBLIC_AR_THUMB_FLEXION` 与 `NEXT_PUBLIC_AR_SEG_PHYSICAL_WIDTH` 的前置开关；真实甲缘和负例验收尚未完成，见 [复杂手势修复方案](docs/ar-gesture-repair-plan.md) |
| | `NEXT_PUBLIC_AR_THUMB_FLEXION` | 默认关闭；设为 `1` 且同时开启 `NEXT_PUBLIC_AR_SEG_FUSION=1` 后重新构建，验证拇指局部屈曲朝向。保留当前像素、背向与150ms保护；真实甲缘及过伸/扭转负例待验，见 [复杂手势修复方案](docs/ar-gesture-repair-plan.md) |
| | `NEXT_PUBLIC_AR_SEG_PHYSICAL_WIDTH` | 默认关闭；设为 `1` 且同时开启 `NEXT_PUBLIC_AR_SEG_FUSION=1` 后重新构建，用同源三维末节长度判断甲宽，修复弯指投影变短时的误拒。原分数、朝向和150ms保护保持；真实甲缘、运动及真机待验，见 [复杂手势修复方案](docs/ar-gesture-repair-plan.md) |
| | `VLM_MATTE_URL` / `VLM_MATTE_TOKEN`、`ARK_VISION_MODEL`、`NAIL_CLOUD_MATTE_*`、`NAIL_CANDIDATE_*` | 本机精细抠图、云端识别与本机候选试用，均为可选辅助通道 |

```powershell
copy .env.local.example .env.local
```

完整变量、默认值与可选通道说明见 `.env.local.example`。

---

## 文档索引

| 文档 | 说明 |
| --- | --- |
| [技术白皮书](docs/technical-whitepaper.md) | 唯一集成入口：功能状态、接口契约、生效合同、已知限制，现行版本见文档头部 |
| [安全部署与验收](docs/security-deployment.md) | 固定HTTPS入口、短信与隔离联调、配置检查、部署迁移及回退验收 |
| [正式纹理模型 Goal](docs/nail-texture-current-goal.md) | 目标、核心要求、当前状态、下一步；每轮只保留一项活动里程碑 |
| [素材审核与标注 Goal](docs/nail-texture-annotation-goal.md) | 独立会话负责的真实素材审核与标注目标 |
| [本机业务候选说明](docs/nail-texture-business-candidate.md) | Python/GPU 候选通道与降级对照 |
| [边缘精修评审](docs/nail-texture-edge-refinement-review.md) | 4×4 覆盖率抗锯齿的对照、重放与产品接入结论 |
| [AR 渲染性能现状](docs/ar-render-performance-status.md) | 性能要求、当前结果、证据与唯一下一步；历史实验见文内归档，实现与配置见白皮书 §4.5 |
| [AR 手势验收集](docs/ar-gesture-acceptance-set-v1.md) | M0 冻结的八类手势验收清单与真机视频协议，角色隔离、不回流训练；物理验收待采集 |
| [AR 复杂手势修复方案](docs/ar-gesture-repair-plan.md) / [问题分析](docs/ar-gesture-recognition-analysis.md) | 屈指、抓握、比耶、双手等场景的实施顺序、验收门与当前进度；真实质量与剩余能力继续实施 |
| [本机推理实施规范](docs/nail-texture-local-inference-implementation-spec.md) / [进度](docs/nail-texture-local-inference-implementation-progress.md) | 运行时、数值门、端侧合同与逐阶段执行记录 |
| [项目协作规则](AGENTS.md) + `docs/agent-rules/` | 任务读取矩阵、持续授权、文档生命周期与专项执行细则 |
| [UI 设计规范](docs/ui-design-spec.md) / [开发规范](docs/coding-standards.md) / [技术架构](docs/technical-architecture.md) | 设计令牌、代码约定与架构选型 |
| [深色模式设计](docs/dark-mode-design.md) | 双主题视觉、自动适配、手动入口、保真与验收范围 |
| `docs/archive/` | 实验历史、历史变更、数据集契约史、[原生精度复验历史](docs/archive/whitepaper-native-precision-history.md) 九份归档，只增不改写 |
| [`dev-log/`](dev-log/) | 148 篇按天日志；白皮书实质变更以「白皮书 v1.2.x」标记并入当日日志 |

全仓检索默认排除 `docs/archive/`；当前事实查白皮书与 Goal，历史证据按归档头部编号指向查找。

---

## 隐私与数据

**默认在浏览器本地处理；用户改进计划默认开启，可随时关闭。**

| 功能 | 数据处理 |
| --- | --- |
| 涂色编辑器 / AR 试戴 | 照片与摄像头帧留在本机内存，保存为本地 PNG，不录制 |
| AI 生图 | 选图先本地预览；点击生成后向所选Agnes/火山方舟发送描述与可选参考图，服务商保留与使用按其实际条款 |
| 本地图库 | 收录图片、提示词和作品跨会话保留；删除提供5秒撤销并清理可确认关联的AI副本，独立编辑与AR配置保留 |
| 纹理识别 | 浏览器 Worker 本地推理；精细抠图 / 云端识别须用户显式选择与隐私确认 |
| 个性化分析 | 照片、候选、肤色采样全部本地计算，分析结果不外发 |
| 用户系统 | 手机号 / 微信身份与 JWT 会话存服务端 SQLite，用于账号管理 |
| 改进计划 | 开关位于`/privacy`，登录用户可在`/account`同步偏好；关闭后停止改进目的收集，主动生图/云端识别仍按各入口提示发送内容 |

完整说明见应用内 `/privacy` 页面；项目无 Cookie 追踪与广告追踪，联系邮箱 `3181484805@qq.com`。

---

## 路线图

| 阶段 | 状态 | 交付与剩余 |
| --- | :---: | --- |
| Phase 1 · MVP | ✅ | 首页、编辑器、图库、隐私页与工程门 |
| Phase 2 · AI 生成 | ✅ | 双引擎、提示词库、参考图图生图，用户真实验收通过 |
| Phase 3 · AR 实时试戴 | 📌 | 摄像头 / 关键点 / 朝向 / 甲形 / 纹理管线完成；真实相机逐指画质、多设备真机与长会话待补，帧率排在画质之后 |
| Phase 4 · 纹理识别模型 | ⛔ | 浏览器业务已发布；严格联合、独立来源留出、真机 / Beta、双批准回滚待闭合 |
| Phase 5 · 个性化分析 | 📌 | 纯本地规则引擎与工程门完成；真实照片原分辨率与真机验收待补 |
| 待完成 | ⬜ | 内容后台、商户体系与云同步、真实短信投递、TLS/域名与端口实测、HSTS渐进启用及持久化费用治理 |

**当前重点**：纹理模型先完成联合监督配方的只读预检，再按门槛决定是否训练。AR 画质仍待按 165.jpg 默认四指流程完成真实相机验收；性能继续电脑端，最新结果与下一步统一见 [AR性能状态](docs/ar-render-performance-status.md)。

---

## 技术栈

| 层级 | 技术 | 版本 / 方式 |
| --- | --- | --- |
| 框架 | Next.js App Router | 16.4.6（源码/锁文件） |
| UI | React + TypeScript + Tailwind CSS | 19.2.4 / 5.x / 4.x |
| 手部关键点 | MediaPipe Hands | 本站同源 `/vendor/mediapipe/hands/`，固定 0.4.1675469240 |
| 纹理推理 | ONNX Runtime Web | 1.27.0（发布对拍绑定 WASM；WebGPU 未启用） |
| AI 生图 | Agnes Image 2.5 Flash / 火山方舟 Seedream 5.0 | 服务端 API，引擎可选 |
| 部署 | 腾讯云轻量 + 同机Nginx | 回环监听与固定HTTPS模板已实现；实际域名/证书、端口封闭与运行实例升级待验 |
