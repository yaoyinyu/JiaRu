# 甲如（JiaRu）技术白皮书

> 文档版本：v1.2.666
> 基线日期：2026-12-05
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
| 自动深色模式 | 全站、头部外观按钮、手机账户页 | 已实现 | 默认跟随设备，支持手动浅/深及持久化；当前证据与真机待验范围见§4.8 |
| 登录与账号原型 | `/login`、`/account`、`/api/auth/*`、`/api/me` | 进行中 | 手机号/微信身份、JWT+SQLite、配额与限流已具备；阿里云短信发送已实现，真实投递、生产部署与账户一致性治理待验 |
| 灵感图库 | `/gallery` | 已实现 | 6 张 Seedream 素材本地落盘；双库关联删除、持久撤销与故障重试已接入，8项隔离浏览器回归通过 |
| 图片试色编辑器 | `/editor` | 进行中 | 甲面框+纹理套装贴合、对象面板、会话草稿、原尺寸导出可用；hover 细节与真机体验待复核 |
| AI 美甲生图 | `/ai-generate`、`POST /api/generate-ai` | 已完成 | Agnes 2.5 Flash 主链路验收通过；身份与配额保护已接入 |
| AI 生图（Seedream） | `/ai-generate`、`POST /api/generate-seedream` | 待验证 | pro/lite 服务端与脚本端到端通过；浏览器视觉确认待用户复核 |
| AR 纯色试戴 | `/ar-tryon` | 待验证 | 单手关键点、朝向、甲面几何与校准可用；默认关闭的手势候选新增匿名粗遮罩纯色预览；多设备真机验收未完成 |
| AR 纹理试戴 | `/ar-tryon` | 待验证 | 纹理提取、甲根保护、逐指校准与复核流可用；真人实拍与多机型验收未完成 |
| 独立 AR 演示 | `/ar-demo` | 仅开发 | 本机 Python demo iframe 桥接；生产构建返回404 |
| 个性化分析推荐 | `/nail-analysis` | 待验证 | 纯本地规则引擎可用；真实照片与真机验收待补 |
| 美甲纹理自动识别 | `/ar-tryon`、`/editor`、`/nail-analysis` | 已发布（商用 HOLD） | 生产模型 `nail-texture-seg-geometry64-browser-aa4-v2`，WASM 单后端；最新审计 decision=hold，业务发布门尚未全部通过 |
| 传统算法降级 | `recognizeNailTexturesWithFallback()` | 已实现 | 模型失败或 manifest 回退时进入辅助定位与人工确认 |
| 本机自研业务候选 | `/api/nail-matte`、`model/training/serve-nail-candidate.py` | 已验证 | Python/GPU 对照通道可用，浏览器业务已发布，本机通道保留对照与回退 |
| 本机精细抠图 | `NailArtPicker`、`POST /api/nail-matte` | 已实现 | WeVisOne-VL 辅助抠图可用，默认关闭，用户主动触发 |
| 合成/烟雾模型 | `/models/nail-texture-seg-smoke/` | 占位 | 仅工程链路验证 |
| 正式纹理模型 | `public/models/nail-texture-seg/manifest.json` | 业务已发布 / 商用 HOLD | `deploymentStatus=deployed`；商用完成门未闭合 |
| 纹理边缘覆盖率抗锯齿 | `edge-refine.ts`、`extract-mask-texture.ts` | 已接入 | 4×4 覆盖率与侧缘保护为当前默认；真机与未见来源待验 |
| 数据集治理 | 真值、范围与角色审计 | 进行中 | 现行 v5/v3 开发范围 100 名义图/634 甲；来源隔离发布数据待建立 |
| 正式校准与发布留出 | 来源隔离验证与留出清单 | 待建立 | 新来源校准集及全新正、负发布留出尚待建立 |
| 移动真机基准与证据门 | `/device-benchmark` | 工程门已完成 | 报告与身份绑定机制可用；四类真机样本未采集 |
| 训练/评估/导出 | 当前训练与评估流程 | 进行中 | 第166次相对坐标配对完整训练及评分质量门失败，独立审计与零模型诊断在途。正式开发397/634；现值与消费见§8.3。 |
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
- 参考图识别：浏览器模型优先，失败后 MediaPipe/局部近景/人工添加级联；云端模式为可选辅助通道。
- 实时识别与限制：默认Hands单手21点及整手朝向门控保持；复杂手势候选默认关闭。已按稳定手绑定隔离朝向、显隐、几何、材质任务与校准，两后端支持会话内1/2手配置与旧会话拒绝。候选逐甲结合甲板朝向与当前像素遮罩，明确背向甲面保持拒贴，掌面回蜷可逐甲显示；真实召回与轮廓质量待验。当前接入及剩余范围见[复杂手势与双手漏贴分析](ar-gesture-recognition-analysis.md)。
- 匿名甲面候选：无手部关键点且该源帧没有待关联指位时，最多10枚Stage-A甲面可按两帧源像素遮罩相交、双向唯一匹配建立局部编号并显示统一纯色；重叠/分裂/合并歧义逐目标重建历史，预测范围相撞时同时拒贴。五指颜色须完全一致，逐指纹理及校准等待可靠归属；分数0.35、缩放0.75–1.33、长轴旋转25°、位移最大遮罩边长0.75倍和原证据150ms保持，`NEXT_PUBLIC_AR_SEG_FUSION`默认关闭。Stage-A长轴以180°为周期，匿名预测已修正跨±90°的角度跳变。持杯图12源像素水平往返8秒，同一冻结输入244次提交完整重建后，完整十甲跟踪帧67/182→116/182、部分帧64→15、零提交帧51保持；全308次事件有75次单目标恢复及8次原可见目标被相撞保护拒贴，均保留。新版独立浏览器窗116/182帧十甲、8帧部分、58帧零提交，接受/提交超龄及页面/资源错误0。382项相关测试、双类型、相关ESLint和默认/候选构建通过。[源码与回放绑定](../.tmp/ar-anonymous-axis-20261205-v1/summary-v1.json) SHA-256 `0b4794b483d226ce390d7c7ad65289b87b64f540dd9aea4c8a784637f7567e08`。生成运动、匿名编号及短窗均保留开发诊断口径，真人动作与正式性能待验。
- 甲缘现值：六图中握拳图1.jpg的五甲可继承规范索引v5已合格标注，其余五图在该索引无匹配参考。原RAW二值mask哈希重建通过；541×720源视频像素的一对一评分中，连续轮廓IoU为0.8763–0.9097，2源像素Boundary IoU为0.1406–0.3568，外溢占预测7.22%–11.09%。固定参数的原图颜色引导细化已结项关闭：五甲外溢像素合计1276→687、漏贴144→99，五枚IoU及Boundary IoU均提高，但第1甲漏贴20→30；桌面Node五甲细化与轮廓构建p95 19.01ms，超过预注册10ms门。该候选始终留在隔离脚本，业务轮廓保持原值。本轮单次Stage-A捕获的源RGBA可逐字节重建实际模型输入，候选数量、几何与分数一致；原回包未保存完整mask字节，基线mask按原业务解码器从冻结RAW重建。现有Stage-B仍采用每甲[1,5,2048,129]输入，五甲条带26,419,200字节；零新增模型推理的宿主探针仅条带构建55.73–57.76ms，浏览器与真实模型成本另待验。独立轻量甲缘路线的现值见下项，原角色、阈值及150ms保持。[细化结项与成本绑定](../.tmp/ar-edge-guided-20261205-v1/summary-v1.json) SHA-256 `2152352d78bd685e8cc535bccfbb318986fbd3d4ffc7b771450c26f50cf926ee`。
- 轻量甲缘候选：当前第164次四类像素误差等权配方已完成并因质量门失败关闭，业务未接入。保持298参数、同候选RGB/颜色差/粗边距离与双头接口。完整RAW诊断确认原漏贴22,898像素训练后概率最高约0.024；464个漏贴候选的主种子通道参数梯度均为0，但其他分支梯度存在。第163次改用负区间斜率0.1后，初始504候选两头字节保持、464个通道梯度恢复；五折5120更新后较原控制均值−0.000337、p=0.7577、正确补贴0，无增益后关闭。第164次四类误差等权，平均Boundary IoU 0.09693、严格0/503、漏贴154,789、外溢272,985；较163同配方控制均值-0.196210、23改善/480回退/0持平、双侧p=1.448e-81，最大单甲基线回退0.55901。正确补贴20,989像素，误加背景257,381，误删真甲152,880；未分配候选637像素，真甲拒识0枚。 两次各5120更新、均完整503甲留折验收；163/164均关闭。最新非零CPU/WASM全部504候选两头最大差2.98e-8/1.84e-7、解码与拒识零差，桌面最重十甲p95 18.66ms通过20ms门；实权重浏览器、实际相机与真机另验。原角色、阈值、150ms及全部旧消费保留。[完整结项](../.tmp/ar-balanced-train-20261205-v1/summary-v1.json) SHA-256 `4731d6a5a64c11b32490d83ef9a614e7ce513ed363cbc9577e2e86c4cee734ae`；[梯度复验](../.tmp/ar-context-gradient-20261205-v1/replay-v1.json)。
- 空间卷积AR接口：`assembleArRefinementMask()`新增显式`core`输出布局，支持三层有效卷积仅输出ROI核心的单mask头；默认`padded`布局保持。首个控制因输出布局失配被拒收，修复后继承该RAW、仅续接剩余503输入。953参数非零控制在504个AR720候选上的CPU/WASM最大logit差2.3842e-7，完整源图解码零像素差；最重十甲含整帧规划、RGBA打包、WASM和解码的20次测量p95 19.865ms，通过20ms门，预算余量0.135ms。该结果为未训练控制，学得权重、实际相机和真机继续待验。新增1218次控制前向，训练/反向/原图解码0。[全量只读核验](../.tmp/ar-spatial-runtime-20261205-v2/audit.json) SHA-256 `752551ddf4f0c07b3f43eafca096ca06f880137d0c41a7308806fc54af52ef7f`。
- 相对坐标AR接口：`packArRefinementTile()`新增显式六通道选项，保留RGB/同候选粗mask，并按完整粗mask重心及调用方冻结ROI边长生成u/v；逐块共用同一中心与尺度，画外外围保留坐标，零坐标对照独立支持。中心统计并入必需验证扫描，RGB归一化使用精确float32表。全部504个AR720输入的Python/Node/实际Chrome字节一致，旧四通道字节保持；原1097参数非零图与原图训练控制模型SHA相同，CPU/WASM最大差2.3842e-7，完整源图解码零像素差。三版最重十甲含整帧规划、打包、WASM与解码的p95分别24.50/48.595/41.440ms，均超20ms，本路线实时成本准入失败，候选保持关闭；后两版继承原504项RAW，仅新增成本预算。总新增1638未训练控制前向，反向/更新/原图解码0。55项相关测试、双类型和定向ESLint通过；本轮未执行生产构建。[当前输入核验](../.tmp/ar-relative-input-20261205-v3/report.json) SHA-256 `b55e24ee6bbfd9a72a3764de4fbf1692bdcfedb254a4cf976a9ee002b73bbc5c`；[完整成本及解码复验](../.tmp/ar-relative-runtime-20261205-v3/audit.json) SHA-256 `fa410099577f176d2f9738fb294d76f8f2df8e0923591f4f6289e78aa8596992`。学习质量、真实相机与真机继续待验。
- 参考图复核：仅凭手部关键点补出且没有遮罩的纹理，默认跳过。复核时勾选对应手指才能随本批应用；跳过时保留该指已有纹理。165.jpg 在软件 WebGL 可用的 Chromium 中完成两次独立上传，四枚模型纹理的方向和指位均正确，拇指补位仅在单独确认后应用。重放报告 SHA-256 `e24927aff2230bb28f6a0664c1bbe69b79f70ec2079def035e03c4e4334ced6b`。[浏览器重放](../model/reports/ar-reference-geometry-confirmation-20261128-v1/replay.json)
- 匿名遮罩相交：已修复像素中心采样漏掉细小真实交集的问题，现按源图实际面积判断；仅接触边缘保持分离，同网格走直接索引。独立2000对遮罩、双向4000次检查通过；交叉候选同时暂停且无关甲面继续，两帧细小交集可保留编号。原88次接受及342次决策完整重建，Node/Chrome的目标编号、历史、范围和显示全部保持；测量窗仍为116/182帧完整十甲、8帧部分、58帧零提交。Chrome十轮配对的十甲关联p95 0.6→0.8ms、最大2ms；仅计关联宿主成本。384项AR、双类型及定向ESLint通过，原首轮5项并行材质校准测试失败保留，相关夹具修复后完整复跑通过。本轮模型/训练/图片解码新增0，未执行生产构建；默认候选开关及150ms保持。[源码与完整回放](../.tmp/ar-mask-overlap-20261205-v1/summary-v1.json) SHA-256 `759d24fa323bc7181bc01071dfb51b452401d5b9b77ec62e3132e1fa00690017`。真人动作、甲缘质量及整页/真机性能继续待验。
- 遮罩空窗现值：同一冻结生成运动窗的182帧中，58帧零提交，56帧的全部决策均已过期，另2帧曾缺少两帧历史。完整90请求/89回包/1末尾在途、88接受和342决策保持；其中2个回包为9候选，其余87个为10候选。测量窗61个完整连续周期，采集至观测回包均值112.69ms，模型推理82.66ms、前处理8.50ms、解码11.40ms；观测回包至下次采集均值16.38ms。固定已观测处理时长、仅将空闲等待置零的时间下界仍在61/61周期出现正空档，均值75.34ms；该值用于路线判断，未移动原mask或伪造新鲜证据。采集探针含整图读回，回包探针含全mask序列化，各耗时保留该插桩回放口径。当前优先降低分割实际处理耗时，150ms及质量门保持。[零模型时间线重放](../.tmp/ar-anonymous-gap-timeline-20261205-v3/report.json) SHA-256 `2b44bf3550a866474c90885d1dcbfe4b3d5209155ada9ec9b583de2bd9d581fa`，run/verify字节一致；模型/训练/图片解码新增0。
- 贴合：甲根固定校准、独立长横轴投影、宽度与长度解耦、逐指 180° 翻转与撤销。
- 渲染：默认 MediaPipe Hands 21 关键点 + 4 传感器朝向；`NailGeometry` 支持透视剪切与侧转。`NEXT_PUBLIC_AR_WORKER_CANDIDATE=1` 隔离启用跟踪、环境光和材质 Worker 候选；新纹理异步合成完整保护层后按当前几何显示，迟到结果关闭。材质故障回退主线程时，先提交本帧跟踪，再轮转重建上一帧排队的最多一指材质；本帧回包后同步绘制，再进入下一帧。丢手、离屏和结束会话时清理相应待建任务。尺寸/光照重建间隔 2 秒，纹理变更最小间隔 100ms。扩容时保留同签名已提交材质，待新层完成后替换；按实际图源尺寸绘制，旧槽回包继续拒绝并释放。
- 当前性能证据：PA2373 的纹理应用后掉速有视口混杂：相机完全离屏时24.79次/秒，仅恢复滚动位置即回到28.72次/秒，同一会话继续运行。固定预览可见的初始预算修复构建通过10分钟长跑，唯一贴图28.75次/秒、完整五指28.71次/秒，p95均45.2ms；同／异PNG切换和10个完整分钟均过门。并行回退构建的故障10分钟长跑经独立逐帧审计通过，完整五指28.44次/秒、p95 45.9ms，10个完整分钟28.12–28.62次/秒；迟到材质回包和跟踪故障回退短测通过，固定回放主要耗时在跟踪计算。1280×720 与 640×360 各三组 30 秒配对的平均吞吐为28.2556与28.3444次/秒，帧间隔 p95为45.6667与47.1667ms，跟踪计算 p95为42.4333与42.9000ms；低分辨率关键点 p95误差为12.141–30.257像素，未形成稳定收益，横屏固定回放基准维持1280×720。源码实际相机约束优先请求1920×1080，失败后请求1280×720，再降为无尺寸约束；实际供帧尺寸由设备协商。性能状态与分轮证据见[性能状态文档](ar-render-performance-status.md)。
- 材质：甲根颜色保护与放大侧缘保护为生产默认；`NEXT_PUBLIC_AR_ROOT_COLOR_PROTECTION=off` 可构建回退。
- 帧内分配：可见五指复用一份惰性关键点副本；5,419帧、全部可见组合的几何对照零差异。PA2373新旧各三组30秒固定回放均通过，完整五指均值28.40→28.70次/秒、间隔p95均值46.27→44.77ms；跟踪计算亦有波动，小幅吞吐差暂未单独归因。独立重算报告 SHA-256 `6fc4f5623b244f54076b0891d06ef4c319d69f3fd2375b794b1253417fc33daa`，详见实验归档旧§5.40。
- 离屏调度（Worker候选）：预览完全离屏时暂停帧快照、跟踪和材质更新，实际视频新帧维持后台保护心跳；恢复后丢弃旧在途结果和恢复前的排队帧。PA2373固定回放可见三窗为28.29／28.48／28.95次/秒、p95为45.6／45.9／45.2ms，两次30秒离屏均零快照／推理／绘制，媒体轨保持活动；停帧约5.30秒自动结束会话。短窗及竞态审计 SHA-256 `a95665b7559f8c16652333fd800c03ac554c2ce84a2a0763d77f20ec1065f972`，详见实验归档旧§5.41；r7十分钟固定回放已正常结束并完成独立逐帧重建：完整五指17,348帧、28.91次/秒，p95 44.4ms；十个完整分钟为28.68–29.18次/秒，均满足原门，同／异PNG切换、布局、身份和资源释放通过。长跑独立审计 SHA-256 `6f4e2641f263cd37a21c4fb5dad4dffe562a3ead119d4efe37f9e9c9c340de64`，详见实验归档旧§5.42；真人与多机型验收继续待补。
- 纯色性能：GPU Worker候选在纯色模式先提交已等待的下一跟踪帧，再同步绘制当前结果；单帧在途、结果身份、可见性与150ms时效保护保持。PA2373三组30秒完整五指28.64／28.25／28.79次/秒；十分钟固定回放17,138个完整五指帧、28.56次/秒，p95 45.4ms，十个完整分钟28.33–28.87次/秒均过原门。已就绪帧提交等待约1.94–2.01ms降到长跑均值0.172ms，2560组固定输入像素零差异、119项AR及隔离构建通过。离屏／恢复／重启、旧结果丢弃、材质故障与Hands回退、资源释放均已复验；材质、轮廓与逐层裁剪沿用原实现。长跑独立审计及只读重建SHA-256 `afdf7a216f73f57bd4fbf7a750b609d462f06e9548b1467a5422715c9624aa31`，详见实验归档旧§5.45–§5.46。
- 竖屏固定回放：PA2373 Edge模拟390×844 CSS视口、DPR 2.5；横屏素材裁切曾使五次绘制调用包含画布外指甲，原计数保留。使用原解码像素无损旋转并留边的720×1560素材后，纯色三窗27.96／27.91／27.02次/秒、p95 45.3／46.5／48.0ms；正常纹理27.95／28.55次/秒，材质故障回退28.75／28.28次/秒，全部已完成可见窗满足原门，5896帧的五枚绘制矩形全部位于画布内；两次30秒离屏零计算。首次正常材质会话首帧无回包并超时，退出1保留；仅补测该场景后通过，原始首帧超时继续保留；受控延迟已另行复现并修复初始化期间的停帧保护误停，见下项。该轮回放业务源码为r10，综合只读重建SHA-256 `881828bcad057f3e51f63b9d1f6020aa5dc3121b7d9aace8510b081a3679172f`，详见实验归档旧§5.47；当前证据覆盖固定回放和CSS布局。
- 启动保护：相机授权成功后启动5000ms停帧保护，识别模块加载期间由实际新视频帧维持活动；识别就绪后撤销初始化心跳，由跟踪结果接管。默认Hands显式初始化并保留15秒超时、取消和资源释放。受控6.5秒识别就绪延迟及权限等待均可启动，真实预览停帧／Hands推理停摆分别在5801.5／5806.3ms后关闭，初始化卡死15003.4ms释放相机。r11构建`6PUZG72b6UR4BvNH4Dyys`，123项AR、双类型检查、ESLint及隔离构建通过；竖屏纯色29.84／29.85／29.93次/秒，正常纹理27.95／27.92次/秒，故障回退28.31／27.22次/秒，完成窗口均过原门且五指绘制矩形完整。综合审计SHA-256 `0257b23e1a80ef2c2703b16e5087e5892817acd9d9f030c1c65097faed0200de`，详见实验归档旧§5.48。
- 真实相机输入：PA2373／Edge158在本次无手场景中，优先高清请求实际取得1920×1080；前摄三次独立15秒窗口为19.939／19.937／19.936帧/秒，720p两窗19.940／19.936帧/秒，exact30请求19.936帧/秒；后摄1080p为29.881帧/秒，设置报告均为30。通过克隆轨VideoFrame时间与实际预览分别计数，仅保存元数据。r11实际无手场景30秒Worker／Hands回退跟踪分别19.97／18.53次/秒，主线程≥50ms长任务0／34次；Hands由初始化故障回退进入。当前相机服务快照显示前摄自动曝光与帧周期均50ms、ISO5000、AE为FLASH_REQUIRED，省电关闭、温控状态0；驱动目标范围为[5,30]。1080p默认／原生无缩放ABBA四窗19.94–19.95帧/秒，均为自动曝光，未见模式切换收益。继续保持高清和自动曝光，亮处供帧复测待外部条件。五指绘制、真人运动及多机型仍待验。独立重建SHA-256 `d24c898b511b53a747c0d2c8fb45afc4a115de4cd8f0c84ba202c9a32785aa1b`，详见实验归档旧§5.49。
- Hands性能与离屏：默认Hands及Worker故障回退在完全离屏时停止识别、像素读回和绘制，由真实新视频帧维持停帧保护；恢复时拒绝离屏前结果并等待新源帧。同一画面只识别一次，避免视频停帧后旧结果续期。PA2373纯色两条路径各30秒离屏、透明纹理各15秒离屏均零计算；快速恢复旧结果零绘制，视频可见／离屏停帧和推理停摆均于5.04–5.98秒关闭相机，资源与无IntersectionObserver降级通过。可见纯色17.96–18.04次/秒、间隔p95 71.1–74.2ms，纹理16.03–16.86次/秒、p95 89.7–95.3ms，原≥27次/秒、p95≤50ms门未过。129项AR、双类型检查、ESLint及默认／Worker两个隔离构建通过，几何、绘制及Worker主跟踪函数保持。视频帧送帧与完成后任务调度均已结项并撤回，当前沿用原rAF。任务调度加入实际呈现帧准入后，完整五指均值18.10→18.75次/秒、间隔p95均值69.90→72.57ms，长尾未改善；真实相机无手场景18.58→19.94次/秒的局部收益单列。r13冻结基线已完成129项AR、双类型及ESLint；当前工作区并行手势修复已更新ArView和跟踪Worker，性能复验按对应构建另行绑定；同步读回成本已定位：默认Hands固定五指每帧readPixels均值34.90ms、占send 71.78%，CPU采样占墙钟60.83%，上传1.57ms；该调用包含等待此前GPU工作的时间。GPU Worker真实1920×1080自然相机场景在390×844固定布局完成十分钟，结果19.19次/秒、间隔p95 77.20ms，十分钟媒体轨持续活动，资源释放通过；有手回包和用户确认均单列，真人完整五指贴合仍待验。逐帧成本和后续动作见下项GPU跟踪成本；十分钟证据见实验归档旧§5.54，成本／长会话审计SHA-256分别为`15626905687e605efa01d0ee1ebce4cf053eb6daee60d0fd02428a6c2702c954`／`859133b0fbc0e1567b2a122d30e15d76ac3baab719d52bbd82a4b7861901b303`。综合审计SHA-256 `0ec57336827d4b44dee371512251b0a49e37e85453c280edcc0737367c3a2cef`，详见实验归档旧§5.53。独立审计SHA-256 `34bf5f5e762525f38204015aa46e7f1592004edfdff6f6ba54ee38cc8ce7ff74`，纹理补测审计SHA-256 `6cd7ad190a29d42b6e28d72fb3a5e40a28061a622d112d92a4b7cee38aaba4fd`，详见实验归档旧§5.52。
- GPU跟踪成本：r13真实I420 1920×1080输入的599个计时帧，readPixels均值32.85ms、占计算76.90%，上传0.90ms、传输／排队余量1.69ms；主要等待在SDK GPU计算及同步读回。默认本已请求并取得high-performance，追加同请求未产生配置干预，未采用。两完成固定五指窗均过原门，第三会话采集／清理超时保留；真人亮处完整五指测试脚本已就绪；用户暂时不方便，测试延后。审计SHA-256 `149147d3813fad172cdb12ce7587c9d1ee2b3c4cb9f2d8987f67317ca043e87b`／`f9bd3741825bda91bcb506849785d0edddc00cf57f1e44a52bbb7656e4fee3d2`，详见实验归档旧§5.55。
- GPU提交控制：每16次绘制追加flush在160组字节一致固定RGBA输入上全输出相同；有手计算均值改善2.56%、无手退化6.38%，未达预定保留条件，分支关闭。该实验未改业务／vendor源码，原r13证据保留；审计SHA-256 `72a212d846fcc1bf1eb24a0dab40ee10fb7cdcca2d2fd7b33643ffd0191e14ea`，完整失败与范围见实验归档旧§5.56。
- GPU输出读回：`NEXT_PUBLIC_AR_GPU_OUTPUT_BATCH=1`显式开启、默认关闭，配合Worker候选仅单手使用；四份末端转换直接输出统一纹理后一次读回，双手沿原路径，布局／读回异常报错。保留session／maxHands、150ms时效、旧结果拒绝、原几何／材质和故障回退。当前public字节96组关键点与左右手一致、32组资源计数稳定。最近手机正常纹理长跑对应冻结构建ATmvGDhIcAt5QK8_qq5wG：17,072个完整五指帧、28.4519次/秒、完成间隔p95 44.8ms，十个完整分钟均过门；一次437.4ms完整五指空档、5个未绘制回包及1个边界捕获缺失保留，期间输入和跟踪持续，具体材质失效触发待复现。独立审计SHA-256 `9eb3fb45297e111bb73bf1abb148c96c9a1710050ab131fd52f06a7322eb9594`。同构建CPU故障回退完整五指三窗26.6538／26.4451／27.4146次/秒，前两窗未过门；提前绘制、微任务及画布复用实验均撤回。
- 最新本地性能候选：r9默认校准归一与逐源帧CPU预算已接入本地业务，连续材质开关默认关闭。384项AR、主／测试双类型、Lint及同源双构建通过；隔离配对CPU切换空档中位数261.75→192.10ms、改善26.61%。32＋8组画布共251,658,240个RGBA字节零差异，9类失效、位图释放及22项稳定回归通过；原参考扩容就绪失败保留。新综合构建24/24配对短窗通过；四类十分钟完成1/4，固定运动正常材质30.2927次/秒、p95 46.9ms，十个完整分钟分别达标；最长空档136.1ms及3个未绘制回包保留。当前执行固定运动CPU故障回退长跑；增长正常短窗采集至绘制p95约增加1ms，待交错对照复核。速度、时效、身份、预算及释放门保持；现值、范围与唯一下一步见[性能状态](ar-render-performance-status.md)。
- 手势候选：M1甲板朝向、M2 ROI重找、双手和M3分割融合均默认关闭。已统一三轴尺度及逐关节旋转，纳入4/8/12/16/20真实指尖并实行跨手一对一关联；分割保留二值mask和源帧坐标，两后端共用单请求在途、预热后与手部跟踪并行的分割调度；回包后取下一实际新帧，沿用150ms证据时效、有限运动投影与真实mask裁剪，完整纹理UV保持。ROI在采集前冻结裁剪框、媒体时间、采集时间和尺寸，旧epoch/尺寸及超龄结果拒绝；双手丢失时按稳定身份轮换局部重找，每只手重试间隔至少120ms；新会话、丢手、换手和布局变化清理相应缓存。同源布局变化保留身份/校准并同步UI；异步材质绑定校准版本。Hands与ROI回调收敛绘制异常并继续新帧，Canvas状态成对恢复。292项AR测试、主/测试双类型检查、相关ESLint及默认与多线程候选隔离生产构建通过；合成浏览器默认3/3、Worker14/14、Hands12/12，含纯掌面假阳性拒贴、掌面回蜷、双手乱序、过期回包、6.5秒重配及停帧保护。[Worker工程回归](../output/ar-gesture-repair-20261204-v1/browser-candidate-worker-v3.json) SHA-256 `8270611d9fda151ba8a688225b3853b97f54f4a56ccc2a26acd200be9cd898ae`。真实图片回放见下项。
- 手势真实回放与调度：既有六图完成身份核验、真实模型回放及逐指拒贴诊断。明确背向立即隐藏，缺少遮罩暂停绘制并保留显隐状态；预热后并行送帧。`NEXT_PUBLIC_AR_SEG_THREADS=1`默认关闭，隔离构建为页面及Worker资产添加COEP，能力满足时最多4线程。掌面回蜷原28次回包全部过期；最近纯色候选52/53次通过时效，接受年龄p95为99.93ms。骨架甲型额外裁掉既有分割区域约40%—61%的缺陷已在纯色候选修复；同图同布局完整四甲诊断帧的alpha≥0.5区域由12,861增至22,869画布像素。该面积描述显示覆盖，真实甲缘质量另验。纹理沿用完整甲面UV，覆盖不足、粗边阶梯及显示间断继续待修。307项相关测试、62组真实Canvas绘制对照及默认/候选构建通过；[覆盖修复汇总](../.tmp/ar-gesture-coverage-20261205-v2/summary.json) SHA-256 `4f5ad1970e509e9454cd2d790a3ef5e3236cc33e90d9bf318c968fa13c41bceb`。六图单/四线程输入一致、29个解码遮罩零差；原始两头严格一致失败保留，多线程继续隔离，绑定见[原回放汇总](../.tmp/ar-gesture-replay-20261205-v13/summary.json)。
- 纹理可见范围：真实mask在骨架局部坐标中修正完整甲面范围，逐手逐指保存；局部遮挡保留较完整的历史范围，仅裁当前显示区域。重复源序号、相同源像素及较小可见区域均不会累积扩大纹理坐标；新身份、布局和会话清理范围。校准在范围修正后应用，修正跨度上限为骨架估算的3倍，150ms当前像素证据门保持。掌面回蜷同纹理/布局诊断帧alpha≥0.5区域由8,988增至22,043画布像素；实际315个共同可见像素的遮挡前后花纹字节一致、裁剪外0像素。最终回放57/58次分割通过时效、接受年龄p95 102.14ms，2秒43个四甲显示帧；启动发生一次手身份切换，同一身份内范围稳定。320项相关测试、双类型、相关ESLint及默认/候选构建通过。[范围修复汇总](../.tmp/ar-gesture-texture-surface-20261205-v3/summary.json) SHA-256 `93490a1bc82e99e1eae3a637be83de6106f69035c05052715070e62732faac4f`。粗边阶梯、首次仅局部露甲时的完整范围、动态姿态/遮挡和长跑效果继续待验。
- 连续场景限制：多匿名目标的保守关联与有限位移预测已接入统一纯色候选；可靠指位、逐指纹理及校准继承继续待实现。超过两手时的目标锁定与提示、十指差异纹理分配UI、独立遮挡深度排序仍待实现，当前两手共用一套五指纹理输入。mask裁剪的真实遮挡与甲缘效果依赖现有分割质量，完整纹理范围采用骨架与历史可见像素共同估算。候选尚待用户五图有界回放、真人连续手势、四类移动真机、多机型性能和真实相机长会话验收；光照、已有甲油、甲型与镜像等覆盖沿用[修复方案](ar-gesture-repair-plan.md)。

