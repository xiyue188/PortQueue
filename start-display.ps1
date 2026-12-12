# Windows PowerShell 5.1. Start only a verified local selection; never create or reseed a database.
param([switch]$Stop,[switch]$Stage)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$state = Join-Path $PSScriptRoot 'artifacts/defense-data/display-processes.json'
$webPort=5173
$apiPort=5180
$labelPrefix='display'
if ($Stage) {
    $state = Join-Path $PSScriptRoot 'artifacts/defense-data/stage-processes.json'
    $webPort=5174
    $apiPort=5181
    $labelPrefix='stage'
}
$selection = Join-Path $PSScriptRoot 'artifacts/defense-data/current-display.json'
$apiRoot = Join-Path $PSScriptRoot 'src/PortQueue.Api'
$dll = Join-Path $apiRoot 'bin\Release\net8.0\PortQueue.Api.dll'
$buildOutput = @()
if ($Stage) {
    # A running developer API holds its Release assemblies open on Windows.
    $stageBin = Join-Path $PSScriptRoot 'artifacts/defense-data/stage-bin'
    $dll = Join-Path $stageBin 'PortQueue.Api.dll'
    $buildOutput = @('--output',$stageBin)
}
$webRoot = Join-Path $PSScriptRoot 'web/port-queue-web'
$vite = Join-Path $webRoot 'node_modules\vite\bin\vite.js'
function Stop-Owned($entry, $program, $file, $port) {
    $process = Get-Process -Id ([int]$entry.id) -ErrorAction SilentlyContinue
    if (!$process) { return }
    $line = (Get-CimInstance Win32_Process -Filter "ProcessId=$($process.Id)").CommandLine
    if ($process.ProcessName -ne $program -or $process.StartTime.ToUniversalTime().Ticks.ToString() -ne $entry.started -or
        !$line.Contains($file) -or !$line.Contains([string]$port)) { throw "Unrecognized process $($process.Id); left running." }
    Stop-Process -InputObject $process -ErrorAction Stop
    [void]$process.WaitForExit(5000)
}
if ($Stop) {
    if (!(Test-Path -LiteralPath $state)) { throw 'No PortQueue display process record in this checkout.' }
    $saved = [IO.File]::ReadAllText($state) | ConvertFrom-Json
    Stop-Owned $saved.web node $vite $webPort
    Stop-Owned $saved.api dotnet $dll $apiPort
    Write-Host 'PortQueue display stopped.'
    return
}
if (!(Test-Path -LiteralPath $selection)) { throw 'No current-display.json. Select a verified database first.' }
$config = [IO.File]::ReadAllText($selection) | ConvertFrom-Json
$db = $config.database
if ($config.purpose -ne 'display' -or $config.server -ne '(localdb)\PortQueueDev' -or $db -cnotmatch '^PortQueueDefense_\d{8}_\d{6}_[a-f0-9]{8}$') { throw 'Invalid local display selection.' }
$manifest = [IO.File]::ReadAllText((Join-Path $PSScriptRoot "artifacts/defense-data/$db/manifest.json")) | ConvertFrom-Json
if ($manifest.databaseName -ne $db -or $manifest.asOf -ne $config.asOf -or !$manifest.checks.Count -or @($manifest.checks | Where-Object { !$_.passed }).Count) { throw 'Display manifest mismatch.' }
if (!(Test-Path -LiteralPath $vite)) { throw 'Missing Vite. Run pnpm install --frozen-lockfile in the repository root.' }
$ports = [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Port
if ($webPort -in $ports -or $apiPort -in $ports) { throw "$webPort or $apiPort is in use. Existing services left untouched." }
$env:DOTNET_CLI_HOME = Join-Path $PSScriptRoot '.dotnet-cli-home'
$env:NUGET_PACKAGES = Join-Path $PSScriptRoot '.nuget-packages'
dotnet build src/PortQueue.Api -c Release --no-restore --nologo --verbosity quiet -p:EnableProjectDataOnBuild=false @buildOutput
if ($LASTEXITCODE) { throw 'Offline build failed. If packages are missing, run dotnet restore PortQueue.sln with the project package cache first.' }
$env:ASPNETCORE_ENVIRONMENT = $env:DOTNET_ENVIRONMENT = 'Development'
$env:DemoAccounts__Enabled = 'true'
$instance = 'PortQueueDisplay-' + [guid]::NewGuid().ToString('N')
$env:ConnectionStrings__PortQueue = "Server=(localdb)\PortQueueDev;Database=$db;Trusted_Connection=True;TrustServerCertificate=True;Connect Timeout=8;Application Name=$instance"
$env:PORTQUEUE_API_TARGET = "http://127.0.0.1:$apiPort"
$log = Join-Path $PSScriptRoot 'artifacts/defense-data'
function Start-Local($program, $arguments, $directory, $label) {
    Start-Process -FilePath $program -ArgumentList $arguments -WorkingDirectory $directory -WindowStyle Hidden -PassThru -RedirectStandardOutput "$log/$label.log" -RedirectStandardError "$log/$label.err.log"
}
function Process-Record($proc) { @{id=$proc.Id;started=$proc.StartTime.ToUniversalTime().Ticks.ToString()} }
function Assert-DisplayDatabase([int]$apiProcessId) {
    # Same-day snapshots can share all public visit numbers. Verify the API's actual pooled SQL session.
    $connection = [Data.SqlClient.SqlConnection]::new('Server=(localdb)\PortQueueDev;Database=master;Integrated Security=True;Connect Timeout=8')
    try {
        $connection.Open()
        $command = $connection.CreateCommand()
        $command.CommandText = 'SELECT COUNT(*) FROM sys.dm_exec_sessions WHERE host_process_id=@process AND program_name=@app AND database_id=DB_ID(@db)'
        $command.Parameters.Add('@process',[Data.SqlDbType]::Int).Value = $apiProcessId
        $command.Parameters.Add('@app',[Data.SqlDbType]::NVarChar,128).Value = $instance
        $command.Parameters.Add('@db',[Data.SqlDbType]::NVarChar,128).Value = $db
        if ([int]$command.ExecuteScalar() -lt 1) { throw 'Could not verify the API connection to the selected display database.' }
    } finally { $connection.Dispose() }
}
$api = $web = $null
try {
    $api = Start-Local dotnet.exe "`"$dll`" --urls http://127.0.0.1:$apiPort" $apiRoot "$labelPrefix-api"
    $web = Start-Local node.exe "`"$vite`" --host 127.0.0.1 --port $webPort --strictPort" $webRoot "$labelPrefix-web"
    $probe = $manifest.stories | Where-Object storyKey -eq 'REGISTRATION'
    if ($probe.appointmentId -notmatch '^\d+$') { throw 'Missing visit identity.' }
    $ready = $false
    for ($i=0; $i -lt 35; $i++) {
        if ($api.HasExited -or $web.HasExited) { throw "Service exited. Check $log/$labelPrefix-*.log" }
        try { $result = Invoke-RestMethod "http://127.0.0.1:$webPort/api/appointments/$($probe.appointmentId)" -TimeoutSec 2 }
        catch { Start-Sleep -Milliseconds 450; continue }
        if ($result.callNo -ne $probe.callNo) { throw 'Unexpected visit from web proxy.' }
        $ready = $true
        break
    }
    if (!$ready -or $api.HasExited -or $web.HasExited) { throw "No verified visit via web proxy. Check $log/$labelPrefix-*.log" }
    Assert-DisplayDatabase $api.Id
    @{api=(Process-Record $api);web=(Process-Record $web);database=$db} | ConvertTo-Json | Set-Content -LiteralPath $state -Encoding UTF8
    Write-Host "PortQueue: http://127.0.0.1:$webPort/  |  $db  |  $($result.shipName) $($result.callNo)"
    $stopFlag=if ($Stage) { ' -Stage' } else { '' }
    Write-Host "Stop: powershell -NoProfile -ExecutionPolicy Bypass -File .\start-display.ps1 -Stop$stopFlag"
} catch {
    foreach ($child in @($web,$api)) { if ($child -and !$child.HasExited) { Stop-Process -InputObject $child } }
    throw
}
