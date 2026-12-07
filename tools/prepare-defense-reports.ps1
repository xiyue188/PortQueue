[CmdletBinding()]
param([ValidateSet('http://127.0.0.1:5184','http://127.0.0.1:5182')][string]$BaseUrl='http://127.0.0.1:5184',[switch]$Final)
$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot -Parent
$sceneFolder=if($Final){'defense-20261209-final'}else{'defense-20261209-afternoon'}
$expectedDatabase=if($Final){'PortQueueMobileDefense20261209Final'}else{'PortQueueMobileDefense20261209PM'}
$minimumUserId=if($Final){300000}else{100000}
$scene=Get-Content (Join-Path $root "artifacts/showcase/$sceneFolder/manifest.json") -Raw|ConvertFrom-Json
if($scene.database -ne $expectedDatabase){throw 'Reviewed defense manifest required'}
function Login([string]$name){
 $web=New-Object Microsoft.PowerShell.Commands.WebRequestSession
 $initial=Invoke-RestMethod "$BaseUrl/api/session" -WebSession $web
 $options=Invoke-RestMethod "$BaseUrl/api/session/options" -WebSession $web
 if(-not $options.defaultPassword){throw 'Local controlled account presets required'}
 $body=@{username=$name;password=$options.defaultPassword}|ConvertTo-Json
 $auth=Invoke-RestMethod "$BaseUrl/api/session/login" -Method Post -WebSession $web -Headers @{'X-CSRF-TOKEN'=$initial.csrfToken} -ContentType application/json -Body $body
 if([long]$auth.user.userId -le $minimumUserId -or [long]$auth.user.userId -ge ($minimumUserId+100000)){throw 'Wrong environment/old identity range; no business writes allowed'}
 @{web=$web;token=$auth.csrfToken;user=$auth.user}
}
$field=Login 'pq.recorder';$dispatch=Login 'pq.dispatcher'
$specs=@(
 @{no='PQ202611-1002';request='d9a20261-1209-4ede-a030-bcf5ce3a0001';state='ACCEPTED';description='经与联络方核实，预计{ETA}到港，请核对与已发布靠泊窗口的衔接。';comment='已核对预计到港信息，继续按已发布的{BERTH}靠泊窗口衔接。';minutes=90},
 @{no='PQ202611-1008';request='d9a20261-1209-4ede-a030-bcf5ce3a0002';state='REJECTED';description='联络方初步估计{ETA}到港，具体时刻尚待进一步确认。';comment='请与联络方核实预计到港时刻及依据后重新报送。';minutes=95},
 @{no='PQ202611-1014';request='d9a20261-1209-4ede-a030-bcf5ce3a0003';state='SUBMITTED';description='经联络确认，进港前航段等待通航，预计{ETA}到港，请核对后续接应安排。';comment=$null;minutes=55}
)
$records=foreach($s in $specs){
 $list=Invoke-RestMethod "$BaseUrl/api/appointments?keyword=$($s.no)&page=1&pageSize=20" -WebSession $field.web
 $items=@($list.items|Where-Object appointmentNo -eq $s.no)
 if($items.Count -ne 1){throw 'Missing or ambiguous defense visit'}
 $id=$items[0].appointmentId
 $before=Invoke-RestMethod "$BaseUrl/api/mobile/appointments/$id/overview" -WebSession $field.web
 if($before.hasArrivalFact -or $before.queue -or -not $before.canSubmitReport){throw 'ETA must belong to a pre-arrival eligible task'}
 $eta=if($s.no -eq 'PQ202611-1002'){([datetimeoffset]::Parse($before.publishedPlan.plannedBerthingAt)).AddMinutes(-$s.minutes)}else{([datetimeoffset]::Parse($before.plannedArrivalAt)).AddMinutes($s.minutes)}
 $s.description=$s.description.Replace('{ETA}',$eta.ToOffset([timespan]::FromHours(8)).ToString('MM月dd日HH时mm分'))
 if($s.comment -and $before.publishedPlan){$s.comment=$s.comment.Replace('{BERTH}',([datetimeoffset]::Parse($before.publishedPlan.plannedBerthingAt)).ToOffset([timespan]::FromHours(8)).ToString('MM月dd日HH时mm分'))}
 if($eta -le [datetimeoffset]::UtcNow -or $eta -gt [datetimeoffset]::UtcNow.AddDays(30)){throw 'Scenario ETA has expired or is out of range; do not rewrite history'}
 $saved=$null
 try{$saved=Invoke-RestMethod "$BaseUrl/api/mobile/reports/by-request/$($s.request)" -WebSession $field.web}
 catch{if([int]$_.Exception.Response.StatusCode -ne 404){throw}}
 if(-not $saved){
  $body=@{requestId=$s.request;appointmentId=[string]$id;proposedEta=$eta.ToString('o');description=$s.description}|ConvertTo-Json
  $saved=Invoke-RestMethod "$BaseUrl/api/mobile/reports/eta" -Method Post -WebSession $field.web -Headers @{'X-CSRF-TOKEN'=$field.token} -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($body))
 }
 if($saved.description -ne $s.description -or ([datetimeoffset]::Parse($saved.proposedEta)) -ne $eta){throw 'Existing request differs; preserved without mutation'}
 if($s.state -ne 'SUBMITTED' -and $saved.statusCode -eq 'SUBMITTED'){
  $current=Invoke-RestMethod "$BaseUrl/api/mobile/reports/$($saved.reportId)" -WebSession $dispatch.web
  $body=@{decision=$s.state;comment=$s.comment;expectedVersion=$current.version}|ConvertTo-Json
  $null=Invoke-RestMethod "$BaseUrl/api/mobile/reports/$($saved.reportId)/decision" -Method Post -WebSession $dispatch.web -Headers @{'X-CSRF-TOKEN'=$dispatch.token} -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($body))
 }
 $read=Invoke-RestMethod "$BaseUrl/api/mobile/reports/$($saved.reportId)" -WebSession $field.web
 $after=Invoke-RestMethod "$BaseUrl/api/mobile/appointments/$id/overview" -WebSession $field.web
 if($read.statusCode -ne $s.state){throw 'Receipt status differs; no history overwrite allowed'}
 if(($before.publishedPlan|ConvertTo-Json -Compress) -ne ($after.publishedPlan|ConvertTo-Json -Compress) -or $after.queue -or $after.hasArrivalFact){throw 'ETA changed authoritative facts'}
 [ordered]@{reportId=$read.reportId;appointmentNo=$read.appointmentNo;shipName=$read.shipName;type=$read.reportType;status=$read.statusCode;eta=$read.proposedEta;description=$read.description;comment=$read.processComment}
}
[ordered]@{database=$scene.database;sceneDate=$scene.sceneDate;checkedAt=(Get-Date).ToString('o');records=@($records);photo='Awaiting the user real capture; zero placeholder photos';source='Controlled API input, fixed request IDs; original receipts replayed'}|ConvertTo-Json -Depth 6|Set-Content -Encoding UTF8 (Join-Path $root "artifacts/showcase/$sceneFolder/report-manifest.json")
$records|ForEach-Object {Write-Output "$($_.shipName) / $($_.status) / $($_.eta)"}
