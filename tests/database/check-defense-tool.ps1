# Regression against real Windows PowerShell 5.1 and sqlcmd, with no business writes.
# Each case copies only the verification tool into an ignored fixture root.
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^PortQueueDefense_[0-9]{8}_[0-9]{6}_[a-f0-9]{8}$')]
    [string]$Database,
    [string]$Server = '(localdb)\PortQueueDev'
)
$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$evidence = Join-Path $repoRoot ('artifacts/defense-tool-encoding/' + [guid]::NewGuid().ToString('N'))
[void](New-Item -ItemType Directory -Force -Path $evidence)
$runner = Join-Path $evidence 'run-case.ps1'
$runnerSource = @'
param([string]$Tool,[string]$Database,[string]$Server,[int]$CodePage,[int]$ActiveCodePage)
$ErrorActionPreference = 'Stop'
$originalEncoding = [Console]::OutputEncoding
$originalOutput = $OutputEncoding
[Console]::OutputEncoding = [Text.Encoding]::GetEncoding($CodePage)
$OutputEncoding = [Text.Encoding]::GetEncoding($CodePage)
# A child tool may change the console code page without updating PowerShell's cached decoder.
if ($ActiveCodePage -ne $CodePage) { cmd /d /c chcp $ActiveCodePage > $null }
$fixtureRoot = Split-Path (Split-Path $Tool -Parent) -Parent
try {
    & $Tool -VerifyDatabase $Database -Server $Server *> (Join-Path $fixtureRoot 'verify.log')
} catch {
    [Console]::Error.WriteLine('Verification failed before manifest publication; see verify.log.')
    exit 1
} finally {
    [Console]::OutputEncoding = $originalEncoding
    $OutputEncoding = $originalOutput
}
$manifestFile = Join-Path $fixtureRoot "artifacts/defense-data/$Database/manifest.json"
$manifest = [IO.File]::ReadAllText($manifestFile,[Text.Encoding]::UTF8) | ConvertFrom-Json
$expectedAnchorage = -join ([char[]]@(0x5357,0x951A,0x5730))
$expectedShip = -join ([char[]]@(0x6D77,0x5C9A,0x65B0,0x821F))
if ($manifest.databaseName -ne $Database -or $manifest.counts.queues[0].name -cne $expectedAnchorage -or
    ($manifest.stories | Where-Object storyKey -eq 'REGISTRATION').shipName -cne $expectedShip -or
    @($manifest.checks | Where-Object { -not $_.passed }).Count -ne 0) {
    throw 'Chinese text, selected database or fact checks did not round-trip.'
}
if (Test-Path (Join-Path $fixtureRoot 'artifacts/defense-data/current-display.json')) {
    throw 'Plain verification must not change the display selection.'
}
$selectionFile = Join-Path $fixtureRoot 'artifacts/defense-data/current-display.json'
& $Tool -VerifyDatabase $Database -Server $Server -SetDisplay *> (Join-Path $fixtureRoot 'select.log')
$selectionBefore = [IO.File]::ReadAllText($selectionFile,[Text.Encoding]::UTF8)
$selection = $selectionBefore | ConvertFrom-Json
if ($selection.database -ne $Database -or $selection.purpose -ne 'display') {
    throw 'Existing verified snapshot could not be selected for display.'
}
$missing = 'PortQueueDefense_19000101_000000_' + [guid]::NewGuid().ToString('N').Substring(0,8)
$rejected = $false
try { & $Tool -VerifyDatabase $missing -Server $Server -SetDisplay *> (Join-Path $fixtureRoot 'rejected.log') }
catch { $rejected = $true }
if (-not $rejected -or [IO.File]::ReadAllText($selectionFile,[Text.Encoding]::UTF8) -cne $selectionBefore) {
    throw 'Failed verification changed the prior display selection.'
}
Write-Output "PASS PS$($PSVersionTable.PSVersion.Major) decoder=$CodePage console=$ActiveCodePage Chinese manifest round-trip"
Write-Output 'PASS existing snapshot selection and failure preserves prior selection'
'@
[IO.File]::WriteAllText($runner,$runnerSource,[Text.UTF8Encoding]::new($true))
$windowsPowerShell = Join-Path $env:SystemRoot 'System32/WindowsPowerShell/v1.0/powershell.exe'
$shells = @($windowsPowerShell)
$core = Get-Command pwsh -ErrorAction SilentlyContinue
if ($core) { $shells += $core.Source }
foreach ($shell in $shells) {
    foreach ($encodingCase in @(@{decoder=936;console=65001},@{decoder=936;console=936},@{decoder=65001;console=65001})) {
        $codePage = $encodingCase.decoder
        $activeCodePage = $encodingCase.console
        $caseRoot = Join-Path $evidence ((Split-Path $shell -Leaf) + '-' + $codePage + '-' + $activeCodePage)
        $sourceDirectory = Join-Path $caseRoot 'database'
        [void](New-Item -ItemType Directory -Force -Path $sourceDirectory)
        foreach ($file in @('prepare-defense-data.ps1','29_defense_checks.sql')) {
            Copy-Item -LiteralPath (Join-Path $repoRoot "database/$file") -Destination $sourceDirectory
        }
        & $shell -NoProfile -ExecutionPolicy Bypass -File $runner -Tool (Join-Path $sourceDirectory 'prepare-defense-data.ps1') -Database $Database -Server $Server -CodePage $codePage -ActiveCodePage $activeCodePage
        if ($LASTEXITCODE -ne 0) { throw "Encoding regression failed: $shell codepage $codePage; evidence: $caseRoot" }
    }
}
Write-Output "Evidence: $evidence"
