# 甲如（JiaRu）技术白皮书

> 文档版本：v1.2.515
> 基线日期：2026-12-02
> 商用完成门：PRODUCT HOLD
> 适用范围：产品页面、前端组件、浏览器端识别、AR 试戴、服务端 API、数据集、训练、模型发布与验证

## 1. 文档定位与维护规则

本文档只登记当前功能状态、活跃接口、生效合同与当前限制，不收录历史过程、逐版本流水或已结项实验。事实冲突时按以下优先级确认：

1. 当前源码、`package.json`、manifest 与实际文件；
2. 当前机器可读审计报告；
3. 自动化测试与最近一次真机/浏览器验证；
4. 本白皮书；
5. 历史归档。

模块登记采用「状态、入口、输入、输出、错误与降级、配置与限制、当前证据」七项。新事实直接替换旧段；同一结论只维护一处。任务读取、日志格式、Goal 结构与版本同步规则见 `AGENTS.md`。

## 2. 系统概览

甲如是基于 Next.js App Router 的美甲设计与试戴应用。默认浏览器本地处理照片与摄像头帧；AI 生图仅上传文字及用户主动提供的参考图。当前生产形态为本地开发与单实例部署，公网演示与隧道为辅助通道。

### 2.1 当前技术栈

| 层级 | 技术 | 当前版本/方式 |
| --- | --- | --- |
| Web 框架 | Next.js App Router | 16.4.6（源码与锁文件；运行实例升级待部署） |
| UI | React | 19.2.4 |
| 语言 | TypeScript | 5.x |
| 样式 | Tailwind CSS 4 + CSS Modules | 当前品牌令牌见§4.8 |
| 手部关键点 | MediaPipe Hands | 0.4.1675469240，同源静态资源 |
| 纹理推理 | ONNX Runtime Web | 1.27.0，生产仅 WASM |
| AI 生图 | Agnes Images HTTP API | `agnes-image-2.5-flash` |
| AI 生图第二引擎 | 火山方舟 Ark Images | Seedream 5 pro / lite |
| 部署 | Nginx 反向代理 + `next start` | 应用仅监听 `127.0.0.1:3000` |

## 3. 功能状态总表