- 连续轮廓候选：`NEXT_PUBLIC_AR_SEG_CONTOUR=1`显式开启、默认关闭；Stage A保留网格中心的连续概率，以0.5等值线生成源图坐标裁剪路径，处理孔洞、分离区域、鞍点和画外裁切。归属、准入及完整纹理范围继续使用原二值mask；异常概率或复杂度超限沿旧像素路径。六图29枚候选与二值遮罩相对冻结输出完全一致；缩小至非零区域计算后，29枚连续轮廓及实际Canvas字节均保持，掌面回蜷四甲轮廓与路径构建均值2.64→1.17ms。完整画面阶梯减轻，局部甲缘遗漏仍存在，真实甲缘真值尚未评分。最终短回放51/53次分割通过时效，接受年龄p95 116.74ms；2秒132次单甲绘制约33组，显示间断与启动一次身份切换保留，正式吞吐另做同源帧配对。349项相关测试、双类型、相关ESLint和默认/候选构建通过。[候选汇总](../.tmp/ar-gesture-contour-20261205-v3/summary-r2.json) SHA-256 `138f63959ab242889c0ad92d6b3eb4527b24cddbaca6e8539564a2ff25e44f73`。

- 分割即时重绘：新遮罩回包通过准入后，用当前有效跟踪帧立即绘制，复用原身份，逐指平滑、显隐及几何每个源序号各更新一次；布局/会话重置清空回放缓存，双份证据各保留原时钟。同步绘制跨过期限时，返回浏览器前直接清屏。已知掌面回蜷图同输入/纹理/布局各8秒诊断中，连续轮廓旧版完整四甲的不同跟踪帧63/182，修复后141/181；同帧多次绘制按源序号合并。Canvas清屏/绘制记录推算占用比例8.77%→38.64%，仍有等待分割的空窗；这些短窗只作开发诊断，物理显示和正式吞吐另验。最终91次成功即时重绘的源证据年龄均≤150ms，最长141.59ms；首次截图同步阻塞跨期已清屏，页面/资源错误0。354项相关测试、双类型、相关ESLint及默认/候选构建通过。[源码与回放绑定](../.tmp/ar-gesture-gap-20261205-v1/summary-v2.json) SHA-256 `7e98ee66d93a9e856c635679fdd570fb6514052b7a9afb0aa11a7ec8a4d00935`。剩余分割等待、局部甲缘遗漏及动态遮挡继续实施。

