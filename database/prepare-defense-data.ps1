# Creates an independent, dated rehearsal snapshot. Never drops, resets or reuses a database.
# Windows PowerShell 5.1 compatible; all SQL sources remain authoritative in database/.
# -VerifyDatabase reads existing facts; -SetDisplay selects only after successful verification.
[CmdletBinding(DefaultParameterSetName = 'Create')]
param(
    [string]$Server = '(localdb)\PortQueueDev',
    [Parameter(ParameterSetName = 'Create')]
    [datetime]$TargetDate = '2026-12-14',
    [Parameter(ParameterSetName = 'Create')]
    [ValidatePattern('^(?:[01][0-9]|2[0-3]):[0-5][0-9]$')]
    [string]$DefenseStartTime = '13:30',
    [Parameter(ParameterSetName = 'Create')]
    [ValidatePattern('^(?:[01][0-9]|2[0-3]):[0-5][0-9]$')]
    [string]$DefenseEndTime = '14:00',
    [switch]$SetDisplay,
    [Parameter(ParameterSetName = 'Create')]
    [string]$ApiDll,
    [Parameter(Mandatory = $true, ParameterSetName = 'Verify')]
    [ValidatePattern('^PortQueueDefense_[0-9]{8}_[0-9]{6}_[a-f0-9]{8}$')]
    [string]$VerifyDatabase
)
$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path $PSScriptRoot -Parent
# The defense window describes the presentation, never the SQL clock or an actual event.
# Validate before creating a database, including equal/reversed windows.
if ($PSCmdlet.ParameterSetName -eq 'Create') {
    $gate = Join-Path $repoRoot 'tests/database/check-rehearsal.sql'
    if ($SetDisplay -and !(Test-Path -LiteralPath $gate)) { throw 'Missing rehearsal checks.' }
    $defenseStart = [datetimeoffset]::ParseExact(($TargetDate.ToString('yyyy-MM-dd') + 'T' + $DefenseStartTime + ':00+08:00'), 'yyyy-MM-ddTHH:mm:sszzz', [Globalization.CultureInfo]::InvariantCulture)
    $defenseEnd = [datetimeoffset]::ParseExact(($TargetDate.ToString('yyyy-MM-dd') + 'T' + $DefenseEndTime + ':00+08:00'), 'yyyy-MM-ddTHH:mm:sszzz', [Globalization.CultureInfo]::InvariantCulture)
    if ($defenseEnd -le $defenseStart) { throw 'DefenseEndTime must be after DefenseStartTime on TargetDate.' }
}
function Find-Tool([string]$name, [string]$fallback) {
    $command = Get-Command $name -ErrorAction SilentlyContinue
    if ($command) { return $command.Source }
    if (Test-Path -LiteralPath $fallback) { return $fallback }
    throw "Missing $name. Install it before preparing a snapshot."
}
$sqlCmd = Find-Tool 'sqlcmd' 'C:\Program Files\Microsoft SQL Server\Client SDK\ODBC\170\Tools\Binn\SQLCMD.EXE'
function Invoke-SqlText([string]$sql, [string]$database, [string]$label) {
    # UTF-8 input and UTF-16 output are an explicit file contract. Windows PowerShell 5.1
    # may cache CP936 while another native tool changes the console to CP65001; its pipe
    # decoder then corrupts Chinese and even JSON quotes. Never parse native pipe output.
    $inputFile = Join-Path $snapshotDirectory "$label.sql"
    $outputFile = Join-Path $snapshotDirectory "$label.sqlcmd.log"
    [IO.File]::WriteAllText($inputFile, $sql, [Text.UTF8Encoding]::new($true))
    $diagnostic = (& $sqlCmd -S $Server -E -C -b -I -l 8 -t 180 -d $database -f i:65001 -u -y 0 -w 65535 -i $inputFile -o $outputFile 2>&1 | Out-String)
    $exitCode = $LASTEXITCODE
    $output = if (Test-Path -LiteralPath $outputFile) { [IO.File]::ReadAllText($outputFile, [Text.Encoding]::Unicode) } else { '' }
    if ($diagnostic) { $output += $diagnostic }
    [IO.File]::WriteAllText((Join-Path $snapshotDirectory "$label.log"), $output, [Text.UTF8Encoding]::new($false))
    if ($exitCode -ne 0) { throw "$label failed. No database was removed. See $snapshotDirectory/$label.log`n$output" }
    return $output
}
function Read-Source([string]$name) {
    $sql = [IO.File]::ReadAllText((Join-Path $PSScriptRoot $name), [Text.Encoding]::UTF8)
    return $sql.Replace('USE [PortQueue]', "USE [$databaseName]")
}
if ($PSCmdlet.ParameterSetName -eq 'Verify') {
    $databaseName = $VerifyDatabase
} else {
    # Validate every input before creating the database, so a missing source cannot leave a partial snapshot.
    foreach ($required in @('00_create_database.sql','01_schema.sql','02_views.sql','03_triggers.sql','16_anchorage_operations.sql',
        '04_procedures.sql','14_appointment_registration.sql','19_berth_operations.sql','22_appointment_lifecycle.sql',
        '23_port_operations.sql','24_statistics.sql','25_reference_data.sql','26_facility_maintenance.sql',
        '27_governance_maintenance.sql','05_seed_reference.sql','09_permissions.sql','28_defense_scenarios.sql','29_defense_checks.sql','31_rehearsal_reference.sql')) {
        if (-not (Test-Path -LiteralPath (Join-Path $PSScriptRoot $required))) { throw "Missing source: $required" }
    }
    $dotnet = Find-Tool 'dotnet' 'C:\Program Files\dotnet\dotnet.exe'
    if (-not $ApiDll) { $ApiDll = Join-Path $repoRoot 'src/PortQueue.Api/bin/Release/net8.0/PortQueue.Api.dll' }
    if (-not (Test-Path -LiteralPath $ApiDll)) { throw 'Build first: dotnet build PortQueue.sln -c Release' }
    $ApiDll = (Resolve-Path -LiteralPath $ApiDll).Path
    # No caller-supplied SQL identifier. A new name ensures even repeated preparation preserves rehearsal changes.
    $stamp = Get-Date -Format 'yyyyMMdd_HHmmss'
    $suffix = [guid]::NewGuid().ToString('N').Substring(0,8)
    $databaseName = "PortQueueDefense_${stamp}_$suffix"
}
$snapshotDirectory = Join-Path $repoRoot "artifacts/defense-data/$databaseName"
[void](New-Item -ItemType Directory -Force -Path $snapshotDirectory)
$connection = "Server=$Server;Database=$databaseName;Trusted_Connection=True;TrustServerCertificate=True;MultipleActiveResultSets=False;Connect Timeout=3"
if ($PSCmdlet.ParameterSetName -eq 'Create') {
    $create = [IO.File]::ReadAllText((Join-Path $PSScriptRoot '00_create_database.sql'))
    $create = $create.Replace('[PortQueue]', "[$databaseName]").Replace("N'PortQueue'", "N'$databaseName'")
    # CREATE DATABASE itself also fails on a collision; never fall back to attaching or resetting files.
    $guard = "IF DB_ID(N'$databaseName') IS NOT NULL THROW 53990, 'Snapshot already exists.', 1;`nGO`n"
    [void](Invoke-SqlText ($guard + $create) 'master' '00_create')
    $scripts = @('01_schema.sql','02_views.sql','03_triggers.sql','16_anchorage_operations.sql',
        '04_procedures.sql','14_appointment_registration.sql','19_berth_operations.sql',
        '22_appointment_lifecycle.sql','23_port_operations.sql','24_statistics.sql',
        '25_reference_data.sql','26_facility_maintenance.sql','27_governance_maintenance.sql',
        '05_seed_reference.sql','09_permissions.sql')
    foreach ($script in $scripts) {
        Write-Host "Deploying $script"
        [void](Invoke-SqlText (Read-Source $script) $databaseName $script.Replace('.sql',''))
    }
    # Seed the same real, hashed Development accounts used by the application. Restore the parent environment.
    $savedEnvironment = @{}
    $overrides = @{
        ASPNETCORE_ENVIRONMENT = 'Development'
        DemoAccounts__Enabled = 'true'
        ConnectionStrings__PortQueue = $connection
    }
    try {
        foreach ($key in $overrides.Keys) {
            $savedEnvironment[$key] = [Environment]::GetEnvironmentVariable($key, 'Process')
            [Environment]::SetEnvironmentVariable($key, $overrides[$key], 'Process')
        }
        Push-Location (Join-Path $repoRoot 'src/PortQueue.Api')
        try {
            $accounts = (& $dotnet $ApiDll account seed-demo 2>&1 | Out-String)
            $accountExit = $LASTEXITCODE
        } finally { Pop-Location }
        [IO.File]::WriteAllText((Join-Path $snapshotDirectory 'accounts.log'), $accounts)
        if ($accountExit -ne 0) { throw "Account initialization failed. See $snapshotDirectory/accounts.log" }
    } finally {
        foreach ($key in $savedEnvironment.Keys) { [Environment]::SetEnvironmentVariable($key, $savedEnvironment[$key], 'Process') }
    }
    # Truncate to seconds: datetime2(0) conversion would otherwise round a fraction into the future.
    $clock = (& $sqlCmd -S $Server -E -C -b -d $databaseName -h -1 -W -Q 'SET NOCOUNT ON; SELECT CONVERT(varchar(19),SYSUTCDATETIME(),126);' | Out-String).Trim()
    if ($LASTEXITCODE -ne 0 -or $clock -notmatch '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?$') { throw 'Cannot read SQL UTC clock.' }
    $target = $TargetDate.ToString('yyyy-MM-dd')
    $context = "EXEC sys.sp_set_session_context @key=N'defense_as_of', @value=N'$clock';`nEXEC sys.sp_set_session_context @key=N'defense_target_date', @value=N'$target';`nGO`n"
    $context += "EXEC sys.sp_set_session_context @key=N'defense_starts_at', @value=N'$($defenseStart.UtcDateTime.ToString('s'))';`nEXEC sys.sp_set_session_context @key=N'defense_ends_at', @value=N'$($defenseEnd.UtcDateTime.ToString('s'))';`nGO`n"
    [void](Invoke-SqlText ($context + (Read-Source '28_defense_scenarios.sql')) $databaseName '28_scenarios')
    [void](Invoke-SqlText (Read-Source '31_rehearsal_reference.sql') $databaseName '31_rehearsal_reference')
}
$raw = Invoke-SqlText (Read-Source '29_defense_checks.sql') $databaseName '29_checks'
# sqlcmd emits headers and may split FOR JSON output. JSON itself escapes newlines inside string values.
$first = $raw.IndexOf('{')
$last = $raw.LastIndexOf('}')
if ($first -lt 0 -or $last -le $first) { throw 'Missing dataset manifest; inspect 29_checks.log.' }
$json = $raw.Substring($first,$last-$first+1).Replace("`r",'').Replace("`n",'')
$manifest = $json | ConvertFrom-Json
[IO.File]::WriteAllText((Join-Path $snapshotDirectory 'manifest.json'), $json, [Text.UTF8Encoding]::new($false))
$runtime = [ordered]@{server=$Server;database=$databaseName;connectionString=$connection;asOf=$manifest.asOf;targetDate=$manifest.targetDate;defenseStartsAt=$manifest.defenseStartsAt;defenseEndsAt=$manifest.defenseEndsAt;manifest=(Join-Path $snapshotDirectory 'manifest.json')}
[IO.File]::WriteAllText((Join-Path $snapshotDirectory 'runtime.json'), ($runtime | ConvertTo-Json), [Text.UTF8Encoding]::new($false))
if ($SetDisplay) {
    # Only a new publication must still have both untouched shifts. A resumed visit may have progressed.
    if ($PSCmdlet.ParameterSetName -eq 'Create') {
        [void](Invoke-SqlText ([IO.File]::ReadAllText($gate,[Text.Encoding]::UTF8)) $databaseName 'rehearsal-gate')
    }
    # Select only an already verified snapshot. Running services keep their connection until explicitly restarted.
    $runtime['purpose'] = 'display'
    [IO.File]::WriteAllText((Join-Path $repoRoot 'artifacts/defense-data/current-display.json'), ($runtime | ConvertTo-Json), [Text.UTF8Encoding]::new($false))
}
Write-Host "Verified snapshot: $databaseName"
Write-Host "Manifest: $snapshotDirectory/manifest.json"
if ($SetDisplay -and $Server -eq '(localdb)\PortQueueDev') {
    Write-Host 'Start: powershell -NoProfile -ExecutionPolicy Bypass -File .\start-display.ps1'
    return
}
Write-Host 'To rehearse, stop only your PortQueue backend, then run in a new VS Code terminal:'
Write-Host "`$env:ASPNETCORE_ENVIRONMENT = 'Development'"
Write-Host "`$env:DemoAccounts__Enabled = 'true'"
Write-Host ("`$env:ConnectionStrings__PortQueue = '" + $connection.Replace("'","''") + "'")
Write-Host 'dotnet run --project src/PortQueue.Api --no-launch-profile --urls http://localhost:5180'
Write-Host 'To return to the development database, stop that backend and close the terminal; the repository default remains PortQueue.'
$runtime | ConvertTo-Json
