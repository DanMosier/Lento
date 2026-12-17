<#
.SYNOPSIS
  Installs the OMR engines the benchmark compares, each in its own folder and venv. Read docs/BENCHMARK.md first.

.DESCRIPTION
  Every engine goes to D:\Coding\omr-engines\<name> (set LENTO_ENGINES_DIR to change it), at the exact commit listed
  in lento_bench\engines.json, so a result can always be traced to the code that made it. Nothing here touches Lento's
  own converter or the homr the watcher uses. Running it again only fixes what is missing.

.EXAMPLE
  .\install-engines.ps1                     # the quick-round engines
  .\install-engines.ps1 -All                # every engine in the list
  .\install-engines.ps1 clarity partiscan   # just these
  .\install-engines.ps1 -Cpu                # no graphics card: CPU builds of torch and onnxruntime
#>
param(
  [Parameter(ValueFromRemainingArguments = $true)] [string[]]$Names,
  [switch]$All,
  [switch]$Cpu
)

$ErrorActionPreference = "Continue"
$root = $PSScriptRoot
$python = Join-Path $root ".venv\Scripts\python.exe"
$base = if ($env:LENTO_ENGINES_DIR) { $env:LENTO_ENGINES_DIR } else { "D:\Coding\omr-engines" }
$torchIndex = if ($Cpu) { "https://download.pytorch.org/whl/cpu" } else { "https://download.pytorch.org/whl/cu124" }
$results = [ordered]@{}

if (-not (Get-Command uv -ErrorAction SilentlyContinue)) { Write-Host "uv isn't installed: https://docs.astral.sh/uv/" -ForegroundColor Red; exit 1 }
if (-not (Get-Command git -ErrorAction SilentlyContinue)) { Write-Host "git isn't installed: https://git-scm.com" -ForegroundColor Red; exit 1 }
if (-not (Test-Path $python)) { Write-Host "No .venv in $root (see docs/pc-setup.md)" -ForegroundColor Red; exit 1 }

Write-Host "Lento's benchmark tools (music21, huggingface_hub) into .venv..." -ForegroundColor Cyan
Push-Location $root; uv pip install -e ".[bench]" --python $python | Out-Host; Pop-Location

$list = (& $python -m lento_bench.cli engines-json | Out-String) | ConvertFrom-Json
New-Item -ItemType Directory -Force -Path $base | Out-Null

function Run([string]$what, [scriptblock]$block) {
  Write-Host "    $what" -ForegroundColor DarkGray
  & $block 2>&1 | ForEach-Object { "      $_" } | Out-Host
  if ($LASTEXITCODE -ne 0) { throw "$what failed (exit $LASTEXITCODE)" }
}

foreach ($prop in $list.PSObject.Properties) {
  $name = $prop.Name; $e = $prop.Value
  if ($e.kind -ne "cli") { continue }
  if ($Names) { if ($name -notin $Names) { continue } }
  elseif (-not $All -and $e.round -ne "quick") { continue }

  Write-Host ""
  Write-Host "=== $name ===" -ForegroundColor Cyan
  $dir = Join-Path $base $e.dir
  $py = Join-Path $dir ".venv\Scripts\python.exe"
  try {
    if (-not (Test-Path (Join-Path $dir ".git"))) { Run "clone $($e.repo)" { git clone --quiet $e.repo $dir } }
    Push-Location $dir
    try {
      Run "fetch" { git fetch --quiet origin }
      Run "checkout $($e.commit.Substring(0, 8))" { git -c advice.detachedHead=false checkout --quiet --force $e.commit }
      if (-not (Test-Path $py)) { Run "venv (Python 3.12)" { uv venv --quiet --python 3.12 .venv } }
      switch ($e.install) {
        "homr" {
          $extra = if ($Cpu) { "cpu" } else { "cuda" }
          Run "install homr [$extra]" { uv pip install --python $py -e ".[$extra]" }
          if ($e.patch_model) {
            $cfg = "homr\transformer\configs.py"
            $text = Get-Content $cfg -Raw
            $text = $text -replace 'model_name = "pytorch_model_[0-9a-f_-]+"', "model_name = `"$($e.patch_model)`""
            Set-Content $cfg $text -NoNewline
            Write-Host "    model set to $($e.patch_model)" -ForegroundColor DarkGray
          }
          Run "download homr's models" { & $py -m homr.main --init }
        }
        "requirements" {
          if (Select-String -Path requirements.txt -Pattern "^torch" -Quiet) {
            Run "torch ($(if ($Cpu) {'CPU'} else {'CUDA 12.4'}))" { uv pip install --python $py torch torchvision --index-url $torchIndex }
          }
          Run "requirements.txt" { uv pip install --python $py -r requirements.txt }
          if ($name -eq "partiscan" -and -not $Cpu) { Run "onnxruntime-directml (graphics card)" { uv pip install --python $py onnxruntime-directml } }
        }
        "editable" {
          if (Select-String -Path pyproject.toml -Pattern '"torch' -Quiet) {
            Run "torch ($(if ($Cpu) {'CPU'} else {'CUDA 12.4'}))" { uv pip install --python $py torch torchvision --index-url $torchIndex }
          }
          Run "install" { uv pip install --python $py -e . huggingface_hub }
        }
      }
      if ($name -eq "copista-28m") {
        Run "download copista-28m weights" { & $py -c "from huggingface_hub import snapshot_download as d; d('kobimusic/copista-28m', allow_patterns=['*.pt'], local_dir='models')" }
      }
      if ($name -eq "sheet-music-scanner") {
        Run "download the scanner's weights" { & $py -c "from sheet_model.hub import load; load()" }
      }
      $results[$name] = "ready"
    } finally { Pop-Location }
  } catch {
    Write-Host "    $_" -ForegroundColor Red
    $results[$name] = "FAILED: $_"
  }
}

Write-Host ""
Write-Host "=== Summary ===" -ForegroundColor Cyan
foreach ($r in $results.GetEnumerator()) {
  $color = if ($r.Value -eq "ready") { "Green" } else { "Red" }
  Write-Host ("  {0,-22} {1}" -f $r.Key, $r.Value) -ForegroundColor $color
}
Write-Host ""
Write-Host "Next: .\run-tests.ps1 engines      (builds the benchmark if needed, then the quick round)"
