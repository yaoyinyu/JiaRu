# 被取代轮次训练过程 RAW 退役候选清单（2026-12-04）

状态：**用户已批准（2026-12-04 指示：将被新路线取代的方案遗留 RAW 退役释放空间），执行以冻结清单实测字节为准**。本清单绑定执行器 `model/training/oneoff/retire-training-raw-20261204-v1.py` 与登记目录 `model/reviews/training-raw-retirement-20261204-v1/`。

## 1. 口径依据

2026-11-18 用户批准的分层保留口径（[冻结证据与重放](agent-rules/evidence-replay.md)「捕获保留与存储维护」）：发布绑定证据、在途训练与当前阶段链完整证据、所有轮次评估级证据、计划/终态/判决/文档快照、各轮最终权重及首末与计划引用接缝永久保留；被取代轮次的训练过程 RAW、逐步事件流水与中间 checkpoint 经批准退役。首批 16 目录已于 11-18 执行（登记 `model/reviews/training-raw-retirement-20261118-v1/`）。

本轮对象：batch037 内 real-only100 邻域/上下文拟合旧路线（第 66—92 次调整 era，2026-11-03—11-19）残留训练过程。该路线已被现行 634 甲真值 v5/范围 v3 开发评估与 86.jpg 业务链（第 137—147 次）取代；11-18 时作为在途阶段链保留的 81—90/92 队列现已全部结项并被取代。

**体积口径更正**：batch037 总计 47.76GB / 约 509 万文件，其中发布绑定 `real-only100-stage-a-v1` 22.23GB（生产 Stage A 源权重血缘，11-18 已明确本轮不动、另行单独决策）、评估级目录约 4GB、11-18 已退役目录保留接缝约 3GB、发布绑定 `geometry-boundary-training-v1` 0.41GB 均保留。本轮可退役训练过程合计约 16.9GB / 约 393 万文件（40 个候选目录总量口径，退役/保留精确字节以冻结清单为准）。

## 2. 分类定义

| 类别 | 判定 | 处置 |
| --- | --- | --- |
| 发布绑定 | stage-a-v1（Stage A 源权重 last-fp32.pt）、geometry-boundary-training-v1（Stage B 源权重 last-weights.pt），导出验证与 pack-v2 合同实测引用 | 完整保留，本轮不动 |
| 在途阶段链 | business86 第 137—147 次、pack-v2 快照链（位于 model/reports，不在 batch037） | 完整保留 |
| 评估级/诊断保留 | 全部 *-evaluation-*、*-results-*、*-closeout-*、*-rescore-*、pack/cache/dataset/真值修复目录；11-18 已退役目录的保留接缝 | 完整保留 |
| 可退役 | 下列 40 个被取代训练轮次目录内的训练过程（§3 范围） | 仅退役训练过程，报告/判决/末权重/首末接缝保留 |

## 3. 退役范围（每个候选目录统一适用）

退役：任意深度 `raw/**`（逐步 RAW .npz）、`events/**`（逐步事件流水）、`ultralytics/**` 运行时残留；任意 `checkpoints/**` 中的中间 checkpoint。臂目录（control/expanded/constant/cosine/spectrum/run）与 precheck 目录顶层 raw/events 同样适用；嵌套 recovery/resume 训练目录同样适用。

保留：目录内全部计划/认领/终态/重放/结项/评估报告、日志与文档快照（plan、claim、terminal、replay、report、first-loss、initial-parity、closeout*、evaluation*、*-snapshot*、stdout/stderr 日志等）；末权重（last-weights.pt / last-fp32.pt 及 weights/ 目录）；每个 checkpoints 目录的首、末文件及 reconstructed-*/restored-* 恢复接缝。

## 4. 退役候选（40 个目录，体积为 2026-12-04 只读扫描实测）

