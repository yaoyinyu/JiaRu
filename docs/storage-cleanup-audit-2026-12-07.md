# 项目存储清理审查报告

- 审查日期：2026-12-07
- 审查性质：只读盘点，删除文件 0
- 适用规则：[冻结证据与重放](agent-rules/evidence-replay.md)、[`.tmp` 临时证据退役](agent-rules/tmp-evidence-retirement.md)、[数据身份与来源](agent-rules/dataset-provenance.md)
- 当前白皮书版本：v1.2.843（PRODUCT HOLD）

## 1. 审查范围与方法

本轮对全仓做占用普查与目录级构成拆解，识别可清理候选并按处置难度分组。全程未修改、删除或移动任何文件。

- 全仓占用：`output/storage-top-census-20261207-v2.json`（2026-12-07 18:24，扫描 33.4 秒，跳过 34 个 reparse 点，2 处权限错误）
- 深度构成：`output/storage-deep-audit-20261207-v1.json`（`model/reports`、`model/reviews`、`.tmp` 三个基点的三级与四级聚合，含硬链接计数）
- 已批准退役的容量与去重实测：`model/reviews/training-process-retirement-163-170-20261207-v1/`、`model/reviews/training-process-retirement-20261207-v1/`
- 下一批候选核验：`model/reviews/next-retirement-assessment-20261207-v1/assessment.json`（含逐目录逻辑字节、Windows 分配字节、硬链接别名计数）
- 历史计划：`docs/cycle016-numerical-raw-retirement-plan-2026-12-04.md`

所有候选的硬链接计数均为 1 或已在评估中单列，物理释放量与逻辑体积的差异在第 3 节逐组说明。

## 2. 当前占用状态

| 范围 | 逻辑体积 | 文件数 | 目录数 |
| --- | --- | --- | --- |
| 全仓合计 | 301.69 GiB | 2,735,991 | — |
| `model` | 244.06 GiB | 2,355,240 | — |
| └ `model/reports` | 153.94 GiB | 1,434,098 | 1,099 |
| └ `model/reviews` | 77.01 GiB | 907,231 | 1,073 |
| └ `model` 其余 | 约 13.11 GiB | — | — |
| `.tmp` | 48.79 GiB | 304,001 | — |
| `.venv313` | 4.68 GiB | 29,099 | — |
| `output` | 0.97 GiB | 5,262 | — |
| `node_modules` | 0.61 GiB | 22,726 | — |

E 盘可用空间 105.20 GiB（112,956,366,848 字节）。本轮之前的两批退役已把全仓从 320.36 GiB 降到 301.69 GiB。

## 3. 清理候选分组

### A 组：容量已核验，只差引用核验、冻结与批准

| 候选 | 文件数 | 逻辑体积 | 分配空间 | 硬链接别名 |
| --- | --- | --- | --- | --- |
| 第168项 `native-2d-fnmean168-20261205-v1/training-raw` 的 5 个 fold（扣除 10 个首末节点） | 4,022 | 3.74 GiB | 3.75 GiB | 0 |
| 已退役四项（163/167/169/170）剩余普通事件与梯度目录，共 13 个 | 约 71,000 | 117.70 MiB | — | 0 |

第168项已确认 `terminal-training.ok=true`、`quality.decision=close_native_fnmean168_recipe`，属于已关闭配方。进入执行前尚需完成五项：全仓引用核验（含独立的 168 审计报告）、接缝与引用样本分类、重要节点 SHA 冻结、进程占用与漂移检查、逐目录清单的用户批准。事件与梯度目录收益较小，建议独立分类后并入后续批次。

### B 组：需先做目录内分类（评估级 `held` 与过程数组混放）

`model/reports` 下体积前列的目录，多数同时含评估级保留内容与可退役过程数组，需逐目录拆分后才能确定净额。