- 双手源帧取图：Hands候选的ROI重找与分割共用一次画布初始化，避免重复写入尺寸清空已采集像素；跟踪、分割和重找使用同一源图及原身份/时钟。两张已知图各新旧6秒开发对照中，旧分割输入全部透明；修复后全部保留源图。双手模式掌面回蜷由0恢复到88个不同跟踪帧四甲绘制，持杯双手每次分割由0恢复到10候选，但仍无手部关键点和纹理绘制。358项相关测试、双类型、相关ESLint和默认/候选构建通过，接受结果超龄0；真实甲缘、动态遮挡和正式性能继续待验。[源码与回放绑定](../.tmp/ar-gesture-capture-20261205-v1/summary-v1.json) SHA-256 `cd27b2391befe5af6fcee1422b81b704b1941c8cbed76bb7274b26566f059052`。下一优先处理多甲面已检出而指位缺失的情况。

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

状态：正式站双主题界面已实现。

- 入口：桌面顶部5项导航及3个圆形按钮，外观按钮打开三张预览选择卡，焦点定位当前选项并提供完成关闭；移动底部5项，账户页在未登录、加载、失败与正常状态均提供外观设置。导航保留 `aria-current`。
- 输入：默认跟随设备 `prefers-color-scheme`，也可选择浅色或深色；当前浏览器偏好写入 `localStorage["jiaru-theme"]`，取值 `system | light | dark`。
- 输出：米白浅色与暖深灰深色共用珊瑚语义令牌、双光源新拟态阴影，卡片与弹层通过底色抬升区分，阴影收紧扩散，弹层使用独立深色遮罩与细边；图片、甲油色、纹理、相机及导出保持原色。入口与令牌详见[深色模式设计](dark-mode-design.md)。
- 错误与降级：非法或读取失败的偏好跟随设备；存储写入失败时当前页面仍可切换。同步首帧脚本先解析主题，客户端以外部状态订阅同步系统变化、跨标签页及控件状态；脚本受限时保留基础浅色。换色暂停旧阴影过渡，普通交互动效随后恢复。
- 配置与限制：令牌入口 `src/app/globals.css`；基元沿用 `primitives.tsx`、`AppDialog`、`ConfirmDialog`、`StatusRegion`、`UploadTrigger`；标题字 `public/fonts/jiaru-editorial-serif.woff2`（OFL子集）。独立消费者预览与开发用AR演示保持各自设计。用户视觉评审、移动真机低亮度/OLED、系统地址栏与软键盘仍待复核。
- 当前证据：131项主题及相邻流程测试、ESLint、源代码/测试双TypeScript及隔离生产构建通过；生产Edge11项浏览器回归通过，覆盖10页×2主题×2宽度、慢脚本首帧、持久化、跨标签页、存储受限、当前选项初始焦点、完整焦点边框、完成关闭/回焦、开关焦点、触控模拟、短横屏和200%文字放大。合成编辑夹具在两主题下实际画布及下载PNG逐字节一致。当前截图、回执与早期回归记录见[当日日志](../dev-log/2026-12-04.md)。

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