| # | 目录（batch037 下，省略 real-only100- 前缀） | 文件数 | 目录GB | 被取代依据 |
| --- | --- | --- | --- | --- |
| 1 | context-boundary-anneal-v1 | 17506 | 0.09 | 上下文边界退火探针，邻域系列取代 |
| 2 | context-boundary-fit-v1 | 8799 | 0.05 | 上下文边界拟合探针，同上 |
| 3 | context-boundary-hardfit-v1 | 2259 | 0.022 | 硬拟合探针，同上 |
| 4 | context-controlled-fit-v1 | 21210 | 0.29 | 受控拟合实验，同上 |
| 5 | geometry-eight-fit-v1 | 17502 | 0.06 | 几何八拟合实验，几何64路线取代 |
| 6 | neighborhood-context32-continuation-v1 | 70287 | 0.24 | 上下文32续训双臂，66+系列取代 |
| 7 | neighborhood-context32-preflight-v1 | 70287 | 0.24 | 同轮梯度预检捕获 |
| 8 | neighborhood-spectrum-preflight-v1 | 17583 | 0.06 | 谱预检双臂捕获 |
| 9 | neighborhood66-capacity32-v1 | 70294 | 0.26 | 第66次容量32双臂，81+系列取代 |
| 10 | neighborhood68-lr32-v2 | 17975 | 0.07 | 第68次学习率探针 v2 |
| 11 | neighborhood70-detail33-v1 | 36978 | 0.17 | 第70次细节33探针 |
| 12 | neighborhood71-radial33-v1 | 18499 | 0.08 | 第71次径向33探针 |
| 13 | neighborhood72-curvature33-v1 | 18499 | 0.08 | 第72次曲率33探针 |
| 14 | neighborhood75-dense38-v1 | 42241 | 0.18 | 第75次稠密38探针 |
| 15 | neighborhood76-context38-v1 | 21108 | 0.09 | 第76次上下文38探针 |
| 16 | neighborhood77-higher-rate38-v1 | 21107 | 0.09 | 第77次高率38探针 |
| 17 | neighborhood78-decay38-v1 | 21106 | 0.09 | 第78次衰减38探针 |
| 18 | neighborhood79-overlap38-v1 | 21107 | 0.09 | 第79次重叠38探针 |
| 19 | neighborhood80-auxiliary38-v1 | 21107 | 0.09 | 第80次辅助38探针 |
| 20 | neighborhood81-auxiliary-full128-v2 | 350887 | 1.36 | 第81次辅助全128，11-18在途链已结项被取代 |
| 21 | neighborhood82-unit38-v1 | 21113 | 0.09 | 第82次单位38探针 |
| 22 | neighborhood83-extra38-v1 | 42196 | 0.22 | 第83次额外38探针 |
| 23 | neighborhood84-recenter38-v2 | 21110 | 0.13 | 第84次重定心38 v2 |
| 24 | neighborhood85-image-order-v1 | 350884 | 1.35 | 第85次图序配对，在途链已结项被取代 |
| 25 | neighborhood86-joint634-v1 | 350875 | 1.40 | 第86次联合634，同上 |
| 26 | neighborhood87-differential634-v2 | 350877 | 1.40 | 第87次差分634 v2，同上 |
| 27 | neighborhood88-continuation634-v1 | 350868 | 1.40 | 第88次续训634，同上 |
| 28 | neighborhood89-truthv5-v1 | 350868 | 1.40 | 第89次真值v5，同上；其 evaluation 目录保留 |
| 29 | neighborhood90-side634-v1 | 350885 | 1.40 | 第90次侧缘634，同上；其 evaluation 目录保留 |
| 30 | neighborhood92-smoothness-lambda0-v1 | 350824 | 1.40 | 第92次三臂 λ=0，11-18在途链已结项被取代 |
| 31 | neighborhood92-smoothness-lambda005-v1 | 350824 | 1.40 | 第92次三臂 λ=0.05，同上 |
| 32 | neighborhood92-smoothness-lambda010-v1 | 350824 | 1.40 | 第92次三臂 λ=0.1，同上 |
| 33 | neighborhood86-joint634-precheck-v1 | 3812 | 0.012 | 第86次梯度预检捕获 |
| 34 | neighborhood88-continuation634-precheck-v2 | 1907 | 0.006 | 第88次梯度预检捕获 |
| 35 | neighborhood89-side634-precheck-v1 | 1910 | 0.006 | 第89次侧缘预检捕获 |
| 36 | neighborhood89-truthv5-precheck-v1 | 1907 | 0.006 | 第89次真值v5预检捕获 |
| 37 | neighborhood90-side634-precheck-v1 | 1907 | 0.006 | 第90次侧缘预检捕获 |
| 38 | neighborhood-gradient32-probe-v1 | 417 | 0.013 | 梯度32探针捕获 |
| 39 | neighborhood76-gradient-conflicts-v2 | 213 | 0.009 | 第76次梯度冲突诊断捕获 |
| 40 | context-update-probe-v1 | 102 | 0.001 | 上下文更新探针捕获 |

## 5. 保留清单（要点）

