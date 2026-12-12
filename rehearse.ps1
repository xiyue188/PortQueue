# One explicit new run, or resume the selected run. Does not touch the developer service.
param([switch]$New,[switch]$Defense)
$ErrorActionPreference='Stop'
Set-Location -LiteralPath $PSScriptRoot
$root=Join-Path $PSScriptRoot 'artifacts/defense-data'
$selection=Join-Path $root 'current-display.json'
$state=Join-Path $root 'stage-processes.json'
$now=[DateTimeOffset]::UtcNow.ToOffset([TimeSpan]::FromHours(8))
if ($Defense -and (!$New -or $now.ToString('yyyy-MM-dd') -ne '2026-12-14' -or $now.Hour -lt 12 -or $now.Hour -ge 14)) {
    throw 'Use -New -Defense only on 2026-12-14 from 12:00 to 13:59 Beijing time.'
}
if ($New) {
    if (!$Defense -and $now.ToString('yyyy-MM-dd') -eq '2026-12-14' -and $now.Hour -ge 12 -and $now.Hour -lt 14) {
        throw 'Defense window: use rehearse.ps1 without -New to resume the verified session.'
    }
    $day=$now.ToString('yyyy-MM-dd')
    $start=$now.ToString('HH:mm')
    $finish=$now.AddMinutes(30).ToString('HH:mm')
    if ($Defense) { $start='13:30'; $finish='14:00' }
    elseif ($now.Hour -eq 23 -and $now.Minute -ge 15) { throw 'Start a same-day session before 23:15, or after midnight.' }
    elseif ($now.Hour -eq 23) { $finish='23:59' }
    $previous=if (Test-Path -LiteralPath $selection) { [IO.File]::ReadAllText($selection) }
    $ports=[Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Port
    if ((5174 -in $ports -or 5181 -in $ports) -and !(Test-Path -LiteralPath $state)) { throw 'Unmanaged stage ports already in use.' }
    & .\database\prepare-defense-data.ps1 -TargetDate $day -DefenseStartTime $start -DefenseEndTime $finish -SetDisplay
    try {
        if (Test-Path -LiteralPath $state) { & .\start-display.ps1 -Stage -Stop }
        & .\start-display.ps1 -Stage
    } catch {
        if ($previous) { [IO.File]::WriteAllText($selection,$previous,[Text.UTF8Encoding]::new($false)) }
        throw
    }
} else {
    $ports=[Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Port
    if (5174 -in $ports -or 5181 -in $ports) {
        $running=[IO.File]::ReadAllText($state) | ConvertFrom-Json
        foreach ($item in @($running.web,$running.api)) {
            if ((Get-Process -Id $item.id).StartTime.ToUniversalTime().Ticks.ToString() -ne $item.started) { throw 'Unexpected process at stage ports.' }
        }
        Write-Host 'PortQueue: http://127.0.0.1:5174/'
    } else { & .\start-display.ps1 -Stage }
}
& .\show-visit.ps1