- 当前质量分母：真值 v5/范围 v3，100 名义图/634 甲；当前素材开发快照见§8.3，稳定身份和来源分组由冻结计划链核验。
- 来源：`E:\AI Project\Codex\JiaRu_image\真实素材\美甲图片素材` 整个目录及子目录内的素材包均已获开发训练授权；用户后续向本项目提供的素材沿用同一授权，执行口径见 [AGENTS.md §2](../AGENTS.md)。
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

- 既有单图区域预算参照：第149次在开发训练图1/86.jpg五甲完成。原配方对照严格5/5、平均Boundary IoU 0.95454、漏贴173、外溢117像素；区域预算与贴准区保护组严格5/5、平均0.95567、漏贴197、外溢72像素。处理组较148起点漏贴236→197、外溢174→72；相对生产的逐区外溢回退11项→1项，剩第5甲无向端endHigh多1像素。处理组相对同轮对照外溢−45、漏贴+24像素，边界改善3甲/回退2甲、双侧p=1，新增项整体统计增益尚未确立。[独立验收](../model/reports/model-adjustments-149-budget-guard-20261204-v1/report.json) SHA-256 `4ceb3c849ac4d24ae183e8948c45c0f31e86d890058b9f68d683df426e0bb3b8`；[配对汇总](../model/reports/nail-texture-progress-check-20261204-v6/paired-summary.json)、[具体残余像素](../model/reports/business86-budget-guard-149-residual-20261204-v1/report.json)。