| 模块 | 当前入口 | 状态 | 当前结论/主要缺口 |
| --- | --- | --- | --- |
| 首页与统一导航 | `/` | 已完成 | 新拟态品牌框架；桌面/移动导航同构，个性化分析由首页风格卡直达 |
| 登录与账号原型 | `/login`、`/account`、`/api/auth/*`、`/api/me` | 进行中 | 手机号/微信身份、JWT+SQLite、配额与限流已具备；阿里云短信发送已实现，真实投递、生产部署与账户一致性治理待验 |
| 灵感图库 | `/gallery` | 已实现 | 6 张 Seedream 素材本地落盘；双库关联删除、持久撤销与故障重试已接入，8项隔离浏览器回归通过 |
| 图片试色编辑器 | `/editor` | 进行中 | 甲面框+纹理套装贴合、对象面板、会话草稿、原尺寸导出可用；hover 细节与真机体验待复核 |
| AI 美甲生图 | `/ai-generate`、`POST /api/generate-ai` | 已完成 | Agnes 2.5 Flash 主链路验收通过；身份与配额保护已接入 |
| AI 生图（Seedream） | `/ai-generate`、`POST /api/generate-seedream` | 待验证 | pro/lite 服务端与脚本端到端通过；浏览器视觉确认待用户复核 |
| AR 纯色试戴 | `/ar-tryon` | 待验证 | 单手关键点、朝向、甲面几何与校准可用；多设备真机验收未完成 |
| AR 纹理试戴 | `/ar-tryon` | 待验证 | 纹理提取、甲根保护、逐指校准与复核流可用；真人实拍与多机型验收未完成 |
| 独立 AR 演示 | `/ar-demo` | 仅开发 | 本机 Python demo iframe 桥接；生产构建返回404 |
| 个性化分析推荐 | `/nail-analysis` | 待验证 | 纯本地规则引擎可用；真实照片与真机验收待补 |
| 美甲纹理自动识别 | `/ar-tryon`、`/editor`、`/nail-analysis` | 已发布（商用 HOLD） | 生产模型 `nail-texture-seg-geometry64-browser-aa4-v2`，WASM 单后端，业务发布门通过 |
| 传统算法降级 | `recognizeNailTexturesWithFallback()` | 已实现 | 模型失败或 manifest 回退时进入辅助定位与人工确认 |
| 本机自研业务候选 | `/api/nail-matte`、`model/training/serve-nail-candidate.py` | 已验证 | Python/GPU 对照通道可用，浏览器业务已发布，本机通道保留对照与回退 |
| 本机精细抠图 | `NailArtPicker`、`POST /api/nail-matte` | 已实现 | WeVisOne-VL 辅助抠图可用，默认关闭，用户主动触发 |
| 合成/烟雾模型 | `/models/nail-texture-seg-smoke/` | 占位 | 仅工程链路验证 |
| 正式纹理模型 | `public/models/nail-texture-seg/manifest.json` | 业务已发布 / 商用 HOLD | `deploymentStatus=deployed`；商用完成门未闭合 |
| 纹理边缘覆盖率抗锯齿 | `edge-refine.ts`、`extract-mask-texture.ts` | 已接入 | 4×4 覆盖率与侧缘保护为当前默认；真机与未见来源待验 |
| 数据集治理 | 真值、范围与角色审计 | 进行中 | 现行 v5/v3 开发范围 100 名义图/634 甲；来源隔离发布数据待建立 |
| 正式校准与发布留出 | 来源隔离验证与留出清单 | 待建立 | 新来源校准集及全新正、负发布留出尚待建立 |
| 移动真机基准与证据门 | `/device-benchmark` | 工程门已完成 | 报告与身份绑定机制可用；四类真机样本未采集 |
| 训练/评估/导出 | 当前训练与评估流程 | 进行中 | 自动候选 364/516；当前工作聚焦端点与侧缘联合监督配对计划及零推理可达性预检 |
| 模型发布治理 | `scripts/*release*` | 进行中 | 注册/切换/回滚/质量门工具链可用；无合格生产资产 |
| 隐私说明 | `/privacy` | 产品文案已更新 | 已说明主动生图、云端识别、本地图库与改进计划各自的数据流；法律合规审核待外部 |
| 用户账户 | `/login`、`/account`、`/api/me` | 进行中 | Phase 1 注册登录与资料编辑可用；商户与云同步未开始 |

## 4. 页面与用户使用接口

### 4.1 启动与访问

```powershell
cd "E:\AI Project\Codex\JiaRu"
npm.cmd install
npm.cmd run dev
```

默认访问 `https://localhost:3000`。生产流程为 `npm.cmd run build` 后 `npm.cmd run start`。生产验证命令：

```powershell
npm.cmd run lint
npm.cmd run typecheck
npm.cmd run typecheck:tests
npm.cmd run test
npm.cmd run audit:encoding
npm.cmd run audit:secrets
npm.cmd run check:production-security
npm.cmd run build
```

部署目标为腾讯云轻量服务器 + 同机 Nginx。`start` 显式绑定 `127.0.0.1:3000`；生产 API 要求 `JIARU_PUBLIC_ORIGIN=https://正式域名`、`JIARU_TRUST_PROXY=1`，并检查规范 Host、合法单值 `X-Real-IP` 和 `X-Forwarded-Proto: https`。配置缺失返回503，Host不符返回421。代理覆盖来源头，防火墙关闭外部应用和模型端口。

Nginx模板已提供规范域名HTTP→HTTPS跳转、TLS1.2/1.3及未知Host拒绝；Windows回环、测试证书与合成上游的11组运行场景已通过，配置白名单转换经独立复核。实际域名、证书、公网端口、两真实来源独立限流及真实登录仍待部署验收。摄像头需HTTPS或`localhost`；地址切换前须保存当前可导出的成品图片，保留原浏览器站点数据和受控旧地址恢复途径，并同步微信回调配置。完整可编辑作品与草稿的迁移限制及操作见[安全部署与验收](security-deployment.md)。

### 4.2 `/editor` 图片试色

状态：进行中。

