# Windows PowerShell 5.1: use the selected display database, not the editor's last connection.
$ErrorActionPreference = 'Stop'
$root = Join-Path $PSScriptRoot 'artifacts/defense-data'
$selection = [IO.File]::ReadAllText((Join-Path $root 'current-display.json')) | ConvertFrom-Json
$db = $selection.database
if ($selection.purpose -ne 'display' -or $selection.server -ne '(localdb)\PortQueueDev' -or $db -cnotmatch '^PortQueueDefense_\d{8}_\d{6}_[a-f0-9]{8}$') { throw 'Invalid display selection.' }
$state = Join-Path $root 'stage-processes.json'
if (Test-Path -LiteralPath $state) {
    $running = [IO.File]::ReadAllText($state) | ConvertFrom-Json
    $api = Get-Process -Id $running.api.id -ErrorAction SilentlyContinue
    if ($api -and $api.StartTime.ToUniversalTime().Ticks.ToString() -eq $running.api.started -and $running.database -ne $db) { throw 'The running API is using another database. Restart the display first.' }
}
$query = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'database/30_defense_walkthrough.sql'))
$sql = "USE [$db];`r`nIF DB_NAME()<>N'$db' THROW 53990,'Wrong display database.',1;`r`n" + $query
$connection = [Data.SqlClient.SqlConnection]::new("Server=(localdb)\PortQueueDev;Database=$db;Integrated Security=True;Connect Timeout=8")
$data = [Data.DataSet]::new()
try {
    $adapter = [Data.SqlClient.SqlDataAdapter]::new($sql,$connection)
    [void]$adapter.Fill($data)
    if ($data.Tables.Count -ne 8 -or $data.Tables[0].Rows.Count -ne 1) { throw 'Unexpected visit results.' }
    $file = Join-Path $root 'SHOW.sql'
    [IO.File]::WriteAllText($file,$sql,[Text.UTF8Encoding]::new($true))
    Write-Host "SQL Server: (localdb)\PortQueueDev  |  $db"
    Write-Host "VS Code: $file"
    $data.Tables[0] | Format-List -Property $data.Tables[0].Columns.ColumnName
    foreach ($i in 1..4) {
        if ($data.Tables[$i].Rows.Count) { $data.Tables[$i] | Format-Table -AutoSize | Out-String -Width 230 | Write-Host }
    }
    $data.Tables[5] | Format-Table -AutoSize
} finally { $connection.Dispose(); $data.Dispose() }
