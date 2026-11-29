[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [ValidateSet('baseline', 'monitoring')]
  [string]$Phase,
  [Parameter(Mandatory = $true)]
  [ValidateSet('picovoice-porcupine-web', 'sherpa-onnx-wasm-kws', 'vosk-browser-grammar-gate', 'sensory-trulyhandsfree')]
  [string]$Candidate,
  [Parameter(Mandatory = $true)]
  [int]$ChromeProcessId,
  [ValidateRange(15, 3600)]
  [int]$DurationSeconds = 300,
  [ValidateRange(1, 10)]
  [int]$SampleIntervalSeconds = 1,
  [string]$MicConsent = '',
  [string]$OutputPath = 'benchmarks/wake-word/live-results.json'
)

$consentPhrase = 'I_CONSENT_TO_LOCAL_MIC_BENCHMARK'
if ($Phase -eq 'monitoring' -and $MicConsent -ne $consentPhrase) {
  throw "Monitoring samples require -MicConsent $consentPhrase. This script does not start Chrome, install a detector, or request microphone permission."
}

try { $process = Get-Process -Id $ChromeProcessId -ErrorAction Stop } catch { throw 'Chrome process was not found.' }
if ($process.ProcessName -notmatch '^chrome$') { throw 'ChromeProcessId must identify chrome.exe.' }

$os = Get-CimInstance Win32_OperatingSystem
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$sampleCount = [Math]::Floor($DurationSeconds / $SampleIntervalSeconds)
$samples = @()
$started = [DateTimeOffset]::UtcNow
$previousCpu = [double]$process.CPU
$previousAt = [DateTimeOffset]::UtcNow

for ($index = 0; $index -lt $sampleCount; $index++) {
  Start-Sleep -Seconds $SampleIntervalSeconds
  try { $process = Get-Process -Id $ChromeProcessId -ErrorAction Stop } catch { throw 'Chrome exited before collection completed.' }
  $now = [DateTimeOffset]::UtcNow
  $elapsed = ($now - $previousAt).TotalSeconds
  $cpuDelta = [double]$process.CPU - $previousCpu
  $cpuPercent = if ($elapsed -gt 0) { [Math]::Round((100.0 * $cpuDelta / ($elapsed * [Math]::Max(1, $cpu.NumberOfLogicalProcessors))), 3) } else { $null }
  $samples += [ordered]@{
    at_utc = $now.ToString('o')
    chrome_cpu_percent_of_total = $cpuPercent
    working_set_bytes = $process.WorkingSet64
    private_memory_bytes = $process.PrivateMemorySize64
  }
  $previousCpu = [double]$process.CPU
  $previousAt = $now
}

$cpuValues = @($samples | ForEach-Object { $_.chrome_cpu_percent_of_total } | Where-Object { $null -ne $_ })
$memoryValues = @($samples | ForEach-Object { [int64]$_.working_set_bytes })
$result = [ordered]@{
  schema_version = 1
  candidate_id = $Candidate
  phase = $Phase
  consent = if ($Phase -eq 'monitoring') { 'explicit_local_microphone_consent' } else { 'not_required_for_process_baseline' }
  started_at_utc = $started.ToString('o')
  duration_seconds = $DurationSeconds
  sample_interval_seconds = $SampleIntervalSeconds
  sample_count = $samples.Count
  machine = [ordered]@{ os = $os.Caption; os_version = $os.Version; cpu = $cpu.Name; logical_processors = $cpu.NumberOfLogicalProcessors }
  process = [ordered]@{ pid = $ChromeProcessId; name = $process.ProcessName }
  cpu_percent_of_total = [ordered]@{ average = if ($cpuValues.Count) { [Math]::Round((($cpuValues | Measure-Object -Average).Average), 3) } else { $null }; peak = if ($cpuValues.Count) { [Math]::Round((($cpuValues | Measure-Object -Maximum).Maximum), 3) } else { $null } }
  working_set_bytes = [ordered]@{ average = if ($memoryValues.Count) { [int64](($memoryValues | Measure-Object -Average).Average) } else { $null }; peak = if ($memoryValues.Count) { [int64](($memoryValues | Measure-Object -Maximum).Maximum) } else { $null } }
  not_measured = [ordered]@{
    model_load_latency = 'Record from harness event timestamps.'
    detection_latency = 'Record against consented fixture playback; do not infer from this process sampler.'
    network_bytes = 'Export Chrome DevTools Network or NetLog separately.'
    audio_leaves_device = 'Prove with offline run and Network export.'
    battery = 'Use battery telemetry or an external power meter; never infer from CPU percentage.'
    quality = 'Use a separately consented fixture corpus.'
  }
  samples = $samples
}

$directory = Split-Path -Parent $OutputPath
if ($directory) { New-Item -ItemType Directory -Path $directory -Force | Out-Null }
$result | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $OutputPath -Encoding utf8
Write-Output "Wrote $($samples.Count) samples to $OutputPath"