- 入口：上传 JPG/PNG/WebP、≤10MB、宽高 320–4096。
- 识别：浏览器级联产出甲面框；0 候选时可经本机精细抠图兜底；支持「本地 | 云端」模式切换。
- 贴合：`src/lib/nail-texture-sets.ts` 5 套真实纹理套装，甲尖朝上、自带 alpha；`computeTextureRenderPlan` 长宽比保真。
- 交互：对象面板、撤销栈、会话草稿、原尺寸导出；`?gallery=` 灵感自动贴合，`?preset=` 仅预选。
- 组件：`NailCanvas`、`TextureSetPicker`、`EditorObjectPanel`；纯逻辑在 `src/lib/canvas/placements.ts`、`editor-texture-state.ts`。
- 限制：hover 视觉细节与真机体验待复核；无云端项目保存。

### 4.3 `/gallery` 灵感图库

状态：已完成。

- 素材：`public/nail-gallery/ai-look-1..6.jpg`，Seedream 生成，原分辨率审核通过。
- 交互：卡片点击弹出「试戴方式」选择；试色、AI 相似款、AR 试戴三个出口。
- 收录：IndexedDB `jiaru-gallery` 与 `jiaru-works` 保留旧数据及 `?collect`/`?work` 链路；新收录绑定同一收录编号。
- 删除：先持久保存删除意图，提供5秒撤销、刷新后剩余期限恢复、跨标签同步；到期清理收录及可确认关联的AI副本并回读确认。失败记录保持隐藏，可重试；清空仅处理确认时的固定快照，期间新增收录保留。
- 历史兼容：未绑定编号的AI副本仅在图片字节、引擎与提示词双向唯一匹配时清理；归属有歧义时保留并提示。删除账本长期仅留收录/作品编号、状态、时间和副本计数，防止陈旧迁移恢复已删收录。
- 限制：独立编辑作品、AR配置及其他页面已载入内存的编辑内容保留；无服务端图库、分页、搜索或跨设备同步。浏览器存储随协议、域名和端口隔离，完整可编辑作品/草稿尚无通用迁移工具，切换地址按[部署说明](security-deployment.md)保留原数据。
- 当前证据：8项真实IndexedDB浏览器回归通过，覆盖撤销、刷新/多标签恢复、故障重试与错误提示；本轮安全和图库专项127项通过，详见[12月2日日志](../dev-log/2026-12-02.md)。

### 4.4 `/ai-generate` AI 生图

状态：已完成。

- 输入：1–520 字描述（Seedream 1–300），可选参考图 Data URI；比例 8 档、尺寸 1K–4K。
- 引擎：Agnes 默认，Seedream pro/lite 可选；每引擎独立设置。
- 交互：请求快照、取消、上一版折叠、错误分类、收录到图库；选图先本地预览，点击生成后发送当前描述与参考图，并显示所选接收方。
- 提示词：10 风格×50 段；图生图使用独立系统提示词与场景锁定约束。
- 限制：内容审核、幂等、持久化与计费统计未实现。

### 4.5 `/ar-tryon` AR 试戴

状态：待验证。

- 输入：单纹理手动裁剪或参考图自动识别；PNG/JPEG/WebP、≤10MB、320–4096。
- 识别：浏览器模型优先，失败后 MediaPipe/局部近景/人工添加级联；云端模式为可选辅助通道。
- 参考图复核：仅凭手部关键点补出且没有遮罩的纹理，默认跳过。复核时勾选对应手指才能随本批应用；跳过时保留该指已有纹理。165.jpg 在软件 WebGL 可用的 Chromium 中完成两次独立上传，四枚模型纹理的方向和指位均正确，拇指补位仅在单独确认后应用。重放报告 SHA-256 `e24927aff2230bb28f6a0664c1bbe69b79f70ec2079def035e03c4e4334ced6b`。[浏览器重放](../model/reports/ar-reference-geometry-confirmation-20261128-v1/replay.json)
- 贴合：甲根固定校准、独立长横轴投影、宽度与长度解耦、逐指 180° 翻转与撤销。
- 渲染：MediaPipe Hands 21 关键点 + 4 传感器朝向；`NailGeometry` 支持透视剪切与侧转。
- 材质：甲根颜色保护与放大侧缘保护为生产默认；`NEXT_PUBLIC_AR_ROOT_COLOR_PROTECTION=off` 可构建回退。
- 手势候选：M1 甲板朝向先验、M2 ROI 丢手兜底与双手按钮、M3 关键帧 Stage-A 分割融合，均默认关闭；M4 工程门已冻结，物理验收待用户采集。
- 限制：真人实拍、四类移动真机、多机型性能与长会话验收未完成。

