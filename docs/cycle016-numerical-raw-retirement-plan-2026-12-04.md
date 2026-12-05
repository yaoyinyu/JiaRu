# cycle016 已结项数值诊断中间 RAW 退役候选清单（2026-12-04）

状态：**用户已批准（2026-12-04 交互确认），已执行完毕**。执行器 `model/training/oneoff/retire-cycle016-numerical-20261204-v1.py`，登记 `model/reviews/cycle016-numerical-retirement-20261204-v1/`（completion ok=true，40,140 文件退役、64,117 保留文件全量 SHA 重验通过）；批准时原文字节快照见登记 plan-as-approved-20261204.md。

## 1. 口径依据

- 2026-11-18 用户批准的分层保留口径（[冻结证据与重放](agent-rules/evidence-replay.md)「捕获保留与存储维护」）。
- 2026-12-04 用户批准的两项修订：①退役登记只记录重要训练节点，退役 bulk 只留目录级汇总；②数学诊断证据默认只保留重要节点，旧合同「RAW 全量保存」废止，已结项诊断（非发布绑定、在途合同与发布链零引用其过程数组）的存量全量中间 RAW 经批准可退役，其报告、判决、最终 RAW 与必要边界保留。
- 本轮对象：`model/reviews` 下 cycle016-* 已结项数值诊断目录（2026 年 10—11 月旧模型身份 native 数值链诊断）。当前链（business86 第 137—148 次、pack-v2、634 甲真值 v5/范围 v3）对其过程数组零引用。
- 「必要边界」本轮口径：每输入最终两头输出（mask/presence）与数学分支最终阶段数组（finalMaskAdd64/mask32 等）；中间层/中间阶段数组为可退役过程 RAW。

## 2. 分类与处置

| 类别 | 判定 | 处置 |
| --- | --- | --- |
| 发布绑定/在途 | 素材包 cycle016-wevis-real-material-v1（38.97GB，含 stage-a-v1 生产源权重；onnx-verification.json 与 40 份当前链合同引用） | 整目录保留，本轮不动（其 21.8GB 训练 RAW 另行单独决策） |
| 在途引用命中（5 目录） | native-boundary-head-feasibility-v1、conditional-model-feasibility-v1/v2（business86-grid-aligned 文档快照引用）、full118-presence-observation-v1（docs/issue-report-2026-10-16.md）、convex-native-assets-v1（model/training/prepare-reviewed-mask-wasm-control.py） | 保留 |
| 评估级全保留（15 目录） | 全部 .bin 均为最终两头输出（internal-val-learned/control、convex-native-learned/control、native-joint-fullmodel-learned/control、first-gn-fullmodel-learned/control、full118/full84/convex control-reference、native-trained-precision-v2、native-trained-ort-ablation、native-trained-browser-v1、cuda-affine-learned） | 保留 |
| 最终输出绑定待逐个确认（27 目录，约 14.65GB） | operators/precision-trace/first-gn-original/patched/gn-decomposition/tail-conv-decomposition/packing/coordinate-preflight 等，最终输出按 JSON 键绑定、文件名规则无法识别 | 本轮不动，逐个确认绑定后另批 |
| 可退役（43 目录） | §4 清单，.bin 为主要构成且在途引用零命中 | 仅退役中间 .bin，其余全部保留 |

## 3. 退役/保留规则（每个候选目录统一适用）

- 退役：任意深度文件名不含最终输出语义的 `.bin` 文件（中间层/中间阶段数组）。
- 保留：全部非 `.bin` 文件（报告/计划/终态/事件 JSON、.onnx、.pt、.html、.js、.md、日志等）；文件名匹配 `-mask.bin$`、`-presence.bin$`、`final`、`mask32`、`presence32`（不区分大小写）的 `.bin`。
- 每个候选目录的保留 .bin 已抽样核对为最终两头/最终阶段输出（逐目录样例见 `.tmp/cycle016-retire-scan-20261204.csv` 的 keep_bin_sample 列）。

## 4. 退役候选（43 目录，2026-12-04 只读扫描实测）