- 第150次安全余量预检：按所有2048角桶统一使用`δ=min((hi−lo)/4,(1/64)/3.75)`，五甲上下端点和预测投影均逐原图像素恢复真值，方向梯度与各自越界一致；五甲零模型训练预检通过。新增系数固定，原149损失与148干净桶身份保持。[第150次计划](../model/reports/business86-safe-interval-150-20261204-v1/plan.json) SHA-256 `bd692eb70ee37570dc12173cd1de51e71007fcc7800ba83b0dee719376738996`。
- 第150次首次训练：完成对照臂512步并保存末权重和五甲RAW；处理臂在step9/nail5输入启动后，RAW ZIP写入期间发生`MemoryError: Unable to allocate output buffer`。共确认更新520、inputsStarted=2610、backwardsConfirmed=2604；终态`ok=false`、`resumeAllowed=false`，部分输出与处理臂8步消费均保留。[训练终态](../model/reports/business86-safe-interval-150-20261204-v1/train/terminal.json) SHA-256 `45951da5ab1062e6a5eeb72c09fe3ad3ae3439361d098deacd0c7c0e910c358a`；[进程退出记录](../model/reports/business86-safe-interval-150-execution-20261204-v1/train-exit.json)。设备RTX 4060 Laptop GPU；失败后现场可用内存约3.4GB/31.6GB，分页文件固定16GB。原冻结合同不续接；后续隔离合同绑定本失败和已完成对照，仅启动全新的处理臂预算，并降低分臂间内存驻留与RAW临时复制。
- 开发质量：现行严格五折结果为397/634，门槛为539/634。516甲的现有自动候选通过364枚；即使其余118甲全过，仍缺57枚。双模型一致修边通过387枚，在同一理想条件下仍缺34枚。这是通过数的算术上限，完整634甲的实测结果仍以五折报告为准。[逐甲重算](../model/reports/native-634-count-bound-20261203-v1/report.json) SHA-256 `190ad8845068f98956c946a4652eacfa2ded99341921297540bf0142c89819c3`。
- 当前候选：自动候选保持 364/516。第136轮侧缘8px真值辅助上限为398/516，平均 Boundary IoU 增益0.01118且甲外透明度增加111,988单位，未过门。此前 pooled/regionEqual 联合训练为391/516、393/516，未过完整质量门。新一轮零推理端点与侧缘联合上限在516枚训练角色甲上为438/516（较当前净增74、原通过零丢失），平均 Boundary IoU 增益0.03412、最大单甲回退0；甲根缺失透明度495,900→485,850，甲尖511,582→495,232，独立复验 `ok=true`、`identical=true`。该结果使用真值筛除错误修正，仅证明冻结训练角色上的可达上限；未晋升模型候选。见[联合上限报告](../model/reports/native-ends-v136-joint-union-oracle-20261202-v3/report.json)，SHA-256 `03048abfc491397a86e4ca3e0ba01ac6adcf1bfe1e750f1f604d75290cb7a2c5`；[独立复验](../model/reports/native-ends-v136-joint-union-oracle-20261202-v3/verify-complete.json)，SHA-256 `cbcc67bc79b6a31ab4df267c5b3488e3a60a0cc80facaa981674e9481ac0d735`。尚无批准发布候选，商用完成门保持 PRODUCT HOLD。
- 数据资格：用户已授权素材目录及后续提供素材用于开发训练。当前派生冻结快照 v2 为78图503甲、单一 `purchased-real-material:1` 来源组；536争议记录已从快照排除。角色资格复核与独立重放均通过。[清单](../model/reports/pack-development-inputs-20261203-v2/manifest.json) SHA-256 `a83127dfc641a731f6e0266da188eacf55a2a29c0afa9c8acccda0653ae5ba51`；[资格复核](../model/reports/pack-development-role-conflict-20261203-v2/report.json) SHA-256 `1909495a0888f176879750573f6451ab3624ce181a653673cc20850651c552e5`；[复核回执](../model/reports/pack-development-role-conflict-20261203-v2/verify.json) `ok=true, identical=true`。该快照 `formalSourceIndependent=false`。
- 历史数据重合与消费：按图像SHA逐项复算，快照78/78张图、503/503甲均已在旧四折计划中拟合3次并留折评估1次；该重合限制其提供新的独立质量证据，不撤销其已审定的 `development_train/trainingAllowed=true` 角色。旧配对实验已消费 pooled/weighted 各3,100优化步及1,032次留折前向。[重合审计](../model/reports/pack-v2-prior-training-overlap-20261203-v1/report.json) SHA-256 `70fb5414fca8387fbe0f78f31ccd716b0da372c37bb0e236c5eafc9daf2467e`；只读 `--verify` 重放 `ok=true, identical=true`。
- 生产第一阶段训练：生产第一阶段第137轮配对训练已完成。78图503甲、同初始化、同顺序，每组500次更新；原模型、普通训练、甲缘加权的第一阶段严格通过均为0/503，平均边界重叠分别为0.17390、0.10816、0.11833。加权较原模型平均回退0.05557，权重留作诊断。在18枚已核方向甲上，加权组较原模型的甲根漏像素829→1741、甲尖1187→2974，两侧外溢9923→16944、11695→22443。三组匹配后的裁框均完整覆盖503/503枚真值。[训练质量复核](../model/reports/pack-v2-stage-a-paired-20261203-v8/evaluation-fixed/budget-and-quality-verified.json) SHA-256 `85a67f1f8f7426bb1f6725daab32d2d4dc43fc68e4ad233576634ad732c99cc1`；[方向重放](../model/reports/pack-v2-stage-a-paired-20261203-v8/evaluation-fixed/direction-replay.json) SHA-256 `6e5ccfafa616f72e2362b70d37b04de6e6ca8b86418e1ae866b8e182b8b63347`；[裁框重放](../model/reports/pack-v2-stage-a-paired-20261203-v8/evaluation-fixed/roi-coverage.json) SHA-256 `478d96dabf106aa2f89a223915de84a21775139a14dda55ddbb78b5385bb1592`。
- 业务完整纹理对照：第137轮在冻结1/86.jpg五甲上完成生产参照、普通训练、甲缘加权的同业务输入对照。第一阶段三臂各1次；第二阶段继承旧兼容控制5次、新三臂各5次，合计20次，原失败与未消费容量保留。[完整链独立核验](../model/reports/business86-stage-b-v2-full-verification-20261203-v1/report.json) SHA-256 `79680091bcee7a79758ff8775954cb5fbad4fb2b789fe7d84ac3e7434757767a`，2638项通过。最终透明纹理漏贴为13.68%/10.57%/10.23%，外溢为0.23%/1.62%/1.81%（均以真值总透明度为分母）；原图2px严格均0/5，第二甲有回退，两候选停止晋升及78图扩量。[最终透明度评分](../model/reports/business86-final-alpha-quality-20261203-v1/report.json) SHA-256 `f404185c4997203af89a5535a79e1e7093cffa5e28bcc74797fcd14d147ec8b9`；[候选判定](../model/reports/business86-candidate-decision-20261203-v1/report.json)。保存纹理的相邻0到255硬跳为0、四边透明，仅登记该项检查。这些历史评分按整体、两侧和无向两端报告；五甲根尖语义现已按完整原图另版复核，方向补充及保留项见[标注交接](../model/reviews/annotation-session-20261204-direction86-v1/handoff-manifest.json)，SHA-256 `e0cbb5568d2409d77280fe01a21522faf580874b0b29f704d8d541e2cab39a78`。原真值与历史方向记录保持，辅助坐标用于给既有轴定向，候选对应及投影由训练会话另行绑定；原模型最终漏贴81.90%位于硬遮罩外，见[分解](../model/reports/business86-alpha-mask-decomposition-20261203-v1/report.json)。原Stage A初始化CUDA/WASM det差0.00094604超1e-4的数值失败保留；当前图最终解码及RGBA与兼容控制逐字节一致，独立泛化与发布资格待验。
- 输出网格与第二阶段路线：固定1/86.jpg五甲、生产中心和2048角度分桶，自由格点及逐桶半径的最小像素错分构造，在600×800为3303错/严格0/5，在1200×1600为1583错/严格5/5、平均Boundary IoU 0.79853，在原图2250×3000为0错/严格5/5。固定现有预测半径直接放大时仍均0/5，错分25174→27225→27249。[三尺度对照](../model/reports/business86-grid-scale-20261203-v1/report.json) SHA-256 `f63363ac667610ee25b557be36c71ab48c537983b1bfd6e5a64d2c803cf42b6a`；[独立复核](../model/reports/business86-grid-scale-verification-20261203-v1/report.json) SHA-256 `20844c145dc5602b93c041a52b5597130d4d2ae838fd23784c6144542aadd8f3`，35份输入、227项检查及45份原图域mask通过重放。该真值辅助构造只证明这5甲在指定表示中的可达性，未优化Boundary IoU；实际float32业务半径的coarse±64范围先在两倍网格独立验真，5张mask与该尺度无界真值辅助构造逐字节相同；原图3.75尺度联合容量随后完成五甲零漏贴、零外溢构造及独立逐字节重放，见[原图容量证书](../model/reports/business86-native-f32-capacity-20261203-v1/report.json) SHA-256 `4838d6f3adad17b549d21ac7bc2e77d500706282c1d7f307f5c8445613bb62e7`；原两倍网格证据见[范围报告](../model/reports/business86-clamped-radius-capacity-20261203-v1/report.json) SHA-256 `9a87c0819f8eb15c916afef4f173fe1383a9f04c92a0db8647b8a290b3dc3a3e`。旧两像素扩边、单峰颜色修边失败保留在[边段对照](../model/reports/business86-local-boundary-change-20261203-v1/report.json)及[颜色信号](../model/reports/business86-reviewed-edge-signal-20261203-v1/report.json)。下一动作见[当前Goal](nail-texture-current-goal.md)。
- 第二阶段最新候选第150f处理臂完成512步、2560次反传，末评五甲严格5/5，平均Boundary IoU 0.98395070。相对冻结150对照漏贴减少106、外溢减少80、Boundary IoU均值增加0.02929494，五甲均提升；原四参照及148/149起点保护门回退清单为空。150首跑、150b、150c、150d失败/未过门及150e准备失败的消费与原终态均保留。累计实际确认更新12744；冻结开发训练快照仍为78图503甲。见[计划](../model/reports/business86-safe-interval-150f-20261204-v1/plan.json)、[训练报告](../model/reports/business86-safe-interval-150f-20261204-v1/train/report.json)、[终态](../model/reports/business86-safe-interval-150f-20261204-v1/train/terminal.json)。
- 150f完整纹理评分已独立绑定纹理v2、Chrome投影v3、方向交接、权威真值及冻结四参照；五甲严格5/5，平均Boundary IoU 0.98395070，四参照逐甲五区零回退。整体漏alpha 175,145/48,183,780（0.36349369%），甲外alpha 4,353/48,183,780（0.00903416%）；甲根与甲尖漏alpha分别35,089、35,712。五甲可见RGB与冻结原图逐像素一致，纹理0↔255硬跳0、四边透明。见[150f纹理验收](../model/reports/business86-safe-interval-150f-native-alpha-quality-20261204-v3/report.json)，SHA-256 d2610974585b236a5c8978c4cc35f159183970661f11af737a0190acedfd3b01，只读重放ok=true, identical=true。结果仅为1/86.jpg开发训练图见证，不支持跨图或正式发布结论；root/tip为补充方向诊断，原五区质量门保持不变。
- 当前完整纹理质量：147生产5控制加两臂各5枚完成提取、原图回投和只读复算；生产RGBA/最终评分与原图hard训练指标精确重现，10甲AA覆盖率67,500,000字节独立重算一致。[独立AA](../model/reports/business86-native-coverage-independent-147-20261203-v1/report.json) SHA-256 `552c47d5c8d26dab90906f90c7c9cdc4009c1df4146d3d455426744b90026786`。对照最终漏贴0.98239%、外溢0.89736%；新增项组0.98027%/0.89547%；生产13.68425%/0.23106%。对照相对146最终漏透明度减少20,430、外透明度仅减少1,384（0.319%），hard错分改善38.27%尚未充分传递到最终纹理。候选平顺检查全过，生产、141及146逐甲逐区门仍有回退，两臂均close_candidate、关闭78图扩量。新增项完整alpha虽有小幅取舍，hard五甲均低于对照，按同配方收益判决停止该新增项；sign正0/负5/p=.0625与严格McNemar p=1分别保存。[最终评分](../model/reports/business86-native-final-alpha-quality-147-20261203-v1/report.json) SHA-256 `8706f85c00dbdbe3550c494f1f3be06066e3be6f7e541169e4374f9f852f8715`；[原图回投](../model/reports/business86-native-final-alpha-projection-147-20261203-v1/report.json) SHA-256 `ae0bf6f243431d752f61e09c3e787ccd90c8b6aa4d104d8a9a07ff6fdc6b8d75`。
- 当前外溢分解：第147次25状态/125区域完整重建，生产、141及146的75区域旧分解精确重现。对照相对146，外溢端点差为H −44,625、C−H +30,178、F−C +13,063，合计最终−1,384；后两端合计抵消43,241单位，最终保留hard外溢改善的3.1014%。H为255倍hard，C为AA coverage，F为最终alpha；全原图与权威评分域差额一致。正侧最终外透明度+86、负侧+2,344，其中甲3负侧+3,262、甲2负侧+689。逐像素重建及整数守恒通过，plan/run/只读verify均实际exit0；端点差只定位空间支持及净差，F−C合并提取、旋转、缩放与回投，单阶段因果继续待验。[当前分解](../model/reports/business86-native-alpha-support-147-20261203-v1/report.json) SHA-256 `2eaeeb92701bae70aff18d2d3d7228164f281a3d05b5c3910d35918c821e0011`，模型/GPU/RGB/提取/投影新增均0。
- AA监督与下一训练依据：中心格点和AA4采样的坐标、角度wrap与分桶已精确复建；float32/double中心hard差异为0。完全未访桶仅贡献约0.0911%的truth外AA采样质量，该主要原因假设关闭；宽于一个两倍网格像素的等价区间贡献99.71%。[采样审计](../model/reports/business86-aa-sampling-audit-20261203-v1/report.json) SHA-256 `0a1bec48b3ad891f1841f569a59d03cbc26c0bcc3d6251319cfdb1ea6ae6c921`。在当前hard逐字节不变且严格5/5的合法区间选最小float32半径，提取前coverage外溢578,953→8,736、漏贴1,026,589→2,196,276，生产分别100,727/6,606,694；6项生产区域AA外溢及15项hard外溢回退保留。[下界参考](../model/reports/business86-aa-hard-equivalent-lower-20261203-v1/report.json) SHA-256 `8afe2381144af2bdd9f829f9bc871725f5039b703c4e6ac51ebf16ee03ed58d7`。该参考与原五份point target逐字节一致且均在原等价区间内，仅证明当前表示可降低该局部AA误差；模型可学习性与最终纹理另验。两次自由网格宽松上界未形成不可达反证；5次CPU逐区预算求解构造出甲1/3/4严格通过且生产逐区无回退的见证，甲2/5未知，五甲联合可达性为null，[最终判读](../model/reports/business86-hard-no-regression-subset-witness-20261203-v1/report.json) SHA-256 `ea63fbfe4f8c2740df9a8ea054833ce5927cf682ebfcb4f3f33ef273ee2ef6b6`。第142次GPU配对已于2026-12-03 19:05:36正常结束：同第141次恢复权重及AdamW2048状态、原0.5径向系数、两倍网格、温度4和恢复梯度，各512更新，仅改变辅助目标。区间对照严格5/5、平均Boundary IoU 0.79853；下界点处理严格1/5、0.70020，五甲均回退，漏贴1243→1853、外溢340→317。独立run/verify重放通过，仅control_interval获下一开发阶段资格；处理晋升及其完整纹理提取消费关闭。[独立验收](../model/reports/business86-stage-b-joint-reference-independent-20261203-v1/report.json) SHA-256 `48af3600d18794403f81aabe92e4c1efbbc6ff6cd0dc1eb49f5230300c41af4a`。第142次已保存RAW的零模型诊断run/只读verify通过：180个越下界桶完整对应新增610漏贴像素，另2个越上界桶新增5外溢像素；投回旧等价区间后，五甲网格与原图hard逐字节恢复共同初始，严格5/5、平均Boundary IoU 0.79853。[越界诊断](../model/reports/business86-lower-point-interval-residual-20261203-v1/report.json) SHA-256 `f5c209083cdb12883b195b4199a81d48145c12ec23883fda208313bcb2b1e4b2`，全部新增模型/训练/RGB/提取/投影预算为0。该真值辅助反事实解释本轮hard回退；固定带余量参考已完成plan/run/只读verify，原始verify stdout及退出回执已冻结：10,100/10,240桶启用，两个端点均保持全部hard字节及严格5/5。较保守端提取前coverage外溢578,953→306,950、漏贴1,026,589→1,459,055；较低端136,539/1,756,805，逐甲漏贴均低于生产。生产区域回退继续保留。[余量目标参考](../model/reports/business86-aa-margin-band-20261203-v1/report.json) SHA-256 `51f87679519ef68f596f53f81a2ede8625660e484b9769d51dd2bb34a1d1fc95`。新增只含一次固定构造、10个AA4端点和其只读重放，模型/GPU/训练/RGB/纹理均0；第143次同配方GPU配对于2026-12-03 19:34:39启动、19:41:37正常结束，从第141次同权重/AdamW2048开始，各512更新，仅改变原0.5径向辅助目标。区间对照保持严格5/5、平均Boundary IoU 0.79852527；余量处理严格5/5、0.79833610，仅甲3由0.81315240降至0.81220657，整体漏贴1243→1246、外溢340→339，其余四甲指标原值。按已冻结逐甲Boundary IoU零回退门关闭处理臂晋升，15枚完整纹理、RGB解码及投影预算保持未消费；独立报告的advance_development_only仅对应control_interval。[独立验收v2](../model/reports/business86-stage-b-margin-band-independent-20261203-v2/report.json) SHA-256 `f6268e8bf3eef3eac5e7b4235a56517b864a935f0f443454d6949d525abd56f9`，完整17428事件、32检查点、RAW、5130前向/5120反传/1024更新和独立监督exit0均经run/只读verify重建。原读取器因来源绑定附加元数据比较失败，[失败证据](../model/reports/business86-margin-band-independent-reader-failure-20261203-v1/report.json) SHA-256 `a370dd7d8c82150db139d21e22b6521643d73ae6f277ca3e6cdc0c1b6457ceb0`保留；v2仅修path/bytes/SHA三身份投影，完整原计划、附加来源信息和旧源码继续绑定，未重训。25/20/0精确缓存梯度预检及7次纯张量反传单列；[冻结计划](../model/reports/business86-stage-b-margin-band-paired-20261203-v1/plan.json) SHA-256 `5d3207c6b50683571b658bd61ebb730cf82e51a5dbda05e5b0116f9de1139990`。保存RAW的完整五甲15状态归因run/只读verify已通过：新增3漏贴和减少1外溢全部来自甲3同一两倍网格格点26357、角桶1764，均属于140个inactive桶；该桶处理业务半径24.55342102低于旧下界24.56210709。10100个active桶旧界零越界且hard零变化；inactive目标未变而80个输出半径漂移，仅上述1桶越旧界。旧区间clip只修该桶即可逐字节恢复五甲grid/native hard，具体梯度因果仍未测量。[RAW回退归因](../model/reports/business86-margin-band-regression-attribution-20261203-v1/report.json) SHA-256 `9240b4399d83241f4e4d0b85a532e545d1f04b95ea15243746145e257dd8d055`，模型/GPU/训练/RGB/纹理新增均0、原质量失败保留。四个原图像素共用一个较粗格点，支持优先核验原图3.75尺度、实际business-f32解码与coarse±64联合容量；在同一张训练图的五枚甲上，先重现两倍网格控制，再按原图网格、生产浮点运算和现行半径范围，用已审轮廓构造的半径实现五甲零漏贴、零外溢。独立进程逐字节重算通过。[原图容量证书](../model/reports/business86-native-f32-capacity-20261203-v1/report.json)，SHA-256 `4838d6f3adad17b549d21ac7bc2e77d500706282c1d7f307f5c8445613bb62e7`。当前原图hard与完整透明纹理结果已更新至第147次；第141与146次保留为冻结参照。
- 完整纹理当前诊断：原图格点对齐表示完成单张开发训练图真值辅助五甲验证。固定每原像素复制4×4、原hard整数框外1像素透明pad及8邻域内侧一层alpha128，位图实际零旋转，原方向保存在虚拟正立frame与UV；原hard/coverage及原Canvas采样保持。最终漏贴152,608（0.316721%）、外溢0，原图硬像素漏/溢均0，严格5/5、平均Boundary IoU 1，平顺、完整几何、源RGB逐字节检查全过；生产、141、146及147对照四参照逐甲逐区零回退，判决`witness_found`。[完整评分](../model/reports/business86-native-grid-aligned-final-alpha-quality-20261204-v1/report.json) SHA-256 `61f3b630d004855d866395474a67194d7c38e80862484319fe68be1b1c0eded2`。原4倍额外理想控制漏贴98,743→152,608、增加53,865，25区漏贴回退保留，按预注册作附加诊断；旧固定内侧带失败及预算沿输入链保留。合成9项门、真实九阶段和只读完整重建实际exit0，生产/原4倍10份控制精确重现，15状态/75区和53评分事件完整核对；[独立完整验收账](../model/reports/business86-native-grid-aligned-execution-20261204-v1/acceptance-final.json) SHA-256 `a2d85b10eff0c3788e3bc2e4237d6e6cff8446c50fd6c28900a18207b9d2d4ce`经run/只读verify真实exit0，139事件及500项配对差一致。[实际进度及11阶段回执](../model/reports/nail-texture-progress-check-20261204-v4/report.json) SHA-256 `3604ccf4d1f5252ccb33c8183c35c27a8d5779b3498ff9bb9228552828fc24bd`。新缓存RGBA读取纹理1加只读1、独立颜色核验1加只读1，面积积分5加只读5、新复制/支持各5加只读5，原Canvas投影15加只读15；新增JPEG解码/模型前向/GPU模型输入/训练/调整均0。新五RGBA共18,909,632字节、最大边1208；学得输出、生产分配/Worker/V7源映射及移动资源另验。旧传输失败退出仍未确认。
- 当前训练路线依据：第159次在原158五折、目标与6072更新预算上加入角度−8/0/+8桶上下文，起始函数及中心通道保真，完整训练/评分/只读重放实际exit0。严格0/503、平均Boundary IoU 0.31779914，较158的0.32076265下降0.00296351；225甲改善/278回退、最大回退0.129628，当前配方关闭。漏贴524502、外溢549296像素。[完整评分](../model/reports/pack-local-angular-context-159-20261204-v1/report.json) SHA-256 `e0b4a21d23cd4a65de810a955903f7c58b86ce2a47cd6b69c7c560b04daa393d`。保存RAW诊断重建第159次全部504半径、503甲原指标和同轮模型结果，120604条≥4px合格射线中120581条解析方向正确，区间改善与边界改善rho=0.767088；参数更新原因仍未证实。[残差诊断v2](../model/reports/pack-local-angular159-residuals-20261204-v2/report.json) SHA-256 `5c13ef658945058553559c14910792c1d6bc05175f34ec6f305ae101ce3c3dea`。
- 第159次训练内/留折差距诊断：504候选CPU/CUDA各一次控制及2012次完整训练内前向；3020事件/RAW独立只读重放`ok=true, identical=true`。模型参数未改变、优化更新/反向/原图解码均0，CUDA与旧RAW逐字节一致、两后端最大logit差2.86e-6、mask零差，峰值allocated/reserved为27.7/44.0MB。训练内与留折Boundary IoU均值0.325369/0.317799（+0.007570，306改善/197回退，p=1.34e-6），低于0.02跨图效应门；其余1792角度的BCE过量相较采样256角度仅高0.154%，低于10%采样门。训练留折BCE差与Boundary IoU差rho=0.587、区间误差差与边界差rho=0.775，支持优先检验拟合能力，但不能单独证明原因。严格仍0/503。[冻结计划](../model/reports/pack-angular159-fit-gap-20261204-v1/plan.json) SHA-256 `12039ceacd64880ef09a79d0a83bdadca4d065e4d08402640b8b0a435122643f`；[完整报告](../model/reports/pack-angular159-fit-gap-20261204-v1/report.json) SHA-256 `cf64c7a5a9ca9d151c3b535c80c25eccead873e1989a4694f49898c1c5c2e08e`。
- 多图供料与GPU小试：冻结78图503甲/504候选已全部物化并保留一一分配及1个无标签候选。旧control所有指标精确重现；原图scale1/2048桶/±64原像素构造严格见证496/503，417甲零误差，86甲精确truth区间冲突，监督改用最少错分见证的可行区间。[容量报告](../model/reports/pack-v2-native-radial-reachability-20261204-v1/report.json) SHA-256 `7b80d53051e6ccb2bb37740152d577c320fabedb844cadcdffce50982126515d`。150f完整NativeGeometryRadialRefiner作为FP32共同起点、冻结NativeContext base、24张量/16641可训参数；504缓存、503正例两臂完整/cached三头RAW、损失、24梯度逐字节一致；1006项独立GPU损失重放精确一致。[GPU准入](../model/reports/pack-v2-native-radial-gpu-preflight-20261204-v1/report.json) SHA-256 `e805fd4115df96fb5d60376b58700bc4f9b17432c364095b0c06d821547b3c29`。随后两臂同起点/顺序/全分母预算，各1006更新，共2012更新/1008末评，真实exit0。初始化严格0/503、平均Boundary IoU 0.153226；控制0/503、0.167703；余量处理0/503、0.167662。控制漏贴604649→947616、外溢1587620→1032149；处理相对控制边界228改善/274回退/1持平、双侧p=0.04449、均值−0.00004115。两臂严格数、平均增益及最大单甲回退门未过，close_candidate；停止旧预算及当前余量项扩训，原634及原86六参照/完整纹理门保持。[训练](../model/reports/pack-v2-native-radial-paired-train-20261204-v1/report.json) SHA-256 `c8592df4b818d62381c890ec1fb4cc9339f89a7ff98512af2bedd0aa6d9ce73c`；[质量](../model/reports/pack-v2-native-radial-paired-quality-20261204-v1/report.json) SHA-256 `7f55dfdcabeb0c0b8545c5b88285a84fa61081566a4a443f31ae1cada86ac83d`，完整只读重放ok=true/identical=true、实际exit0。
- 最新学习率配对已验收：两臂同150f起点、同503甲顺序、新AdamW、原control区间损失，各16轮8048更新，总16096更新/1008末评，训练及评分/只读重放实际exit0。初始化严格0/503、平均Boundary IoU 0.153226；1e-4→1e-5控制0/503、0.177022；1e-3→1e-4处理0/503、0.198311。处理相对控制353改善/150回退，均值+0.02128898、双侧p=6.61e-20；相对初始化最大单甲回退0.137682，严格数及最大回退门未过，两臂close_candidate。控制漏贴/外溢925734/983719，处理859547/870782，初始化604649/1587620；漏贴仍有代价。[训练](../model/reports/pack-v2-learning-rate-paired-20261204-v1/report.json) SHA-256 `279d84fde63e8972b540a4292f0ae47272e9fc3d4f78d3d330d2d9119e722542`；[完整质量](../model/reports/pack-v2-learning-rate-paired-quality-20261204-v1/report.json) SHA-256 `f5ebd30cb249a0ff5af381ddca0b7061530a5be98a2fc679315dcc98f07dffba`。背景/邻甲外溢细分未计算，字段明确null；逐甲总外溢和两侧/无向两端已实算，完整纹理新预算0。
- 视觉联合GPU训练与完整验收：504初始化保真、503正例97张量梯度及显存准入通过后，RTX4060实际完成16轮8048更新与504固定末评，真实训练exit0；97张量/293667参数实时学习，81冻结参数及4buffer共85项state原样保留，旧高学习率8048步控制零新增。[训练报告](../model/reports/pack-v2-visual-joint-train-20261204-v1/report.json) SHA-256 `8a0f822f52830ef40699d77ed3e2c8dc10d9d41faacd7cf1fc29bdb5b5a0f76c`。全503甲评分及独立只读重放实际exit0：联合严格0/503、平均Boundary IoU 0.2233220865、漏贴769276、外溢830073像素；同配方冻结视觉控制0/503、0.1983111774、859547/870782。联合相对控制341改善/162回退，均值+0.02501091、双侧p=1.04e-15；相对初始化最大单甲回退0.09921113，严格数与最大回退门未过，close_candidate_preserve_consumed_budget，完整纹理新预算0。[完整质量](../model/reports/pack-v2-visual-joint-quality-20261204-v1/report.json) SHA-256 `e63bf12a870bea4ea44d6b81d58cdd787f116c9ddbfc54c65f47b4676996df7a`。
- 补贴与输入诊断：第162次完整503甲、78图及两臂1006份RAW重建一致；22,898个seed外漏贴像素的BCE输出导数全部非零且要求提高mask logit，两臂正确新增覆盖仍0。处理组mask头漏贴80,227，拒识额外漏贴484,273、误拒200甲。该证据约束冻结输出处的损失方向，参数梯度和训练因果尚待各自验证。[输出压力](../.tmp/ar-context-output-pressure-20261205-v1/report-v1.json) SHA-256 `9e47e15e0eabf6a16bf3fb3e38b64a0b1ec9f847a22291a765e639a4025d0970`，run/verify实际exit0、identical=true，新增前向/梯度/更新/RGB均0。独立输入与双头RAW重放全部504候选、503真值及156提示一致，CPU/WASM两头数值及解码门通过。[独立审计](../.tmp/ar-context-independent-audit-20261205-v1/report.json) SHA-256 `248645fdac1a311e73042d1bb56111e0e202dd72ad25f324d805a38c74408f5d`。
- 原图二维供料：保持78图、503份完整canonical真值、504固定候选及图级五折，完整原图uint8 RGB与原ROI＋3px上下文缓存共2,158,768,482字节，最大原ROI1035²/输入1041²；身份与已知父来源保护冲突0，1真实空候选保持。准备消费78次唯一原图解码，训练复用缓存、解码预算0；峰值工作集668,557,312字节。run及禁止图片打开的只读重放通过。[供料](../model/reports/native-2d-roi-preparation-20261205-v1/report.json) SHA-256 `9b1f28855bef2788f4aa80e91579d3427ed1b51edab1a04470ff45c3bf7c098a`。原二维局部提示在已测同图同位置关系中存在84,232像素必错下界；同候选重心相对u/v使该已测余量归零，1594候选对/539重叠区域及全部旧记录重建通过，跨位置及实际学习效果继续待验。[坐标证据](../model/reports/native-2d-conditioning-coordinates-20261205-v1/report.json) SHA-256 `74002a17b6b853d7c3787daca0785553fd1d934912e60b12ea6fd4602a7d4705`，本轮只读verify通过，新增模型/反向/更新/图片解码均0。
- 当前二维候选：第166次同架构零u/v与真实u/v配对已完整训练和评分并按质量门失败关闭。处理/对照平均Boundary IoU为0.11554209/0.11147789，严格均0/503；逐甲339改善/158回退/6持平，均差+0.00406420、双侧p=9.38e-19。处理正确补贴0、漏贴408,703、外溢2,067,919、最大单甲回退0.04415944，空候选仍10,351像素。[完整质量](../model/reports/native-2d-uv166-20261205-v1/quality.json) SHA-256 `a32c582f52ce95451fe6a4ce9301329224a6f50ac9cbb70906ff47c79a239075`。主train/score/verify均实际exit0、评分重放字节一致；独立输入/参数/预算审计和逐甲诊断在途，下一项据实际证据确定。
- 当前调整与消费：完成165次，已结项确认167,457更新，历史最多1次未确认保留；[165账本](../model/reports/model-adjustments-165-native-spatial-20261205-v1/report.json)。第166次完整8064更新和1008末评均已确认，本次总计13,121前向、10,081反向、8064更新、原图解码0，剩余模型预算0；累计已确认175,521更新含待独立结项的166。[训练终态](../model/reports/native-2d-uv166-20261205-v1/terminal-training.json)及[外层退出](../model/reports/native-2d-uv166-20261205-v1/execution/train.exit.json)均ok/exit0，训练649.03秒、外层峰值单进程1,361,743,872字节；准入完整1008输入CPU/CUDA/WASM和梯度通过，WASM p95 73.49ms仍归原图参考图路线。独立审计通过后追加一次；当前无本次训练进程，旧消费、正式634甲、角色及发布门保持。
- 新来源候选：`1/265.jpg`、`1/295.jpg`、`1/275.jpg` 已交标注会话复核来源/父血缘及原像素逐甲真值；当前尚未形成冻结训练资格。
- 来源隔离与纹理质量：第136轮的6个种子模型训练图与外层评估图共用来源组和父集合，1,548/1,548条训练分配未过新配方的隔离门。已有三个整甲遮罩即使逐甲选取边界最佳者，平均边界重叠增益上限也只有0.00982。按两组模型一致的像素自动修边后，严格通过387/516，新增23、丢失0；平均增益0.00772（门0.02），最大单甲回退0.01692（门0.02）。平顺检查通过，已核方向的18甲中甲尖外透明度82,307→83,625；516甲的一侧外透明度8,065,710→8,161,354。两项诊断均已重放；下一份训练快照按[当前Goal](nail-texture-current-goal.md)核验。[来源核验](../model/reports/native-joint-source-isolation-20261202-v2/report.json) SHA-256 `97796cac73431eaec1e44baca999f756646f694dc2072934a62990899238f55f`；[一致修边报告](../model/reports/native-v136-pixel-agreement-20261202-v1/report.json) SHA-256 `71988507bf745217b8ddad8b4301ead3217f790f7646c12dd9ed8b452c2c2f9f`。

