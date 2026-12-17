<#
.SYNOPSIS
  Pauses the OMR engine benchmark (lento-bench). Read docs/BENCHMARK.md.

.DESCRIPTION
  The page being read is stopped within a few seconds and read again later, so the graphics card is free almost at
  once. Nothing already done is lost. The run waits (the window stays open) until resume-benchmark.ps1.
  It also pauses by itself while a game runs, while the watcher has conversions waiting, and while something else
  is using the graphics card.

.EXAMPLE
  .\pause-benchmark.ps1
#>
$python = Join-Path $PSScriptRoot ".venv\Scripts\python.exe"
& $python -m lento_bench.cli pause