| 目录 | 逻辑体积 | 文件数 | 已知构成 |
| --- | --- | --- | --- |
| `native-2d-uv166-20261205-v1` | 17.98 GiB | 38,427 | training-raw 7.50、inputs 5.75、initial/final/cuda/cpu/browser-raw 各 0.94 |
| `side-real-error-selective-20261128-v1` | 4.27 GiB | 1,564 | held 2.37、raw 1.90 |
| `business86-native-interval-145-20261203-v1` | 3.64 GiB | 22,746 | train 下 treatment/control 各 1.81 |
| `business86-native-extra-interval-147-20261203-v1` | 3.64 GiB | 22,734 | 同上 |
| `business86-native-regional-upper-148-20261204-v1` | 3.64 GiB | 22,737 | 同上 |
| `business86-budget-guard-149-20261204-v1` | 3.64 GiB | 22,743 | 同上 |
| `side-native-ends-paired-20261130-v1` | 3.44 GiB | 1,564 | 含 held |
| `browser-side-native2d-20261128-v1` | 3.32 GiB | 1,564 | 含 held |
| `ar-browser-radius-frozen-training-inputs-v2` | 3.13 GiB | 1,370 | 冻结训练输入 |
| `pack-v2-native-radial-gpu-preflight-20261204-v1` | 3.11 GiB | 3,539 | strips 2.48、initial-heads 0.42 |
| `pack-v2-native-unit-radial-gpu-preflight-20261204-v1` | 3.07 GiB | 3,030 | 同类 |
| `pack-local-angular-context-159-20261204-v1` | 2.87 GiB | 2,097 | features 2.47 |
| `native-ends-side-priority-materialized-20261201-v6` | 2.38 GiB | 14,972 | held 2.37 |
| `native-ends-joint-materialized-20261201-v1` | 2.38 GiB | 14,972 | held 2.37 |
| `business86-stage-b-native-grid-paired-20261203-v1` | 2.37 GiB | 22,743 | 过程数组 |
| `business86-safe-interval-150f-20261204-v1` | 2.04 GiB | 11,337 | 过程数组 |
| `business86-safe-interval-150d-20261204-v1` | 2.04 GiB | 11,336 | 过程数组 |
| `native-2d-roi-preparation-20261205-v1` | 2.03 GiB | 1,779 | 过程数组 |
| `business86-safe-interval-150-20261204-v1` | 1.86 GiB | 11,623 | 过程数组 |
| `business86-native-continuation-146-20261203-v1` | 1.82 GiB | 11,397 | 过程数组 |
| `native-parallel-capacity179-admission-20261206-v1` | 1.77 GiB | 5,082 | 五组 raw 各 0.36—0.47 |
| `native-edge186-admission-20261206-v1` | 1.76 GiB | 5,087 | 同上 |
| `native-multiscale171-admission-20261206-v1` | 1.41 GiB | 4,068 | 准入轮次 |
| `native-encoder188-admission-20261206-v1` | 1.41 GiB | 4,576 | 准入轮次 |
| `native-context187-admission-20261206-v1` | 1.41 GiB | 4,576 | 准入轮次 |
| `contour-encoder-features-v1` | 1.34 GiB | 578 | 特征数组 |
| `native-bandbce175-fit-gap-20261206-v2` | 1.28 GiB | 6,077 | raw 1.27 |
| `browser-native-boundary-paired-20261128-v1` | 1.28 GiB | 5,743 | data 1.22、raw 0.05 |
| `business86-stage-b-*-paired-20261203-v1`（5 个） | 各 1.10 GiB | 各约 22,700 | 过程数组 |

两点必须先确认：

1. `native-2d-uv166-20261205-v1` 的后续冲突诊断绑定全部 8,064 份训练 RAW，本轮保留。
2. 第171、175、179、186、187、188 项是 2026-12-06 的近期轮次，是否已结项需逐项核对 `terminal` 与 `quality.decision` 后才能纳入。

### C 组：27 个 cycle016 数值诊断目录，净额待定