- 原JSON像素目标修复：78图503甲原标注和图像身份均保持；TXT `.12g` 归一化回读的最大坐标误差仅1.50e-9像素，Pillow整数截断使503/503甲均出现1像素顶点偏移，旧cache相对原JSON共182644不同像素（少90071、多92573）。显式floor精确解释旧mask、round恢复全部原JSONmask；无需重新标注。[全分母来源审计](../model/reports/pack-v2-truth-raster-provenance-20261204-v1/report.json) SHA-256 `3602246e3c7479a9b2720ac2621e45f8301b7d4e70897f051023afb8714ecc46`。新缓存继承503份完整原图canonical artifact再裁原ROI，504候选、图像/标注/角色/粗mask/strip/lattice/presence均保持，重新生成最少错分见证和合法区间，不带旧features/initial；构造严格496/503、零误差425、精确truth冲突78甲，ROI外真值/同图交叠均0，准入ok。[新缓存](../model/reports/pack-v2-canonical-truth-cache-20261204-v1/report.json) SHA-256 `04b28026d4a43d7225cfcde4a3873b70531817b8e4f5cafaf309b5726429b9f0`，run/verify实际exit0、identical=true，模型/GPU/RGB/更新0。旧TXT训练与评分原样保留。同一canonical目标三状态重评分和独立重放已实际exit0：初始化/冻结视觉/联合严格均0/503，平均Boundary IoU分别0.1544656093/0.1980783556/0.2232010526；联合漏贴767716、外溢831015，仍close_candidate。换truth使联合均值变化−0.00012103、严格数不变，逐甲260改善/242回退/1持平、最大绝对变化0.08540796；栅格偏移未解释当前整组低质量。[同目标重评分](../model/reports/pack-v2-visual-joint-canonical-quality-20261204-v1/report.json) SHA-256 `89df802ed922f7a261e027d2591e36c5a01034efc4e4edb1b4684c048f9ce896`，0模型/GPU/更新/RGB/纹理。
- 末步残差依据：同503甲三状态完整mask/指标重建一致；联合相对冻结视觉的区间误差改善与边界改善rho=0.691669、违背角桶减少与边界改善rho=0.939341，训练第9—12轮至13—16轮平均loss仍降6.598%，支持新有界预算假设。CPU1006项原GPU scalar校准最大误差2.98e-7，使用合格CPU数学诊断域；GPU字节精确字段明确false。clamp接触仅占区间误差0.010895%，实际pre-clamp阻断值缺失并记null，当前证据未支持其为主瓶颈。[诊断](../model/reports/pack-v2-visual-joint-residuals-20261204-v1/report.json) SHA-256 `fe110f18bc840a63ca0319652bf8a71b125ac287c60f4c48c062606440474cde`，run/verify实际exit0、identical=true；0模型/GPU/RGB/更新。

