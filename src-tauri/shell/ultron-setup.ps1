# Installs what the Ultron panel of Ami Terminal needs: uv, Ollama, OpenUltron and a model.
# Everything of OpenUltron goes to ~/.ami/openultron. Safe to run again.
param([string]$Model = 'qwen3.5:4b')
$ErrorActionPreference = 'Stop'
$env:UV_HTTP_TIMEOUT = '300' # slow connections

$commit = '56ff703b5d535917b244045566f8f727edfe9e25'
$dir = Join-Path $HOME '.ami/openultron'
function Test-Exit { if ($LASTEXITCODE) { throw "The last step failed with code $LASTEXITCODE" } }

if (-not (Get-Command uv -ErrorAction SilentlyContinue)) { winget install --id astral-sh.uv -e; Test-Exit }
if (-not (Get-Command ollama -ErrorAction SilentlyContinue)) { winget install --id Ollama.Ollama -e; Test-Exit }
# Programs installed just now are only in the saved PATH.
$env:PATH = @([Environment]::GetEnvironmentVariable('PATH', 'Machine'), [Environment]::GetEnvironmentVariable('PATH', 'User')) -join ';'

Write-Host "Installing OpenUltron in $dir"
New-Item -ItemType Directory -Force $dir | Out-Null
$archive = Join-Path $env:TEMP 'openultron.tar.gz'
$ProgressPreference = 'SilentlyContinue'
Invoke-WebRequest -UseBasicParsing "https://github.com/codeWithNitish01/OpenUltron/archive/$commit.tar.gz" -OutFile $archive
& "$env:SystemRoot\System32\tar.exe" -xzf $archive -C $dir --strip-components 1; Test-Exit
Remove-Item $archive
Push-Location $dir
try { uv sync --frozen --no-dev --extra server --extra speech; Test-Exit
  Write-Host 'Installing speech recognition'
  $env:HF_HOME = Join-Path $HOME '.ami/speech'
  & .venv/Scripts/python.exe -c "from faster_whisper import WhisperModel; WhisperModel('base.en', device='cpu', compute_type='int8')"; Test-Exit
  $env:OPENJARVIS_HOME = Join-Path $HOME '.ami/ultron-data'
  & .venv/Scripts/python.exe -c "import sys; from ultron.voice_id import ensure_model; sys.exit(not any(ensure_model() for _ in range(5)))"; Test-Exit
  Write-Host 'Installing the voice'
  uv pip install --python .venv/Scripts/python.exe kokoro-onnx==0.6.1; Test-Exit
} finally { Pop-Location }
$voice = Join-Path $HOME '.ami/speech/kokoro'
New-Item -ItemType Directory -Force $voice | Out-Null
$files = @{
  'voices-v1.0.bin' = 'bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d'
  'kokoro-v1.0.onnx' = '7d5df8ecf7d4b1878015a32686053fd0eebe2bc377234608764cc0ef3636a6c5'
}
foreach ($name in $files.Keys) {
  $file = Join-Path $voice $name
  if ((Test-Path $file) -and (Get-FileHash $file).Hash -eq $files[$name]) { continue }
  foreach ($i in 1..5) {
    & "$env:SystemRoot\System32\curl.exe" -fL -C - -o "$file.part" "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/$name"
    if (-not $LASTEXITCODE) { break }
    Start-Sleep 3
  }
  Test-Exit
  if ((Get-FileHash "$file.part").Hash -ne $files[$name]) { Remove-Item "$file.part"; throw "$name is damaged, run this again" }
  Move-Item -Force "$file.part" $file
}

$server = $null
try { Invoke-WebRequest -UseBasicParsing http://127.0.0.1:11434 | Out-Null } catch {
  $server = Start-Process ollama -ArgumentList serve -WindowStyle Hidden -PassThru
  Start-Sleep 3
}
try {
  # A stalled download goes on from where it stopped.
  foreach ($i in 1..5) { ollama pull $Model; if (-not $LASTEXITCODE) { break }; Start-Sleep 3 }
  Test-Exit
} finally { if ($server) { Stop-Process $server } }
Write-Host 'Done. Click the Ami window and ask Ultron something.'