### 4.6 `/nail-analysis` 个性化分析推荐

状态：待验证。

- 输入：五指清晰手背照片，复用上传校验。
- 计算：甲面候选、手型/甲床比例、肤色 ITA° 与底调、指甲健康启发式、场景问卷规则推荐。
- 输出：甲型/长度/色系/理由/置信度；可跳转 `/editor?preset=` 预选套装。
- 限制：真实照片与真机验收待补；健康观察不构成医疗诊断。

### 4.7 消费者端独立设计预览

状态：待验证（独立预览）。

- 入口：`node scripts/serve-consumer-design.mjs`，`http://127.0.0.1:4318`。
- 范围：`design/consumer-v1/` 原型，不注册正式路由；新拟态品牌适配、动效、可访问性与本地数据隔离已验证。
- 限制：摄像头、真实生成、账号、跨设备同步与公开社区未接入；Android/iOS 真机与原生分享待验。

### 4.8 正式站新设计系统

状态：已完成。

- 品牌：米白/墨/珊瑚令牌，双光源新拟态阴影，`src/app/globals.css`。
- 导航：桌面顶部 5 项 + 2 圆形图标；移动底部 5 项；`aria-current` 支持。
- 基元：`src/components/ui/primitives.tsx`、`AppDialog`、`ConfirmDialog`、`StatusRegion`、`UploadTrigger`。
- 字体：`public/fonts/jiaru-editorial-serif.woff2`，OFL 子集。
- 限制：视觉评审与真机验收仍待执行。

## 5. HTTP API 契约

所有生产API先执行§4.1入口检查；写请求须携带与固定公开地址完全匹配的Origin。正文在JSON解析前按实际UTF-8字节限量读取：认证/偏好16KiB、资料512KiB、生图9,016,384字节、识别/抠图8MiB。读取入口独立于生图日预算，最多8个并发、每来源与接口每分钟60次、全局每分钟300次；超限413、读取超时/中断408、长度不符400、不支持的编码/类型415、读取限流429。路由正文读取超时30秒；Next预缓冲10MiB、Nginx12MiB，代理30秒为相邻读取的空闲间隔。隔离直连4路持续33秒上传在框架预缓冲后进入路由，路由计时尚未开始覆盖该段。当前Nginx模板在全部路径启用上传容量门：每来源8槽、全站32槽、超限429，正文由代理收完再转Next，槽持续到响应结束；HTTP/1.x无正文的GET/HEAD/OPTIONS豁免，其他协议保守计数。持续有数据的慢连接仍可占槽；NAT/CDN共享来源、长任务、临时文件及目标容量须按[部署说明](security-deployment.md)整链验收，当前模板维持HTTP/1.x。

### 5.1 `POST /api/generate-ai`

- 请求字段：`prompt` 1–520；可选 `image` Data URI、`ratio` 8 档、`size` 1K–4K。
- 响应：`{"imageUrl":"https://..."}`；错误统一 `{"error":"..."}`。
- 状态码：400/401/408/413/415/429/500/502/503/504，入口错误另见§4.1。
- 配额：登录 20/日、游客 5/日、全局 200/日、并发 3；`AI_QUOTA_*` 可覆盖。
- 身份：`requireUserWithRenewal`识别登录用户；游客按可信来源计数。参数通过后同步预留日额度与并发，返回响应写回已轮换会话Cookie；读取限额独立计数。
- 未实现：内容审核记录、幂等、持久化与计费统计。

### 5.2 `POST /api/generate-seedream`

- 请求字段：`prompt` 1–300；`model` pro/lite；可选 `image`、`ratio`、`size`。
- 响应：`{"imageUrl":"https://..."}`；Ark URL 24 小时过期。
- 状态码与错误映射同 §5.1，另含 Ark 顶层 `error{code,message}`。
- 配置：`VOLCENGINE_ARK_API_KEY`、`ARK_SEEDREAM_PRO_MODEL`、`ARK_SEEDREAM_LITE_MODEL`、`ARK_BASE_URL`、`ARK_IMAGE_WATERMARK`。
- 限制：浏览器视觉呈现待确认；内容审核与计费未实现。

