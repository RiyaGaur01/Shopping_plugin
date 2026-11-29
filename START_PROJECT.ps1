# START_PROJECT.ps1 - Launch Shopping Plugin AI with backend, worker, and Electron
# This script checks that PostgreSQL, FastAPI and the deadline worker are running,
# starts any missing component, clears ELECTRON_RUN_AS_NODE, and launches the
# Electron desktop UI.

# Helper function to print errors and exit
function Fail-Exit([string]$msg) {
  Write-Host "ERROR: $msg" -ForegroundColor Red
  exit 1
}

# 1. Verify PostgreSQL
Write-Host "Checking PostgreSQL..."

$pgReady = "F:\pgsql\pgsql\bin\pg_isready.exe"

& $pgReady -h 127.0.0.1 -p 5432 -q

if ($LASTEXITCODE -ne 0) {
    Fail-Exit "PostgreSQL not ready on 127.0.0.1:5432."
}

Write-Host "PostgreSQL OK" -ForegroundColor Green
# 2. Verify FastAPI backend (port 8000)
Write-Host "Checking FastAPI backend …"
$backendUp = $false
try {
  $resp = Invoke-WebRequest -Uri http://127.0.0.1:8000/health -UseBasicParsing -TimeoutSec 5 -ErrorAction Stop
  if ($resp.StatusCode -eq 200) { $backendUp = $true }
} catch {}
if (-not $backendUp) {
  Write-Host "FastAPI not running – starting it …"
  $backendProc = Start-Process -FilePath "python" -ArgumentList "-m","uvicorn","app.main:app","--host","127.0.0.1","--port","8000" -WorkingDirectory "f:\Shopping-plugin-ai\backend" -PassThru
  Start-Sleep -Seconds 5
  # Re‑check
  try {
    $resp = Invoke-WebRequest -Uri http://127.0.0.1:8000/health -UseBasicParsing -TimeoutSec 5 -ErrorAction Stop
    if ($resp.StatusCode -ne 200) { Fail-Exit "FastAPI failed to start." }
  } catch { Fail-Exit "FastAPI failed to start (no response)." }
  Write-Host "FastAPI started successfully."
} else {
  Write-Host "FastAPI already running."
}

# 3. Verify deadline worker (looks for a python process running the module)
Write-Host "Checking deadline worker …"
$workerRunning = Get-CimInstance Win32_Process -Filter "Name='python.exe' OR Name='pythonw.exe'" |
    Where-Object { $_.CommandLine -match 'app\.ai\.worker' }
if (-not $workerRunning) {
  Write-Host "Worker not running – starting it …"
  $workerProc = Start-Process -FilePath "python" -ArgumentList "-m","app.ai.worker","--interval","2","--limit","20" -WorkingDirectory "f:\Shopping-plugin-ai\backend" -PassThru
  Start-Sleep -Seconds 2
  # Simple check: ensure the process exists
  $workerRunning = Get-Process -Id $workerProc.Id -ErrorAction SilentlyContinue
  if (-not $workerRunning) { Fail-Exit "Failed to start deadline worker." }
  Write-Host "Worker started."
} else {
  Write-Host "Deadline worker already running."
}

# 4. Clear ELECTRON_RUN_AS_NODE if set
if ($Env:ELECTRON_RUN_AS_NODE) {
  Write-Host "Clearing ELECTRON_RUN_AS_NODE environment variable…"
  Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
}

# 5. Launch Electron desktop app
$electron = "f:\Shopping-plugin-ai\frontend\node_modules\electron\dist\electron.exe"
$main = "f:\Shopping-plugin-ai\frontend\dist-electron\main.cjs"
if (-not (Test-Path $electron)) { Fail-Exit "Electron executable not found at $electron" }
if (-not (Test-Path $main)) { Fail-Exit "Electron main entry not found at $main" }
Write-Host "Launching Electron…"
Start-Process -FilePath $electron -ArgumentList $main -WorkingDirectory "f:\Shopping-plugin-ai\frontend" -NoNewWindow
Write-Host "Electron launched. Close the window when you are finished to end the session."
