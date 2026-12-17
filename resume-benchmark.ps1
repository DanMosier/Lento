<#
.SYNOPSIS
  Lets a paused OMR engine benchmark go on (after pause-benchmark.ps1). It picks up within half a minute.

.DESCRIPTION
  If the benchmark window was closed or the PC restarted, start the run again instead, with the same run name, and it
  carries on where it stopped:  .\run-tests.ps1 engines --continue

.EXAMPLE
  .\resume-benchmark.ps1
#>
$python = Join-Path $PSScriptRoot ".venv\Scripts\python.exe"
& $python -m lento_bench.cli resume