### 5.3 `GET/PATCH /api/me`

- GET：`{"user":{user,identities,consent}}`。
- PATCH：`nickname`、`bio`、`contact`、`contactType`、`avatar`、`ageGroup`；字段校验与审计记录见 `src/lib/profile/profile.ts`。
- 正文：512KiB，保留现有压缩头像规格；正文错误与字段错误响应仍写回已续期Cookie。
- 交互：`/account` 查看态/编辑态、头像压缩、保存取消、成功失败反馈。
- 限制：未接入对象存储与跨设备同步。

### 5.4 `GET/POST /api/nail-matte`

- 配置：`VLM_MATTE_URL`、`VLM_MATTE_TOKEN`；`NAIL_CANDIDATE_URL`/`NAIL_CANDIDATE_TOKEN` 优先。
- GET：`{"enabled","ready","busy","backend"}`。
- POST：`image` Data URI、`task`、`query`、`boxes`；请求体≤8MiB。
- 响应：`instances[]`、`omittedInstances`、`model`、`quant`、`elapsedMs`。
- 错误：503 disabled/busy/auth、504 timeout、502 upstream、400/413/429。
- 安全：白名单重建请求体，不透传 `imagePath`；仅回环部署。WeVis服务在RGB转换前检查PNG/JPEG/WebP、长边≤4096与总像素≤4096²，强制拒绝解压炸弹；入口保留两个执行/等待槽，工作真正结束后释放。
- 当前状态：路由级 5/5；UI 自动流程已接入，默认关闭。

### 5.5 `GET/POST /api/nail-detect-ark` 与 `/api/nail-matte-cloud`

- 方舟后端：`ARK_VISION_MODEL` + `VOLCENGINE_ARK_API_KEY`；POST `{image,width,height}`，响应 `{ok,boxes,model,elapsedMs}`。
- 云端自托管 matte：与 `/api/nail-matte` 同构，转发 `NAIL_CLOUD_MATTE_URL`/`TOKEN`。
- 共享：一次性隐私确认、会话级模式、固定低置信候选、错误脱敏。
- 限制：真实端到端待用户配置后实测。

### 5.6 短信认证与本机联调

- `POST /api/auth/request-code`：提交手机号与图形验证码；HTTP仅发送真实短信，成功返回`{sent:true}`。各环境均无验证码响应或验证码日志；未配置服务返回脱敏503。
- 配置：阿里云RPC签名发送，固定HTTPS端点；`SMS_PROVIDER=aliyun`、`SMS_ACCESS_KEY_ID`、`SMS_ACCESS_KEY_SECRET`、`SMS_SIGN_NAME`、`SMS_TEMPLATE_CODE`。默认10秒超时、拒绝重定向、无自动重发；发送前同步预留计数，失败仍保留冷却和日计数。
- 本机联调：显式启用`JIARU_DEV_SMS=1`并指定隔离的`.local-dev/auth/user.db`，通过`scripts/issue-dev-auth-code.ts`仅向操作者终端发码；拒绝生产环境、真实数据目录与链接路径。
- 页面响应：登录及账号相关认证调用统一兼容代理HTML和非法JSON错误；保留有效JSON业务提示，非JSON或非对象2xx显示重试提示，验证码400刷新、发码冷却、登录与微信整页跳转保持原流程。真实Nginx认证及容量限流均已观察到HTML 429；认证接口共享频率与目标多人使用验收见[部署说明](security-deployment.md)。
- 发布用户库：升级沿用同一持久绝对`JIARU_DB_PATH`和有效JWT密钥；`scripts/check-deployment-database.mjs`独立核对现有库、已提交WAL内容与逐表摘要，显式备份后在临时副本核验恢复。应用默认路径与启动合同保持现值，发布者须实际执行[部署手册](security-deployment.md)的预检和最终停写备份。SQLite只读SQL仍可能更新内部SHM文件；备份含敏感数据，须使用受限目录并预留核对耗时与副本空间。
- 当前证据：短信mock/契约检查与隔离生产HTTP验收通过；真实收码、注册/重复登录、微信补绑仍待受控手机号与供应商配置验收。

## 6. 浏览器端美甲纹理识别接口

### 6.1 对外入口

