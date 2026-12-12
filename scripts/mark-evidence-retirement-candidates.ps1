# 过程证据自动退役标记（只标记，不删除）
# 规则依据：docs/agent-rules/evidence-replay.md「过程证据自动退役标记（2026-12-11 用户批准）」
# 判定口径：
#   1) 轮次落后：目录名可解析出调整项号，且 项号 <= 当前最大项号 - LagItems（默认 10）
#   2) 过程型子目录：raw / training-raw / events / checkpoints / gradients / strips / features /
#      focused / encoder / train / run / buffers / captures / arrays / preflight-raw
#   3) 引用核验：**必须**提供由修正版核验脚本产出的来源分类结果（-VerifiedSourcesCsv）。
#      本脚本自带的引用扫描只覆盖在途目录、docs 与 dev-log，且路径解析不兼容带盘符绝对路径，
#      会把被其他轮次报告或既有退役登记引用的目录误判为零引用（2026-12-11 批次2a 已因此误删
#      1,647 个已登记保留节点）。未提供核验结果时本脚本拒绝标记。
# 无法解析项号的目录不自动标记，留给人工判断。
# 默认 dry-run；加 -Write 才写入标记登记（追加，不覆盖）。

param(
  [string]$Root = 'E:\AI Project\Codex\JiaRu',
  [int]$LagItems = 10,
  [switch]$Write,
  [string]$MarkerFile = '',
  [Parameter(Mandatory = $true)][string]$VerifiedSourcesCsv
)

$ErrorActionPreference = 'Stop'
Set-Location $Root

if (-not (Test-Path -LiteralPath $VerifiedSourcesCsv)) {
  throw "缺少引用核验结果: $VerifiedSourcesCsv（请先运行 model/training/oneoff/reverify-candidates-20261211-v2.ps1 与 classify-candidate-sources-20261211.ps1）"
}
$verified = @{}
foreach ($r in (Import-Csv -LiteralPath $VerifiedSourcesCsv)) { $verified[$r.Path] = $r }

if (-not $MarkerFile) { $MarkerFile = Join-Path $Root 'model\reviews\evidence-retirement-markers.jsonl' }

$procSubs = @('raw','training-raw','events','checkpoints','gradients','strips','features','focused','encoder','train','run','buffers','captures','arrays','preflight-raw')

function Get-ItemNo([string]$Name) {
  if ($Name -match 'model-adjustments-(\d+)-') { return [int]$matches[1] }
  if ($Name -match '^native(\d+)-') { return [int]$matches[1] }
  if ($Name -match '-(\d{3})-2026') { return [int]$matches[1] }
  return $null
}

$tops = @()
foreach ($base in @('model\reports','model\reviews')) {
  $tops += Get-ChildItem -LiteralPath $base -Directory -Force -ErrorAction SilentlyContinue | ForEach-Object {
    [pscustomobject]@{ Base = ($base -replace '\\','/'); Top = $_.Name; Path = $_.FullName; ItemNo = (Get-ItemNo $_.Name) }
  }
}
$maxItem = ($tops | Where-Object { $null -ne $_.ItemNo } | Measure-Object ItemNo -Maximum).Maximum
if ($null -eq $maxItem) { throw '无法解析当前最大项号' }
$threshold = $maxItem - $LagItems
Write-Output "当前最大项号: $maxItem  标记阈值: <= $threshold"

$candidates = @()
foreach ($t in $tops) {
  if ($null -eq $t.ItemNo) { continue }
  if ($t.ItemNo -gt $threshold) { continue }
  foreach ($sub in $procSubs) {
    $p = Join-Path $t.Path $sub
    if (Test-Path -LiteralPath $p) {
      $files = Get-ChildItem -LiteralPath $p -Recurse -Force -File -ErrorAction SilentlyContinue
      $bytes = ($files | Measure-Object Length -Sum).Sum
      if ($null -eq $bytes) { $bytes = 0 }
      $candidates += [pscustomobject]@{
        base = $t.Base; top = $t.Top; sub = $sub; itemNo = $t.ItemNo
        files = @($files).Count; bytes = [long]$bytes
        relPath = "$($t.Base)/$($t.Top)/$sub"
      }
    }
  }
}
Write-Output "轮次落后且含过程子目录的候选: $($candidates.Count)"

# 引用核验：只接受修正版核验结果，不再自行扫描
$marked = @()
$rejected = @()
foreach ($c in $candidates) {
  $key = "$($c.top)|$($c.sub)"
  $v = $verified[$c.relPath]
  if ($null -eq $v) { $rejected += [pscustomobject]@{ relPath = $c.relPath; reason = '未纳入核验范围' }; continue }
  if ($v.IsInput -eq 'True') { $rejected += [pscustomobject]@{ relPath = $c.relPath; reason = '输入/素材类路径' }; continue }
  if ($v.Mandatory -eq 'True') { $rejected += [pscustomobject]@{ relPath = $c.relPath; reason = '被退役登记或其他轮次业务文件引用' }; continue }
  $marked += $c
}
$totalBytes = ($marked | Measure-Object bytes -Sum).Sum
if ($null -eq $totalBytes) { $totalBytes = 0 }
Write-Output "经核验可标记条目: $($marked.Count)  合计 GB: $([math]::Round($totalBytes/1GB,3))"
Write-Output "核验后拒绝条目: $($rejected.Count)"

$outDir = Join-Path $Root ("model\reviews\evidence-retirement-candidates-" + (Get-Date -Format 'yyyyMMdd') + "-v1")
if (-not (Test-Path -LiteralPath $outDir)) { New-Item -ItemType Directory -Path $outDir | Out-Null }
$marked | Export-Csv -LiteralPath (Join-Path $outDir 'candidates.csv') -NoTypeInformation -Encoding UTF8
$marked | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $outDir 'candidates.json') -Encoding UTF8
Write-Output "候选清单已写入: $outDir"

if ($Write) {
  $stamp = (Get-Date).ToString('o')
  foreach ($c in $marked) {
    $obj = [pscustomobject]@{
      markedAt = $stamp; relPath = $c.relPath; itemNo = $c.itemNo
      files = $c.files; bytes = $c.bytes
      rule = "itemNo<=$threshold 且经修正版引用核验确认无退役登记/跨轮次业务引用"; action = 'mark-only'
    }
    Add-Content -LiteralPath $MarkerFile -Value ($obj | ConvertTo-Json -Compress) -Encoding UTF8
  }
  Write-Output "标记登记已追加: $MarkerFile （$($marked.Count) 条）"
} else {
  Write-Output 'dry-run：未写入标记登记（加 -Write 才写入）'
}