| 指标 | 数值 |
| --- | --- |
| 目录数 | 27 |
| 总逻辑体积 | 14.79 GiB |
| 其中 `.bin` 逻辑体积 | 14.65 GiB |
| `.bin` 按文件身份去重后的分配空间 | 8.69 GiB |
| 在这 27 个 `.bin` 路径之外仍有别名的文件身份 | 25 个 |

逻辑体积与可释放物理空间差距明显：历史硬链接去重使部分内容由保留目录的别名继续持有。评估报告明确标注「allocation is occupancy, not approved recovery」，当前尚无可删净额。

体积最大的五个目录：

| 目录 | 文件数 | 逻辑体积 | `.bin` 去重分配 | 多链接 `.bin` |
| --- | --- | --- | --- | --- |
| `cycle016-native-joint-numeric-operators-v1` | 2,051 | 2.22 GiB | 1.11 GiB | 409 |
| `cycle016-native-trained-operators-v1` | 684 | 2.21 GiB | 2.22 GiB | 190 |
| `cycle016-native-browser-tail-operators-v1` | 2,050 | 1.70 GiB | 1.03 GiB | 510 |
| `cycle016-native-browser-copied-precision-trace-v2` | 6,811 | 1.67 GiB | 1.00 GiB | 3,672 |
| `cycle016-native-browser-precision-trace-v1` | 6,811 | 1.67 GiB | 1.23 GiB | 3,604 |

这五个目录占 27 目录逻辑体积的 64%，去重分配的 64%。下一步是从报告 JSON 的键绑定识别最终输出、必要边界与发布或在途依赖，按引用逐项分类，扣除保留量后才能给出净额。完整 27 目录明细见 `model/reviews/next-retirement-assessment-20261207-v1/assessment.json`。

### D 组：需单独决策，22.02 GiB

`model/reviews/cycle016-wevis-real-material-v1/batch037/real-only100-stage-a-v1` 内部构成：

| 子目录 | 逻辑体积 | 文件数 | 性质 |
| --- | --- | --- | --- |
| `train/raw` | 20.30 GiB | 2,000 | 训练过程 RAW |
| `train/checkpoints` | 1.72 GiB | 40 | 中间 checkpoint |
| `train/last-fp32.pt` | 0.01 GiB | 1 | 发布身份源权重，保留 |
| `dataset/images` | 0.14 GiB | 100 | 保留 |
| `preflight-v2/raw` | 0.02 GiB | 2 | 保留 |
| `train/events` | 0.01 GiB | 7,044 | 事件元数据，保留 |

2026-12-04 计划原文写明「其 21.8GB 训练 RAW 另行单独决策」。该目录本体是发布绑定素材包（`onnx-verification.json` 与 40 份当前链合同引用），整目录保留；此处只针对其内部训练 RAW 与中间 checkpoint 征询决策。

### E 组：`.tmp` 实验与构建工作区，48.79 GiB

`.tmp` 一级目录占用前列：

| 目录 | 逻辑体积 | 文件数 |
| --- | --- | --- |
| `ar-perf` | 25.28 GiB | 155,062 |
| `ar-shared-feature-trace-v76` | 2.14 GiB | 2,227 |
| `ar-shared-onnx-v72` | 1.44 GiB | 1,124 |
| `ar-shared-distance-trace-v74` | 1.29 GiB | 1,543 |
| `ar-page-motion-20261205-v3` | 1.20 GiB | 1,217 |
| `ar-page-motion-20261205-v2` | 1.19 GiB | 1,205 |
| `ar-portable-exp-v82` | 0.93 GiB | 886 |
| `ar-native-downsample-v131` | 0.74 GiB | 93 |
| `ar-native-second-bottleneck-v127` | 0.74 GiB | 93 |
| `ar-native-bottleneck-v121` | 0.74 GiB | 93 |

`ar-perf` 是当前 AR 主线工作区，2026-12-07 仍在产出构建结果（`ar-results-release-build-20261207-v2` 等），其中大量 `ar-*-build-2026*-workspace` 是可由现有脚本重建的构建工作区（每个 0.2—0.87 GiB、约 5,000 文件）。按 `.tmp` 规则需先完成在途与已结束的目录级分类，不能整目录处理。

