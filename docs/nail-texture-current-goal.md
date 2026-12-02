# 甲如美甲纹理正式模型目标

更新日期：2026-12-02
活动：冻结端点与侧缘联合监督计划并完成零推理可达性预检
发布门：PRODUCT HOLD

## 目标

交付可商用的 `/ar-tryon` 本地工作流。用户上传真实美甲图后，每枚完整可见且边界可确认的甲面得到一个可映回原图的像素级 mask。提取的纹理完整、边缘平顺，戴到手上时甲根对齐、尺寸自然、甲尖方向正确。用新来源照片与真实设备验证效果，并完成同一发布身份的正式验收。

## 核心要求

- 分别验证原图 mask、提取后透明纹理和相机试戴。检查甲根、两侧、甲尖的贴边和皮肤溢出，检查透明边缘的锯齿与花纹损失，再检查试戴的逐指尺寸、方向和侧转。正式开发质量沿用2原图像素口径及原严格联合条件（mask IoU≥0.75、Boundary IoU≥0.75、Boundary F1≥0.90），固定634甲至少539通过，平均Boundary IoU增益≥0.02、原通过零丢失、单甲最大回退≤0.02。覆盖率抗锯齿与试戴渲染分别验收。
- 模型找不到甲面、甲缘不可确认或只有 MediaPipe、颜色、矩形等辅助定位时，产品必须提示人工确认，不能算正式识别成功；不得把裁边、遮挡、严重失焦甲面强行计入可自动抠图队列，也不得因模型漏检移出已锁定真值分母。
- 训练素材虽已获商业使用授权，仍须逐图核对完整甲面、完整 mask、多边形合法性、同图零交叠、来源组与数据角色。已消费 val/test/holdout 及派生物不回训。按2026-10-12用户明确指示，正常开发训练保留原图角标，暂缓角标处理及消融；仅闭合清晰度、完整真值及保护角色并排除来源关系未决整组的清单可用于本开发训练，不自动获得正式来源独立或发布资格。角标变体及新模型捷径消融仍须在正式发布前闭合，旧失败与隔离不改写。
- 开发按预注册、可证伪合同执行，先核验真值、角色和可达性，再消费训练/推理预算；事前写明假设、完整分母、产物、预算与继续/停止条件。开发评估用途必须冻结，不把既有train改成未见评估，不消费正式校准/发布留出用于试错；参与选择的开发证据不再冒充未见发布证据。达到预算或假设被证伪即结项，另有新依据才开新分支，不重启已消费预算。
- 正式阈值只用新来源隔离 val≥30 校准一次；锁定同一 releaseIdentity 后使用新来源隔离正样本发布留出≥100，要求实例召回≥0.90、完整 mask 比例≥0.85、漏甲图率≤0.10、加权杂散率≤0.02；另有新困难负样本≥100及原图、裁右下12%、模糊右下角三变体零误检门。
- 运行时修复沿用原两头绝对1e-4、解码零像素差及presence决策门，不修改权重、mask或原严格参考来过门。同时验证实际部署尺寸、下载/初始化、端到端P95、完整流程峰值内存与重复运行稳定性，按实施规范§13及设备合同验收；数值通过不能代替边界质量或端侧可用性。
- 生产 ONNX、浏览器及四类移动设备各≥20次有效运行、Beta人工审核≥100张、产品质量和两个不同批准权重的回滚演练，均须绑定同一发布身份。只有 completion audit v3 对全部当前发布门返回 ok=true、decision=complete，才可解除 HOLD 并标记 Goal 完成。

## 当前状态