```ts
async function recognizeNailTexturesInWorker(
  source: ImagePixels,
  options?: RecognizeNailTexturesOptions
): Promise<NailTextureRecognitionResult>

async function recognizeNailTextures(
  source: ImagePixels,
  options?: RecognizeNailTexturesOptions
): Promise<NailTextureRecognitionResult>
```

- `ImagePixels`：`{width,height,data}`。
- 主要选项：`preferModel`、`manifestUrl`、`maxCandidates`、`workerTimeoutMs`、`includeLowConfidenceCandidates`、`debugOutputs`、`signal`。
- 返回：`candidates[]`、`backend`、`elapsedMs`、`modelVersion`、`warnings`。
- 候选来源：`model`、`mediapipe`、`partial-closeup`、`saliency`、`manual`、`vlm-matte`、`cloud-ark`、`cloud-matte`。
- `mask`：二值几何 + 可选软边 `alpha` + 独立 `coverageAlpha`。
- M3 粗分割内部入口：`runStageACoarse()`，仅 Stage A，供 AR 关键帧融合使用。

### 6.2 运行策略

1. Worker 默认 `preferModel=true`；直接调用需显式开启。
2. 后端按 manifest `backendPreferences`，当前生产仅 `wasm`。
3. 模型失败进入 fallback，规则候选固定低置信并隐藏于正式 UI。
4. MediaPipe/局部近景/人工候选使用透明椭圆或矩形裁剪。
5. 候选确认后 `NailAssignment[]` 返回，`ImageBitmap` 所有权转移给页面。
6. 生产 manifest 为 `nail-texture-seg-geometry64-browser-aa4-v2`，`deployed`；发布登记与切换由 `register-model-release.ts`/`switch-model-release.ts` 管理。

### 6.3 Worker 消息契约

```ts
interface RecognizeNailTextureRequest {
  id: string;
  imageBitmap: ImageBitmap;
  maxCandidates: number;
  workerTimeoutMs?: number;
  includeLowConfidenceCandidates?: boolean;
  preferModel: boolean;
  manifestUrl?: string;
}

interface RecognizeNailTextureResponse {
  id: string;
  candidates: NailTextureCandidate[];
  backend: "model" | "fallback";
  elapsedMs: number;
  warnings: string[];
  modelVersion?: string;
  modelInfo?: NailTextureModelInfo;
}
```

调用方须处理异常、`warnings`、超时与资源释放；取消以 `AbortError` 拒绝且不执行 fallback。

### 6.4 纹理提取接口

```ts
extractTexture(imageUrl, { x, y, w, h }): Promise<ImageBitmap>
clampTextureSize(bitmap, maxSize?): Promise<ImageBitmap>
disposeTexture(bitmap): void
disposeAllTextures(bitmaps): void
```

- 普通裁剪最大边默认 256；自动路径支持 mask、羽化、反光修复与诊断。
- `referenceIsDirected` 控制方向推断；人工 180° 翻转可撤销。
- 4×4 覆盖率与放大侧缘保护为当前默认；甲根颜色保护已接入生产渲染。
- 限制：真实相机逐指画质与长会话仍待验收。

## 7. 模型产物契约

- manifest：`public/models/nail-texture-seg/manifest.json`。
- 当前版本：`nail-texture-seg-geometry64-browser-aa4-v2`，`deploymentStatus=deployed`，`backendPreferences=["wasm"]`。
- Stage A：`geometry64-browser-v1-stage-a-512-fp32.onnx`，11,538,755 字节，SHA `0a6b842e…b4e78`。
- Stage B：`geometry64-browser-v1-stage-b-radius-presence-fp32.onnx`，1,495,223 字节，SHA `e63d50f0…97ef`。
- `stage2.mode="radial-refine"`：2048 角×129 径向，`presenceThreshold=0`，`nmsIoUThreshold=0.7`。
- `edgeRefinement`：`radial-coverage-v1`，`samples=4`。
- `scoreThreshold=0.35`，模型版本级阈值，正式阈值仍须新来源校准。
- 发布要求：manifest 校验、文件存在、张量契约一致、fixture/真实图片/浏览器/性能门、版本与回滚记录。
- 商用完成门：同一 `releaseIdentity` 全部当前门 `ok=true` 且 `decision=complete` 前保持 HOLD。

## 8. 数据集与训练接口

### 8.1 数据集契约