| # | 目录（model/reviews 下） | 退役文件数 | 退役字节 | 保留文件数 | 保留字节 |
| --- | --- | --- | --- | --- | --- |
| 1 | cycle016-native-trained-layerwise-v1 | 6324 | 11614238448 | 478 | 44755712 |
| 2 | cycle016-reviewed-upstream-math-v1 | 1332 | 9967572336 | 1851 | 91185305 |
| 3 | cycle016-reviewed-feature-cross-v1 | 1184 | 8165525360 | 1703 | 89666089 |
| 4 | cycle016-native-trained-browser-layerwise-v2 | 3534 | 7278701736 | 4227 | 32542216 |
| 5 | cycle016-reviewed-decoder-math-v1 | 888 | 4561431408 | 1407 | 88926207 |
| 6 | cycle016-native-observation-cuda-v1 | 2294 | 4396947740 | 300 | 16035446 |
| 7 | cycle016-native-trained-browser-layerwise-v1 | 2923 | 4345667332 | 210 | 4872138 |
| 8 | cycle016-native-decoder-counterfactual-v1 | 816 | 4016174400 | 1293 | 78074117 |
| 9 | cycle016-native-tail-counterfactual-v1 | 952 | 2578284800 | 1293 | 53469138 |
| 10 | cycle016-firstblock-fidelity-v1 | 108 | 2157896448 | 369 | 52782639 |
| 11 | cycle016-native-observation-synthetic-trace-v1 | 372 | 1976880888 | 322 | 6814630 |
| 12 | cycle016-firstblock-fidelity-v2 | 81 | 1618422336 | 329 | 41497616 |
| 13 | cycle016-full84-mask-observation-v1 | 348 | 1532713106 | 690 | 34653640 |
| 14 | cycle016-encoder-fidelity-v2 | 108 | 1258332416 | 369 | 52804668 |
| 15 | cycle016-encoder2-fidelity-v1 | 108 | 1078109184 | 370 | 52819153 |
| 16 | cycle016-gn-affine-fidelity-v1 | 81 | 808581888 | 331 | 41503036 |
| 17 | cycle016-native-trained-resize-repair-v1 | 136 | 594151936 | 621 | 40809113 |
| 18 | cycle016-reviewed-encoder-cross-math-v1 | 148 | 448622592 | 5847 | 45994360 |
| 19 | cycle016-reviewed-deep-decoder-math-v1 | 148 | 448622592 | 5847 | 45357110 |
| 20 | cycle016-reviewed-full-enc3-math-v1 | 148 | 222620672 | 7919 | 51122987 |
| 21 | cycle016-reviewed-enc3-chain-math-v1 | 148 | 222620672 | 7327 | 49604175 |
| 22 | cycle016-native-dual-path-feasibility-v1 | 468 | 211816672 | 147 | 6847795 |
| 23 | cycle016-native-context-feasibility-v1 | 468 | 211816672 | 102 | 6445561 |
| 24 | cycle016-learned-train154-deployment-v1 | 154 | 181131744 | 1249 | 93375183 |
| 25 | cycle016-full118-native-assets-v1 | 236 | 148956736 | 241 | 39204963 |
| 26 | cycle016-presence-reductions-v1 | 90 | 91253992 | 227 | 30214702 |
| 27 | cycle016-full84-native-assets-v1 | 168 | 64039536 | 173 | 17880836 |
| 28 | cycle016-native-trained-export-v1 | 68 | 49582400 | 274 | 25515374 |
| 29 | cycle016-full118-native-route-learned-v2 | 2006 | 39338184 | 1778 | 114404039 |
| 30 | cycle016-full118-native-route-control-v2 | 2006 | 39338184 | 1778 | 114403652 |
| 31 | cycle016-full118-native-route-control-v1 | 1997 | 34309044 | 1135 | 71227354 |
| 32 | cycle016-native-coordinate-route-learned-v2 | 1428 | 17171964 | 1268 | 49973128 |
| 33 | cycle016-native-coordinate-route-control-v1 | 1428 | 17171964 | 1268 | 49973106 |
| 34 | cycle016-native-coordinate-route-control-v2 | 1428 | 17171964 | 1268 | 49972434 |
| 35 | cycle016-full84-route-control-v1 | 1428 | 17171964 | 1270 | 49906877 |
| 36 | cycle016-full84-route-learned-v1 | 1428 | 17171964 | 1268 | 49906123 |
| 37 | cycle016-two-head-route-control-v1 | 1258 | 15084044 | 1120 | 43886915 |
| 38 | cycle016-two-head-route-learned-v1 | 1258 | 15084044 | 1118 | 43886201 |
| 39 | cycle016-native4-worker-learned-v1 | 17 | 1111823 | 1031 | 64429274 |
| 40 | cycle016-native4-worker-control-v1 | 17 | 1107865 | 1034 | 64884972 |
| 41 | cycle016-f64-presence-full118-learned-v1 | 16 | 1090652 | 1274 | 87555510 |
| 42 | cycle016-f64-presence-full118-control-v1 | 16 | 1086491 | 1278 | 86975332 |
| 43 | cycle016-learned-moments-v1 | 576 | 9216 | 713 | 30781979 |

