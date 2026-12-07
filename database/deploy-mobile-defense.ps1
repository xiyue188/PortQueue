[CmdletBinding()]
param([datetime]$DefenseDate='2026-12-09',[switch]$PlanOnly,[switch]$Final)
$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot -Parent
$db=if($Final){'PortQueueMobileDefense20261209Final'}else{'PortQueueMobileDefense20261209PM'}
$sceneFolder=if($Final){'defense-20261209-final'}else{'defense-20261209-afternoon'}
$identityBase=if($Final){300000}else{100000}
$taskBase=if($Final){400000}else{200000}
if($DefenseDate.ToString('yyyyMMdd') -ne '20261209'){throw 'This reviewed batch targets only the December 9 defense.'}
$now=[datetime]::UtcNow
$fact=$now.AddHours(-8)
$fact=[datetime]::new($fact.Year,$fact.Month,$fact.Day,$fact.Hour,$fact.Minute,0,[DateTimeKind]::Utc)
$future=[datetime]::SpecifyKind($DefenseDate.Date.AddHours(10),[DateTimeKind]::Utc) # 18:00 Shanghai (afternoon defense); future berth windows remain independent of actual events.
if($future -le $now -or $future -gt $now.AddDays(30)){throw 'Defense plan must still be in the future within 30 days.'}
$dir=Join-Path $root "artifacts/showcase/$sceneFolder"
$out=Join-Path $dir 'sql'
New-Item -ItemType Directory -Force $out | Out-Null
$manifest=Join-Path $dir 'manifest.json'
if(Test-Path $manifest){throw 'Delivered defense instance exists; never shift its history or overwrite its manifest.'}
$scripts=@('00_create_database.sql','01_schema.sql','02_views.sql','03_triggers.sql','04_procedures.sql','14_appointment_registration.sql','05_seed_reference.sql','15_yangshan_reference.sql','09_permissions.sql','06_smoke_tests.sql','13_seed_port_scenarios.sql','mobile/01_schema.sql','mobile/02_permissions.sql','mobile/05_eta.sql','mobile/07_plan_history.sql','mobile/08_showcase_scenarios.sql','mobile/09_defense_scenarios.sql','mobile/04_smoke_tests.sql','mobile/06_eta_smoke_tests.sql')
$dates=@{
 '2026-11-07'=$fact.Date.AddDays(-1);
 '2026-10-27'=$now.Date.AddDays(-10);
 '2026-11-08T00:00:00'=$future;
 '2026-11-06T02:00:00'=$fact;
 '2026-11-05T02:00:00'=$fact.AddDays(-1);
 '2026-11-09'=$future
}
$paths=foreach($name in $scripts){
 $sql=[IO.File]::ReadAllText((Join-Path $PSScriptRoot $name)).Replace('[PortQueue]',"[$db]").Replace("N'PortQueue'","N'$db'").Replace('PortQueueMobileShowcase',$db).Replace('PortQueueMobileDefense20261209PM',$db)
 if($name -eq '13_seed_port_scenarios.sql'){
  foreach($key in $dates.Keys){$sql=$sql.Replace("'$key'",("'"+$dates[$key].ToString('yyyy-MM-ddTHH:mm:ss')+"'"))}
  $needle='            SET @departure=DATEADD(hour,14+@group%4*4,@arrival);'
  if(-not $sql.Contains($needle)){throw 'Seed template changed; review the direct-arrival timing injection.'}
  $sql=$sql.Replace($needle,"            IF @n=2 SET @arrival=DATEADD(hour,8,CONVERT(datetime2(0),'$($future.ToString('yyyy-MM-ddTHH:mm:ss'))'));`r`n$needle")
  # Fresh identity ranges prevent the new instance from aliasing old phone snapshots/drafts.
  $identity="DBCC CHECKIDENT ('dbo.user_account', RESEED, $identityBase) WITH NO_INFOMSGS;`r`nDBCC CHECKIDENT ('dbo.port_call', RESEED, $taskBase) WITH NO_INFOMSGS;`r`nDBCC CHECKIDENT ('dbo.arrival_appointment', RESEED, $taskBase) WITH NO_INFOMSGS;`r`nGO`r`n"
  $sql=$identity+$sql
 }
 foreach($m in [regex]::Matches($sql,'(?im)^\s*USE\s+\[([^\]]+)\]')){if($m.Groups[1].Value -notin @('master',$db)){throw "Unexpected DB context in $name"}}
 $path=Join-Path $out $name.Replace('/','-');[IO.File]::WriteAllText($path,$sql,[Text.UTF8Encoding]::new($false));$path
}
if($PlanOnly){Write-Output "Rendered $($paths.Count) scripts; future plans=$($future.ToString('o')); past event base=$($fact.ToString('o')); no SQL executed.";return}
$sqlcmd='C:\Program Files\Microsoft SQL Server\Client SDK\ODBC\170\Tools\Binn\SQLCMD.EXE'
$exists=(& $sqlcmd -S '(localdb)\PortQueueDev' -E -C -b -h -1 -W -Q "SET NOCOUNT ON; SELECT COUNT(*) FROM sys.databases WHERE name=N'$db'") -join ''
if($LASTEXITCODE -ne 0 -or $exists.Trim() -ne '0'){throw 'Target database already exists or preflight failed; no reset is allowed.'}
[ordered]@{database=$db;defenseDate='2026-12-09';factBaseUtc=$fact.ToString('o');status='initializing';createdAt=(Get-Date).ToString('o')}|ConvertTo-Json|Set-Content -Encoding UTF8 (Join-Path $dir 'initializing.json')
foreach($path in $paths){
 $target=if([IO.Path]::GetFileName($path) -eq '00_create_database.sql'){'master'}else{$db}
 & $sqlcmd -S '(localdb)\PortQueueDev' -E -C -I -b -f 65001 -d $target -i $path -t 120 *> "$path.log"
 if($LASTEXITCODE -ne 0){throw "Stopped at $path; preserve partial instance, do not auto-drop."}
 Write-Output "PASS $([IO.Path]::GetFileName($path))"
}
New-Item -ItemType Directory -Force (Join-Path $dir 'photos') | Out-Null
[ordered]@{database=$db;sceneDate='2026-12-09';timezone='Asia/Shanghai';apiPort=5182;photoDirectory="artifacts/showcase/$sceneFolder/photos";defenseWindowStart='2026-12-09T16:00:00+08:00';defenseWindowEnd='2026-12-09T16:45:00+08:00';sceneRole=$(if($Final){'Fresh final starting scene'}else{'Practice'});sourceCommit=(& git -C $root rev-parse HEAD);createdAt=(Get-Date).ToString('o');factBaseUtc=$fact.ToString('o');plannedBaseUtc=$future.ToString('o');scenarios=@{eta='PQ202611-1002';photo='PQ202611-1003';waiting='PQ202611-1009';history='PQ202611-1006';cancelled='PQ202611-1005';returned='PQ202611-1008';pending='PQ202611-1014'};reports='Awaiting controlled API input';synthetic=$true}|ConvertTo-Json -Depth 5|Set-Content -Encoding UTF8 $manifest
Write-Output "New defense database ready. Not yet switched to port 5182: $db"