- 当前开发范围：真值 v5/范围 v3，100 名义图/634 甲；稳定身份和来源分组由冻结计划链核验。
- 来源：E:\AI Project\Codex\JiaRu_image\真实素材\美甲图片素材，已获商业使用授权。
- 角色与血缘：train/val/test/holdout 及父血缘按当前冻结计划分别审计；已消费或受保护的验证、测试、留出记录及派生物不回流训练。
- 当前缺口：新来源隔离校准集及全新正、负发布留出尚待建立。
- 当前范围证据：[634 甲范围核验](../model/reports/native-roster-634-gap-20261130-v1/receipt.json)。


### 8.2 训练主流程

冻结输入、真值与角色清单
  -> 核验图片身份、来源组、完整标注与训练资格
  -> 按预注册计划训练并保存原始输出
  -> 独立重建质量指标并核对预算与角色隔离
  -> 导出并验证浏览器与设备运行时
  -> 进入同一发布身份的审计与回滚门

训练与审计工具按当前计划选择；正式候选必须使用新来源隔离校准与全新正、负发布留出。

### 8.3 当前研发状态

- 开发质量：现行严格五折结果为 397/634，低于 539/634 门。
- 当前候选：自动候选保持 364/516；侧缘 8px 真值辅助上限对照为 398/516（基线净增 34），但平均 Boundary IoU 增益 0.01118，甲外透明度增加 111,988 单位，质量门未通过，不晋升为模型候选。[冻结上限报告](../model/reports/native-ends-side-priority-oracle-20261202-v2/report.json)，SHA-256 `c79976350fd89cebdc9b09c7eef7684ba6ae3e7efdaebc6bb735beafcf6bb999`。尚无批准发布候选，商用完成门保持 PRODUCT HOLD。
- 数据资格：当前训练资格按现行真值、来源组与角色索引判定；正式校准集及全新正、负发布留出仍待建立。
- 下一步：按[当前Goal](nail-texture-current-goal.md)冻结端点与侧缘联合监督配对计划；只读预检须覆盖零推理可达性、完整逐甲分母、训练资格与预算，通过后才启动配对训练。已结项实验明细见[历史归档](archive/whitepaper-experiment-history.md)和当日日志。

## 9. 验证与质量门

基础工程门：

```powershell
npm.cmd run lint
npm.cmd run test
npm.cmd run audit:encoding
npm.cmd run build
```

- `lint`：0 problems。
- `test` 与 `build`：串行执行；含 Python 子进程时先置 Python313 于 PATH 首位。
- 2026-12-02安全修复隔离快照：专项127项、浏览器27项及隐私网络3项、生产HTTP10项通过；ArView统一2000ms回退快照`b3d7821a…`的双类型检查/lint/build与27项补验均通过。部署保护另新增18项通过（用户库11、Nginx模板/分类7），新增文件纳入整体测试类型检查且退出0；Windows回环Nginx运行11组、49条业务断言通过（含准备清理共55条），转换及结果经独立复核，目标Linux/真实上游容量继续待验。认证页面错误兼容另经10项单元、11项隔离浏览器及双类型/定向lint/build验收通过，保留JSON业务提示、验证码刷新、冷却与导航。隐私3项历史记录另见1次本地ONNX分块请求取消，阶段缺记录、原因待查；单项补诊断1/1通过，完整分块加载后跳过终止Worker的时序已记录，未复现旧取消。页面异常、HTTP资源错误及隐私合同断言均通过。全量1718项原记录为1691通过、26失败、1跳过；23项环境失败经61项定向复验闭合，剩余1项AR开关契约及2项既有`applyPlacementAdjust`失败。编码审计另有1处历史oneoff脚本失败；有界上传/图片资源实测及完整证据见[当日日志](../dev-log/2026-12-02.md)。
- 纹理识别与发布另按范围执行 `scripts/verify-*.ts` 与 `audit-nail-texture-local-inference-completion.ts`。
- 移动真机验收从 `/device-benchmark` 20 次同会话样本开始；内存来自 Profiler/Instruments，完整流程见 `docs/mobile-device-acceptance-runbook.md`。
- 2026-11-30 完成度审计复核为18门通过6项，`releaseIdentity=null`，`decision=hold`。[发布审计](../model/reports/nail-texture-release-audit-20261130-v1.json)