合计：退役 40140 文件 / 70484135409 字节（70.48GB）；保留 64117 文件 / 2206940805 字节（2.21GB）。

## 5. 引用复核（2026-12-04 实测）

- 方法：`rg --no-ignore` 全仓提取 cycle016-* 引用（model/reports、model/exports、public/models、scripts、tests、src、model/training、docs），2,133,641 条命中、3,913 个目录名 token，按在途代码/发布链/当前链报告/非归档文档/通用工具与历史报告/oneoff 分类（明细 `.tmp/cycle016-refs-summary-20261204.json`）。
- 43 个候选：scripts/tests/src、model/exports、public/models、当前链报告（business86/pack-v2/model-adjustments/native-634-count-bound/v136/completion/release/truth-index/dataset/materialize/nail-texture-progress）、非归档 docs、model/training 通用工具 **零命中**。
- 当前链报告对 cycle016 的引用仅落在素材包与标注/评估级目录：business86-grid-aligned-execution（1268 条，标注血缘与文档快照）、strong-contour-spatial-sampling-v3 与 pack-v2-stage-a-paired-v8 仅引用素材包。
- 历史引用：各候选被 19—30 个历史 oneoff 诊断/重放脚本引用（`model/training/oneoff/`，已 gitignore）；退役后这些脚本的完整重放如实输出输入缺失失败并保留，历史判决与原分母原样保留。
- 已知缺口：rg 对 model/reports 下 margin-undo-selftest-33qbx88t、margin-undo-selftest-namf4ys5 两个目录拒绝访问（os error 5）未能读取；两者为 margin-undo 自测夹具目录，与数值诊断绑定无关，如实记录。

## 6. 执行流程（轻量登记，2026-12-04 修订口径）

1. **scan**：重枚举候选，按 §3 规则逐文件复算退役/保留清单与字节，与本清单核对；候选目录终态变化即剔除。
2. **freeze**：保留重要节点 64117 个文件逐文件 SHA-256（路径/字节/SHA）；退役候选只记录目录级汇总（路径/文件数/总字节/扫描时间）。写入不可覆盖退役登记；批准时本计划原文字节快照入登记并绑定 SHA。
3. **precheck**：冻结后零新写入（最新 mtime 不晚于冻结开始）、git 零跟踪、越界/reparse 拒绝、在途引用复核。
4. **delete**：每候选目录一路顺序流、跨目录并行；目录级进度与终态持久化，支持目录级断点续接；退役文件 size+mtime 漂移守卫，漂移即 held 保留。
5. **verify**：保留节点全量 SHA 重验；退役范围零残留；分别报告逻辑体积、实际分配空间、登记产物新增占用与磁盘净增。
6. **退役标记**：各候选目录写入 `NUMERICAL-PROCESS-RETIRED.json`（范围、日期、批准依据、登记路径）。
7. **文档同步**：白皮书 §11.1 版本顺延，当日 dev-log 记录版本标记与登记 SHA。

## 7. 代价与风险

- 43 个已结项诊断永久失去中间数组完整重放能力；其结论仍可由保留的报告、判决与最终输出复核。
- 发布链与在途训练零影响（§5 引用核查通过）；素材包、评估级与在途引用目录整目录保留。
- 登记占用预计 MB 级（约 15—25MB），符合修订后只记录重要节点的口径。
- 若未来质疑某诊断「中间过程是否按记录发生」，只能依据报告与事件 JSON 汇总，无法逐数组独立复核——此为本口径的已接受代价。

## 8. 验证方式

冻结保留节点 SHA 与 scan 实测一致；引用核查零命中；执行后保留路径 SHA 全量重验 ok=true；退役范围零残留；磁盘净增与逻辑/分配体积分别报告。