### F 组：登记体积压缩，5.19 GiB

| 登记 | 大文件 | 体积 |
| --- | --- | --- |
| `training-raw-retirement-20261118-v1` | `deletion-events.jsonl` | 0.97 GiB |
| 同上 | `deletion-progress.jsonl` | 0.70 GiB |
| 同上 | `freeze-manifest.jsonl` | 1.20 GiB |
| `training-raw-retirement-20261204-v1` | `deletion-events.jsonl` | 0.79 GiB |
| 同上 | `deletion-progress.jsonl` | 0.56 GiB |
| 同上 | `freeze-manifest.jsonl` | 0.98 GiB |

对应 `completion.json` 只绑定小 JSON 的 SHA，压缩不破坏绑定。压缩属于对既有历史审计证据的存储形态变更，需要口径修订批准。

### G 组：小额残留

| 项 | 体积 | 说明 |
| --- | --- | --- |
| `model/reviews/qwen3vl8b-official-v1` | 0.47 GiB / 26 文件 | 未完成下载残留 |
| `.tmp/ar-perf/native-tracker` | 约 709 MB | 构建产物与 JDK，白皮书已列为待批准处置 |
| `.tmp/cycle016-refs-20261204.txt` | 302.8 MB | 源树已退役、不可重建，建议保留 |

## 4. 必须保留

- `model/VlM_Model`（VL 权重）
- `model/training/sam2.1_l.pt`（2026-12-02 用户决定先留着）
- `model/reviews/cycle016-wevis-real-material-v1` 素材包本体（发布绑定）
- `native-2d-uv166-20261205-v1` 全量训练 RAW（后续诊断绑定全部 8,064 份）
- 全部输入、最终权重、完整终评、运行时对拍证据、评估级 `held` 目录
- 历史退役登记与两份逐文件登记（作为历史审计证据）
- 正式质量门、数据角色、发布身份与已消费预算

## 5. 处置流程与前置条件

任一候选进入执行前，需按现行退役合同完成：

1. 冻结重要训练节点清单（逐文件 SHA-256），退役候选只记目录级汇总，写入不可覆盖登记。
2. 全仓引用扫描并按候选父目录优先分类；`rg` 退出码 2 的权限缺口须登记为扫描缺口。
3. 执行前复核路径在仓库根内、拒绝 reparse 点、文件数与字节与最新 mtime 无漂移。
4. 逐目录删除并持久化进度与终态，支持目录级断点续接。
5. 保留节点全量 SHA 重验、候选范围零残留复核，逻辑体积、分配空间与磁盘窗口净变化分别报告。
6. 写入退役标记，同步白皮书 §11.1 与当日日志。

本轮所有候选的 `approvalPending` 均为 true、`deletesPerformed` 均为 0。

## 6. 风险与代价

- A 组与 B 组退役后，对应轮次的完整逐步训练 RAW 重放输入永久缺失；历史判决与原分母原样保留。
- C 组的去重分配只有 8.69 GiB，逻辑体积不代表可释放量；扣除最终输出与评估级数组后净额可能显著低于预期。
- D 组属发布绑定素材包内部，处置前需确认当前链合同对 `train/raw` 与 `train/checkpoints` 的引用。
- E 组触及当前 AR 主线，误删在途工作区会中断正在进行的 AR 性能验证。
- F 组压缩改变历史审计证据的存储形态，需口径修订批准。

## 7. 下一步

按处置难度与收益排序，建议顺序为：

1. A 组第168项（3.74 GiB）：完成引用核验与冻结后提交逐目录清单待批准。
2. B 组中已结项的 business86 第145—150次与 pack 系列：先做目录内 `held` 与过程数组拆分，再出净额。
3. C 组 27 个数值目录：先做 JSON 键绑定识别，给出扣除保留量后的净额。
4. D 组 22.02 GiB：单独决策。
5. E 组 `.tmp`：先出在途与已结束分类清单。
6. F 组登记压缩：需先决定是否修订口径。