- **发布绑定（完整保留）**：`real-only100-stage-a-v1`（22.23GB，Stage A 源权重 `last-fp32.pt` 被导出验证与 pack-v2 合同引用；其 RAW 本轮不动，如需退役另行单独决策）；`real-only100-geometry-boundary-training-v1`（0.41GB，Stage B 源权重 `last-weights.pt`）。
- **评估级（完整保留）**：全部 *-evaluation-*（含 89-truthv5/90-side634 evaluation，门有效性审计所需 634 甲评估预测在其中）、*-results-*、*-closeout-*、*-rescore-*、edge-residual、reachability、pack/cache/dataset、shared52-71 真值修复、stage-a123-clean/paired、coordinate-bars、document-snapshots。
- **11-18 已退役 16 目录**：含 TRAINING-PROCESS-RETIRED 标记，保留接缝原样，本轮不动。
- **batch037 之外本轮一律不动**：cycle016 数值诊断捕获（约 98GB，另一类证据，另行决策）、其余审核批次、geometry64-browser-parity/edge-refine 发布对拍、退役登记、VlM_Model、qwen3vl8b。

## 6. 引用复核（2026-12-04 实测）

- 全仓检索（rg --no-ignore，覆盖 model/reports、model/exports、public/models、docs、scripts、tests、model/training）：当前链 business86 第 137—147 次、pack-v2、model-adjustments-14x、native-634-count-bound、native-ends-v136-joint-union-oracle、发布审计、scripts、tests 对 40 个候选目录名 **零命中**。
- 当前链与发布链对 batch037 的全部引用仅落在 `stage-a-v1/train/last-fp32.pt`、`stage-a-v1/train/report.json`、`geometry-boundary-training-v1/train/last-weights.pt`（均保留）。
- 历史命中（strong-contour-spatial-sampling-v3 等 11 月诊断、cycle091—097 脚本/计划、11-18 退役计划、标注交接文档）只引用评估级目录或历史口径，不构成在途引用；strong-contour 捕获实测引用 `neighborhood90-side634-evaluation-v1/raw`（保留）。

## 7. 执行流程（优化版）

1. **scan**：只读枚举+分类+stat，产出逐目录退役/保留文件数与字节（不哈希），核对候选均有可退役文件。
2. **freeze**：48 路并行 SHA-256 冻结清单（JSONL，含路径/字节/分配空间/mtimeNs/SHA），支持断点续接；续接前对已冻结前缀逐文件 size+mtime 复核，漂移即保留失败并停止。批准时本计划原文字节快照入登记（plan-as-approved-20261204.md），绑定 SHA。
3. **precheck**：进程并发检查、候选目录新鲜度（最新 mtime 不晚于冻结开始）、在途合同/发布链引用复核、git 忽略与零跟踪断言、reparse point/越界拒绝；任一失败即停止。
4. **delete**：每候选目录一路顺序流、40 路跨目录并行 unlink，scandir 缓存元数据做漂移校验（实测同目录并发会触发 NTFS 目录锁竞争降速），逐文件 size+mtime 漂移守卫（漂移即 held 保留），逐文件删除事件持久化（含 SHA），进度 JSONL 支持续接；终态报告不可覆盖。
5. **verify**：保留路径全量 SHA 重验（并行）、退役路径消失确认、外部绑定（导出验证源权重、pack-v2 合同引用）SHA 核验；分别报告逻辑体积、实际分配空间、登记产物新增占用与磁盘净增。
6. **退役标记**：各候选目录写入 `TRAINING-PROCESS-RETIRED.json`（范围、日期、批准依据、登记路径）；后续完整重放如实输出输入缺失失败并保留，历史判决、旧失败与原分母原样保留。
7. **文档同步**：白皮书 §11.1 登记执行结果（版本顺延），当日 dev-log 记录版本标记与退役登记 SHA。

## 8. 代价与风险

- 退役轮次永久失去训练过程完整重放能力；其结论仍可由保留的评估级预测、报告与判决复核。
- 发布链与在途训练零影响（§6 引用核查通过）；634 甲评估预测在 89/90 evaluation 目录内完整保留。
- 若未来质疑某退役轮次"训练过程是否按记录发生"，只能依据终态报告与事件汇总，无法逐步独立复核——此为本口径的已接受代价。

## 9. 验证方式

- 冻结清单字节与 scan 实测一致；引用核查零命中；执行后保留路径 SHA 全量重验 ok=true；退役登记与删除事件逐文件可对照；磁盘净增与逻辑/分配体积分别报告。