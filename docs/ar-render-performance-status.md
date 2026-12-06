# AR 实时贴合性能状态

核对：2026-12-07 00:17:48（北京时间）。状态：`ACTIVE`。本文件维护性能要求、现值、证据和唯一下一步；实现与配置见[白皮书§4.5](technical-whitepaper.md#45-ar-tryon-ar-试戴)。

## 目标

提升 `/ar-tryon` 的完整五指贴图速度和稳定性，保持甲根颜色保护、透明边缘、贴合几何与资源释放。商用完成门沿用白皮书，当前为 `PRODUCT HOLD`。

## 核心要求

<a id="54-工程验收草案"></a>

- **速度与时延**：固定纹理、布局和分辨率，预热后至少三组各30秒配对；保留的候选再连续运行10分钟。约30帧/秒输入时，完整五指每秒至少更新27次，更新间隔p95≤50ms，十个完整分钟分别通过。p95指95%的更新间隔处于该值以内；默认切换还须通过同条件端到端时延p95无回退门。
- **计数**：使用会话和唯一源帧身份，按第五指完成绘制的时刻计数，五指绘制矩形均须位于画布内。输入、跟踪回包、部分绘制、清屏、重复绘制和预测插帧单列，保留完整测量时长及最长空档。约20帧/秒输入另报覆盖比例；物理相机到屏幕延迟须有已验证的采集时钟或外部对拍。
- **画质**：固定姿态核对甲根、两侧、甲尖和透明度；真实运动覆盖横移、快速反向、侧转、翻掌、遮挡及重新入镜。保持颜色、透明边缘、校准、左右手、镜像、裁切和触控映射；关键点非有限值、误贴掌面或跨会话残留均返回诊断。
- **时效与释放**：单帧推理在途，最多保留一个最新待处理帧；结果时效150ms，离屏恢复和新会话拒绝旧结果。关闭、后台、卸载、权限拒绝、初始化失败、切镜头及反复启停均验证轨道、帧、Worker、画布和内存释放。CPU故障回退每帧最多重建一指。
- **测量条件**：稳态验收关闭详细追踪；受控诊断标明追踪开关。纯扩容验证保持同一手身份、纹理及校准版本；纹理或校准变化后，按生效签名等待新材质。摄像头画面在端侧内存处理；真人和四类移动真机要求沿用白皮书。

## 当前状态

1. **业务配置**：Hands默认按`1000 / 24`调度；原生取帧、SDK包修复、环境光、材质、同版Hands后台识别及新增真实新帧准入候选均默认关闭。新帧准入沿用原调度上限，按实际VideoFrame身份去重并保留同一像素至识别结束；能力缺失保留原视频路径。逐指绘制、同步材质重建和细节层共用150ms期限，原5秒停帧与身份连续性保护保持（E1）。
2. **工程与构建身份**：516项AR相关测试、双类型及定向ESLint通过。新准入对照`7aSWhxaoUNQTniG2p3qBV`与组合候选`TsDAPksgcB05Xbrm8Yuo_`两套隔离构建完成；各冻结1000项文件，业务源码一致。旧构建继续保留各自结论（E1、E11、E12）。
3. **实测性能**：新同源固定／扩容各三组30秒，共12窗及六组保守时延比较完整复算通过。组合候选30.282—30.319次/秒、间隔p95 46.1—47.3ms；新准入对照22.688—22.854次/秒，配对提升32.7%—33.5%。候选时延p95上界10.0—12.2ms，均低于对照下界37.4—42.0ms。全部测量窗重复输入为0，五指几何／绑定、150ms及释放通过（E12）。
4. **长跑与回放**：新固定／扩容各10分钟完整独立复算通过：各18,185个唯一完整五指帧，分别30.303／30.303次/秒、间隔p95 46.8／47.4ms；20个完整分钟30.283—30.317次/秒、p95 46.3—47.7ms，全部达标。源帧／上传身份、五指几何／绑定、150ms、采集心跳及释放均通过，重复输入和资源取消0，最大完整五指空档65.9／71.5ms（E12）。
5. **消费与终态**：新两场长跑36,903次SDK全部确认返回、退出取消0；累计确认下界335,651次、历史最多未确认9,249次。原runner、两collector及所属进程均正常退出，新长跑40,000预算已结项；ONNX新增0。离屏诊断另立1,600次上限、实际消费待结项。旧MSE未认领窗口及独立材质88,000次预算保持（E3、E4、E12）。
6. **剩余问题与优先级**：新短窗、同条件时延和两场10分钟均已通过，默认开关保持关闭。下一步先测离屏期间的无效帧捕获，再按结果修复并复验，随后验证启动压力、纹理／校准切换、材质故障及完整生命周期。原6次／1次重复、查询未生效、8次Blob取消、SDK 404.3ms长尾、旧7次取消和32次预热停更继续保留（E8—E12）。

### 证据与适用范围

新配对采用Chrome158、390×844视口、DPR2.5、720×1560 captureStream，`arTrace=0`。两臂均编译新帧准入；对照保持原24次/秒上限，其余七个性能开关全关；组合候选开启原生轨道取帧、SDK包修复、环境光及同版Hands后台，材质和Tasks Worker关闭。固定／扩容原编码视频分别4／40秒，以MediaSource一次追加并循环，实际分支和上传身份均已核实。新12窗、六组时延及两场10分钟均已完整独立复算通过；SDK时钟和上传观察用于有界时延，物理相机时延、真人及四类移动真机待验。

| 编号 | 证据入口与范围 |
| --- | --- |
| E1 | [新同源两臂构建](../.tmp/ar-perf/ar-fresh-pairs-20261206-v1.builds.json)、[新准入工程检查](../.tmp/ar-perf/ar-fresh-video-20261206-v1/checks-v2.json)、[新准入冻结构建](../.tmp/ar-perf/ar-fresh-video-20261206-v1/builds.json)、[原工程检查](../.tmp/ar-perf/ar-paint-deadline-20261206-v1/checks-v3.json)、[同源两臂构建](../.tmp/ar-perf/ar-paint-deadline-pairs-20261206-v1.builds.json)、[前轮扩容短窗](../.tmp/ar-perf/ar-paint-deadline-short-20261206-v2.audit-v1.json)。源码检查与构建身份。 |
| E3 | [独立材质24窗](../.tmp/ar-perf/ar-hands-memoryview-acceptance-20261206-v1.short-audit.json)、[两组时延回退](../.tmp/ar-perf/ar-hands-memoryview-acceptance-20261206-v1.latency-analysis-v1.json)。原判决及独立未消费长跑预算。 |
| E4 | [快照失败及消费](../.tmp/ar-perf/ar-gpu-pairs-20261206-v1.audit-v1.json)、[时钟失败及消费](../.tmp/ar-perf/ar-gpu-pairs-20261206-v2.audit-v3.json)、[整数时钟控制](../.tmp/ar-perf/ar-worker-clock-grid-20261206-v1.json)。历史失败、预留与取消保持；整数比较沿用原时钟区间。 |
| E8 | [新准入配对与长跑接续](archive/whitepaper-experiment-history.md#ar-fresh-pairs-20261206)、[前轮结项与整理记录](archive/whitepaper-experiment-history.md#ar-gpu-soak-close-20261206)、[固定长跑前状态](archive/whitepaper-experiment-history.md#ar-gpu-fixed-soak-20261206)、[配对接续历史](archive/whitepaper-experiment-history.md#ar-gpu-pairs-20261206)、[旧组合长跑](archive/whitepaper-experiment-history.md#ar-package-soak-20261206)。旧状态快照、失败及消费。 |
| E9 | [实际SDK取证](../.tmp/ar-perf/ar-gpu-live-audit-20261206-v1.json)、[GPU35项](../.tmp/ar-perf/ar-gpu-readback-audit-20261206-v2.json)、[GL错误保留](../.tmp/ar-perf/ar-gpu-error-replay-20261206-v1.json)。实际换帧要求完整像素唯一匹配；原上传输入保持。 |
| E10 | [预检停止对账](../.tmp/ar-perf/ar-default-package-pairs-20261206-v1.stopped-audit-v1.json)、[停更诊断](../.tmp/ar-perf/ar-stall-diagnostic-20261206-v1.fixed-worker.audit-v1.json)。旧停更、诊断消费与释放记录。 |
| E11 | [两场长跑完整复算](../.tmp/ar-perf/ar-gpu-soak-20261206-v1.audit-v3.json)、[runner失败终态](../.tmp/ar-perf/ar-gpu-soak-20261206-v1.runner-failed.json)、[12窗及六组时延复算](../.tmp/ar-perf/ar-gpu-pairs-20261206-v3.audit-v1.json)。逐帧、逐分钟、全部资源和消费；长跑`allLongGatesPassed=false`，8次资源取消保留为失败门。读取器支持`--verify`。 |
| E12 | [新两场长跑完整复算](../.tmp/ar-perf/ar-fresh-soak-20261206-v1.audit-v2.json)、[长跑正常终态](../.tmp/ar-perf/ar-fresh-soak-20261206-v1.runner-completed.json)、[新12窗及六组时延完整复算](../.tmp/ar-perf/ar-fresh-pairs-20261206-v1.audit-v2.json)、[新长跑计划](../.tmp/ar-perf/ar-fresh-soak-20261206-v1.plan.json)、[视频缓冲控制](../.tmp/ar-perf/ar-video-buffer-control-20261206-v1.audit.json)、[离屏诊断计划](../.tmp/ar-perf/ar-fresh-offscreen-20261207-v1.plan.json)。新短窗与长跑源帧唯一、实际分支／时钟／几何／消费及释放完整复算，run／verify均exit0；旧失败保留。 |

## 下一步计划

主动作：完成已启动的离屏诊断：同冻结新帧准入构建先可见10秒，再实际移出视口2秒、恢复新帧并关闭，核离屏SDK／绘制／CPU材质／帧对象创建数及释放。复用两场已通过长跑，保持原源字节和全部质量要求。

- 发现无效捕获：在捕获前增加可见性准入，保持新帧、旧结果拒绝及5秒停帧保护，定向测试和新隔离构建后做同条件复验。
- 全部通过：继续启动压力、纹理／校准切换、材质故障和其余生命周期；按实际结果调整优先级。