- 原JSON新目标GPU准入已完成：从上一联合末权重严格继承完整182项state，97可训、81冻结参数+4buffer共85冻结state；全部504 live输出的radius/presence/packedmask及原生logits逐字节保持，503正例新目标损失及全部97梯度有限且使用，冻结参数梯度None，优化更新0。峰值allocated 1000342016、reserved 1891631104字节，低于6GiB。[GPU准入](../model/reports/pack-v2-canonical-continuation-gpu-preflight-20261204-v1/report.json) SHA-256 `dcfec9ae812b20dfde7c693bb36d9d1ef0e74b7fdcc18f376ae8f6afbb878697`，run/verify实际exit0；CPU重建全部logits/mask、重读182state及全部保存梯度，freshAutogradRecomputation=false。随后64轮目标对照已中断：旧TXT组32192次更新完成，原JSON组确认20196次，另有1次在途状态未知；完整第40轮权重和原消费均保留，详见[中断预算](../model/reports/pack-v2-interrupted64-control-canonical-20261204-v1/budget.json)。当前累计和下一动作见本节现值及Goal。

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

- **复杂手势与双手**：逐手状态、朝向单位/关节、双手配置、源帧分割裁剪、ROI上下文和异常恢复已接入默认关闭的候选；双手丢失时每只手至少间隔120ms才再次局部重找；最多10枚无手部关键点甲面已接入保守匿名关联与统一纯色显示。可靠指位、逐指纹理、真实轮廓/遮挡、用户五图身份及真人连续手势质量仍待补；静态/生成运动回放已发现甲缘遗漏和移动缺图。当前实现及剩余范围见§4.5和[修复方案](ar-gesture-repair-plan.md)。
- **模型质量**：第166次相对坐标配对已完整训练/评分，正确补贴仍0、严格0/503，质量门失败关闭；独立审计与零模型诊断在途，消费及现值见§8.3。正式开发397/634、目标539；来源独立、真人真机、Beta及同身份发布门待补。
- **AR 试戴**：参考图的自动甲尖定向与逐指映射需复核无可用 WebGL 的场景；165.jpg 在该环境中触发方向复核。GPU Worker候选纯色与纹理固定回放十分钟及生命周期均通过；390×844布局的完整绘制范围回放短窗通过，受控初始化误停已修复并验证；首轮无插桩超时原始记录保留。本次前摄自动曝光与帧周期50ms、实际供帧约20帧/秒，分辨率、exact30及原生无缩放请求未改善，亮处复测待补；默认Hands离屏暂停和停帧保护已通过固定回放，可见纯色约18次/秒、纹理约16–17次/秒仍未过原性能门，任务调度配对长尾更差已撤回，旧Hands主耗时已定位同步读回；GPU真实高清自然相机固定布局十分钟会话完成，较慢帧间隔仍待改善，GPU上传、重复高性能请求、额外flush及复制合并读回路线已关闭；直接输出候选默认关闭，最近AT冻结构建正常纹理十分钟已过原门，437.4ms完整五指空档的具体材质失效触发待复现；扩容保留材质、甲根计算优化及逐指校准修复已通过r5正常／CPU故障各十分钟固定回放和配对三窗，更新空档保留；默认关闭的连续材质候选r6已通过固定运动与平滑增长配对及两路径十分钟，CPU切换长空档、原资源中止及时长失败保留；r9已接入本地业务，384项AR、双类型、Lint、同源双构建及32＋8组画布通过；原画布差异来自参考扩容就绪判断，原失败保留；新构建短窗及长跑验收按冻结计划推进，进度与证据统一见[性能状态](ar-render-performance-status.md)；新构建手机吞吐待验；真人实拍、四类移动真机、多机型与真实相机长会话验收待补。
- **生产与发布**：浏览器业务已发布，商用完成门 HOLD。
- **来源与留出**：独立 val≥30、全新正负留出、真机与 Beta 验收待建立。
- **历史重放可用性**：部分冻结报告依赖的脚本在工作区缺失；相关结论完整重放前需先恢复绑定脚本或按批准流程处置。明细见[12月2日日志](../dev-log/2026-12-02.md)。2026-12-04 第二批训练过程退役已执行：batch037 内 40 个被取代邻域/上下文拟合轮次目录的 4,139,404 个训练过程 RAW/事件/中间 checkpoint 文件（17.69GB）按批准清单退役，报告/判决/末权重/首末接缝与全部评估级证据保留，发布绑定 stage-a-v1 与 geometry-boundary-training-v1 未动；这些轮次完整训练重放输入永久缺失，历史判决与旧失败原样保留。退役登记见 `model/reviews/training-raw-retirement-20261204-v1/`。2026-12-04 起退役登记按用户批准只记录重要训练节点：保留节点逐文件SHA绑定，退役bulk只留目录级汇总（路径/文件数/总字节），删除进度与终态按目录记录；既有两份逐文件登记作为历史审计证据保留。规则见[冻结证据与重放](agent-rules/evidence-replay.md)。数学诊断证据自同日起默认只保留重要节点（必要边界、最终RAW、评估级结论与事件元数据），旧合同「RAW全量保存」经用户批准废止；已结项诊断的存量全量中间RAW经批准按退役合同处置。2026-12-04 第三批（cycle016 数值诊断）退役已执行：43 个已结项诊断目录的 40,140 个中间 .bin 数组（逻辑 70.48GB）按批准清单退役，64,117 个报告/判决/事件/最终输出文件（2.21GB）保留并全量 SHA 重验通过；素材包、评估级与在途引用目录整目录保留；这些诊断的中间数组完整重放永久缺失，历史判决原样保留。登记 `model/reviews/cycle016-numerical-retirement-20261204-v1/`（轻量登记 18.6MB）。历史硬链接去重使多数被退役内容仍由保留目录幸存别名持有，物理释放（约 15GB 估算）小于逻辑体积；27 个待最终输出绑定确认目录（约 14.65GB）为释放共享空间的关键，另批清单待编。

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
