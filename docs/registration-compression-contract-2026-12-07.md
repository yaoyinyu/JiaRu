# 历史退役登记透明压缩合同（2026-12-07）

## 用途

在不改变任何历史审计证据可见字节的前提下，压缩两份历史退役登记中的 6 个大 JSONL 文件，回收磁盘分配空间。

## 范围

| 登记 | 文件 | 逻辑字节 |
| --- | --- | --- |
| `model/reviews/training-raw-retirement-20261118-v1` | `deletion-events.jsonl` | 1,041,369,280 |
| 同上 | `deletion-progress.jsonl` | 747,788,276 |
| 同上 | `freeze-manifest.jsonl` | 1,291,445,793 |
| `model/reviews/training-raw-retirement-20261204-v1` | `deletion-events.jsonl` | 844,200,066 |
| 同上 | `deletion-progress.jsonl` | 603,137,203 |
| 同上 | `freeze-manifest.jsonl` | 1,048,334,381 |

合计 5,576,274,999 字节（5.193311GiB）。范围外文件一律不动。

## 压缩方式

NTFS 透明压缩（`compact /c`）。文件系统层压缩，读取方看到的路径与字节完全不变，读取器无需任何改动，`freeze-summary.json` 中 `manifestSha256` 等既有绑定天然保持。

## 强制条件

1. **原路径不变**：压缩后文件仍在原路径，文件名与目录结构不变。
2. **可见字节不变**：压缩前后逐文件 SHA-256 必须完全一致，文件长度必须完全一致。
3. **绑定保持**：既有 `completion.json`、`freeze-summary.json` 等对上述文件的 SHA 绑定在压缩后重算仍成立。
4. **真实读取器读通**：压缩后用实际读取方式逐行读取，记录总行数、首行、末行与抽样行的 JSON 解析结果，必须与压缩前一致。
5. **分配空间实测下降**：逐文件用 `FileStandardInfo` 实测分配空间，压缩后必须低于压缩前；下降量逐文件记录。
6. **失败即回滚**：任一文件任一条件不满足，立即对该文件执行 `compact /u` 还原，并复核 SHA-256 与分配空间；回滚结果写入登记。
7. **登记不可覆盖**：登记文件一律用独占创建，已存在即失败，不覆盖既有记录。

## 命令

```
C:\Windows\System32\compact.exe /c /f /q <文件绝对路径>
C:\Windows\System32\compact.exe /u /f /q <文件绝对路径>
```

## 输入

6 个文件的绝对路径；执行前逐文件记录长度、SHA-256、分配空间、硬链接计数、mtime、文件属性、总行数、首行与末行解析结果。

## 输出

登记目录 `model/reviews/registration-compression-20261207-v1/`：

- `pre-state.json`：压缩前逐文件状态。
- `compression-progress.jsonl`：逐文件开始／完成／回滚事件。
- `post-state.json`：压缩后逐文件状态与前后对比。
- `verification-report.json`：全部条件核验结果与 `ok`。
- `space-accounting.json`：逻辑量、分配量与磁盘窗口净变化分列。

## 注意事项

- 逻辑体积不变，压缩只减少分配空间；报告时逻辑量与分配量必须分列。
- 磁盘窗口净变化包含其他文件系统活动，不作为释放收益结论。
- 6 个文件硬链接计数均为 1；执行前若出现多链接或 reparse 点则停止。
- 本合同只覆盖上述 6 个文件，不改变任何规则、阈值、数据角色或发布身份。
- 未经用户在当前任务中明确要求，不执行 `git commit` 或 `git push`。
