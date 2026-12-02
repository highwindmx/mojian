param([string]$mode = "htmlimage", [int]$budget = 9000)
$edge = "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
$tmp = Join-Path $env:TEMP "edge-uidiag"
$dom = Join-Path $env:TEMP "uidiag-dom.txt"
$err = Join-Path $env:TEMP "uidiag-err.txt"
if (Test-Path $dom) { Remove-Item $dom -Force }
$p = Start-Process -FilePath $edge -ArgumentList @("--headless=new", "--disable-gpu", "--no-first-run", "--user-data-dir=$tmp", "--virtual-time-budget=$budget", "--dump-dom", "http://127.0.0.1:8898/uidiag.html?mode=$mode") -RedirectStandardOutput $dom -RedirectStandardError $err -PassThru -NoNewWindow
$p.WaitForExit(60000) | Out-Null
$line = (Select-String -Path $dom -Pattern 'data-diag').Line
if ($line -and $line -match 'data-diag="([^"]*)"') { $matches[1] -replace '&quot;', '"' } else { "NO DIAG (exit=$($p.ExitCode))" }