## 10. 隐私、安全与资源管理

- `/editor`、`/ar-tryon`、`/nail-analysis` 默认浏览器本地处理。
- AI生图点击生成后发送描述与可选参考图至Agnes或火山方舟；可选云识别和本机抠图按独立入口及隐私确认发送当前图片。隔离浏览器已验证方舟、云自托管和本机抠图的未确认/取消0上传，确认后只向约定入口发送当前图及对应参数，改进计划保持关闭。第三方保留和使用规则以实际服务条款为准。
- 产品改进计划的偏好只控制改进目的的数据收集；关闭后主动生图及云端识别仍按各入口说明工作。默认偏好保持现值。
- `AGNES_API_KEY`、`VOLCENGINE_ARK_API_KEY` 只存服务端环境变量，文档与源码不记录真实密钥。
- `ImageBitmap`、对象 URL、MediaStream、Worker 与动画帧须在卸载或取消时释放。
- 模型权重、数据集、训练输出与可重建报告留在本地，由 `.gitignore` 隔离。
- 账户会话、Origin校验、可信代理、请求体读取限额、IP限流及生图预算熔断已实现；内存额度仅用于单实例，进程重启前须核对供应商当天用量并设置剩余额度。内容安全、持久化计费审计和多实例共享额度待实现。
- CSP处于`Content-Security-Policy-Report-Only`观察模式，保留WASM/Worker/blob/data/外部HTTPS图片与开发HMR；强制策略须经业务资源回归后另行启用。开发来源改为精确主机与Origin。
- 历史日志凭据已从当前工作树移除，新增`audit:secrets`与生产配置检查；旧密钥吊销、费用核查、Git历史处置及线上部署验证仍待完成。锁文件完整依赖审计0项，运行实例升级待部署。
- `/privacy`已补齐生图、云端识别、本地保留与账户口径；法律合规审核待外部。

## 11. 已知限制与下一阶段

### 11.1 阻塞项

- **模型质量**：自动候选维持 364/516，严格研发门尚未达标；详见§8.3。
- **AR 试戴**：参考图的自动甲尖定向与逐指映射需复核无可用 WebGL 的场景；165.jpg 在该环境中触发方向复核。真人实拍、四类移动真机、多机型性能与长会话验收未完成。
- **生产与发布**：浏览器业务已发布，商用完成门 HOLD。
- **来源与留出**：独立 val≥30、全新正负留出、真机与 Beta 验收待建立。
- **历史重放可用性**：部分冻结报告依赖的脚本在工作区缺失；相关结论完整重放前需先恢复绑定脚本或按批准流程处置。明细见[12月2日日志](../dev-log/2026-12-02.md)。

### 11.2 未完成或占位能力

1. 真实灵感图库与内容后台；
2. 真实短信投递与完整账号回归、生产部署验收及账户一致性治理；
3. 订单、门店、预约、支付等业务后端；
4. 正式 3D 指甲网格与物理材质试戴；
5. AI生图供应商抽象、任务队列、持久化计费与跨实例共享配额；
6. 模型监控、线上质量回流与自动回滚闭环；
7. 编辑器成品共享与服务端持久项目协议。

### 11.3 外网演示与内网穿透已知限制

- `/ar-demo`仅在非生产环境提供本机Python demo桥接，生产返回404；正式试戴入口为`/ar-tryon`。
- 摄像头在有效 TLS 隧道域名下可用。
- 识别依赖 WASM；WebGPU 未启用。
- AI 生图依赖外部 API 可达性。
- 开发隧道域名变化后须显式更新精确`JIARU_DEV_HOSTS`及`JIARU_ALLOWED_ORIGINS`；生产仅允许固定HTTPS公开地址。稳定性与资源一致性详见当日日志与运行手册。

## 12. 新模块对接登记模板

```md
### 模块名称

- 状态：已完成 / 待验证 / 进行中 / 占位 / 未完成 / 阻塞
- 入口：
- 输入：
- 输出：
- 错误与降级：
- 配置与限制：
- 当前证据：
```

## 13. 版本与变更记录

版本顺延与当日变更记录规则见 `AGENTS.md`§3.2。具体变更查 `dev-log/YYYY-MM-DD.md`；历史实验、变更与数据契约执行史查 `docs/archive/` 对应归档。
