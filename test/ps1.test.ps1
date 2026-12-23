# Checks the marks of src-tauri/shell/ami.ps1 without a window:
# pwsh -NoProfile -File test/ps1.test.ps1, also with Windows PowerShell 5.1.
$ErrorActionPreference = 'Stop'
function global:prompt { 'own> ' }
function global:PSConsoleHostReadLine { "echo 'x y'; 1" }
$out = New-Object IO.StringWriter
$screen = [Console]::Out
[Console]::SetOut($out)
Invoke-Expression (Get-Content -Raw -Encoding UTF8 -LiteralPath "$PSScriptRoot/../src-tauri/shell/ami.ps1")
$line = PSConsoleHostReadLine
[Console]::SetOut($screen)
$esc = [string][char]27
function Expect($What, $Ok, $Seen) {
    if (-not $Ok) { Write-Host "FAILED: $What. Seen: $("$Seen".Replace($esc, 'ESC'))"; exit 1 }
    Write-Host "ok: $What"
}
Expect 'the line is passed on' ($line -eq "echo 'x y'; 1") $line
Expect 'shell and history file' ($out.ToString() -match "$esc\]7133;[\d.]+;S;PowerShell;") $out
Expect 'command start' ($out.ToString() -match "$esc\]133;C;aid=[\d.]+;cmdline_url=echo%20(%27|')x%20y(%27|')%3B%201") $out
$dir = Join-Path ([IO.Path]::GetTempPath()) "ami ps $PID"
$null = New-Item -ItemType Directory $dir
try {
    Set-Location $dir
    $null = 1
    $good = prompt
    Expect 'success, folder and the own prompt' ($good -match "$esc\]133;D;0;aid=[\d.]+.*$esc\]133;A;.*$esc\]7;file://[^/]*/.*ami%20ps%20$PID.*own> $esc\]133;B;") $good
    Get-Item "$dir/none" -ErrorAction SilentlyContinue
    $bad = prompt
    Expect 'failure' ($bad -match "$esc\]133;D;1;") $bad
    & (Get-Process -Id $PID).Path -NoProfile -Command 'exit 7'
    $seven = prompt
    Expect 'exit code of a program' ($seven -match "$esc\]133;D;7;" -and $LASTEXITCODE -eq 7) $seven
} finally {
    Set-Location $PSScriptRoot
    Remove-Item -Recurse $dir
}
exit 0