- **发布与审计**：浏览器业务模型为 `nail-texture-seg-geometry64-browser-aa4-v2`，生产 manifest 为 `deployed`、WASM 单后端。2026-11-30 重跑 completion audit v3，18门通过6项，`releaseIdentity=null`、`decision=hold`。见[最新发布审计](../model/reports/nail-texture-release-audit-20261130-v1.json)。
- **真值与开发质量**：现行真值 v5/范围 v3 为100名义图、634甲；严格五折397/634，低于539门。自动候选仍为364/516。第136轮侧缘优先加权配对训练已完成：加权臂较 pooled 对照新增4甲、丢16甲，净少12甲（双侧配对 p=0.0118179），该加权路线已关闭。第136轮逐像素重建覆盖516枚稳定甲身份、1548条分区记录，独立复验逐字节一致。侧缘8px真值辅助上限对照为398/516（较基线净增34），但平均 Boundary IoU 增益0.01118且甲外透明度增加111,988单位，质量门未通过，不晋升为模型候选。见[范围核验](../model/reports/native-roster-634-gap-20261130-v1/receipt.json)、[当前候选](../model/reports/native-ends-displacement-cap-20261130-v1/replay.json)、[第136轮配对评估](../model/reports/native-ends-side-priority-score-20261202-v5/report.json)、[逐像素重建](../model/reports/native-ends-priority-unproposed-pixels-20261202-v13/report.json)及[侧缘上限评估](../model/reports/native-ends-side-priority-oracle-20261202-v2/report.json)。
- **浏览器上传链**：100张开发图的634甲均一一匹配，原图2px严格0/634、平均Boundary IoU 0.316；同ROI迁移冻结五折侧缘轮廓为397/634并保留原通过248甲。519枚非首折开发甲中，提取前90.75%的缺失透明度仍落在二值遮罩外，已核方向的18甲甲根为91.38%、甲尖为90.78%。见[全量上传](../model/reports/ar-dual-resolution-development-v2/quality-replay.json)、[迁移对照](../model/reports/ar-browser-contour-transfer-v3/replay.json)及[原图像素归因](../model/reports/ar-upload-mask-alpha-attribution-v1/replay.json)。
- **产品纹理能力**：按画面倍率调整的1–2px甲根颜色保护和放大纹理侧缘保护已接入。165.jpg在软件WebGL可用时4枚模型纹理甲尖方向及指位均正确；确认补位功能后，两次独立上传复现默认应用4枚、单独勾选后应用5枚，均可撤销。无可用WebGL的既有对照仍有4枚反向并进入方向复核。见[甲根颜色重放](../model/reports/ar-root-quality-first-v7/replay.json)、[侧缘保护](../model/reports/ar-alpha-edge-change-v6/replay.json)、[逐甲方向对照](../model/reports/ar-reference-direction-graphics-20261128-v2/comparison-replay.json)及[补位应用重放](../model/reports/ar-reference-geometry-confirmation-20261128-v1/replay.json)。
- **真实输入与来源**：20图115甲的人工局部修边盲测包已冻结，尚无操作者提交记录（0/115）。卖家素材的直接图对队列已结项；9张来源候选仍待外部拍摄/父组凭证，当前0张完成来源核验或获训练资格。独立校准及全新正负发布留出尚待建立。见[盲测包状态](../model/reports/contour-local-gesture-blind-v2/bundle.json)、[九张候选来源核验](../model/reports/seller-lead-parent-recall-v2/nine-candidate-provenance-v1.json)及[来源队列结项](../model/reports/seller-lead-parent-recall-v2/whole-original-source-closeout-v1.json)。
- **运行时与AR验收**：生产纹理识别使用WASM。遮罩约束的局部补画在166.jpg、167.jpg各第4枚诊断中减少约70和51个百分点甲根漏贴。锁定参数后，另7张同来源开发图、30甲全部未触发，两档RGBA均与基线相同；未取得新增补画正例，候选维持试验状态。真机、Beta及同身份回滚证据待补。见[局部补画诊断](../model/reports/ar-root-proximal-fill-20261128-v1/replay.json)和[开发图重放](../model/reports/ar-root-fill-independent-20261128-v2/replay-v3.json)。

## 下一步计划

冻结新的端点与侧缘联合监督配对计划，绑定第136轮当前状态、现有冻结训练快照和独立输出目录；只读预检须先给出零推理可达上限与余量，并核对完整逐甲分母、训练资格、受保护角色和预算。配对臂采用 pooled 对照与 joint arm，保持初始化、顺序和步数一致，硬门包括甲根/甲尖甲外透明度及原通过零丢失。只有全部预检通过才启动配对训练；可达性不足或任一资格、分母、预算合同失败即关闭该配方并保留失败与已消费预算。自动候选364/516继续作为比较基准。
