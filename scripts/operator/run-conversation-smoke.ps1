#Requires -Version 7
<#
.SYNOPSIS
  Care+ direct conversation smoke runner for the operator (PowerShell 7, Windows). Run outside CI.

.DESCRIPTION
  Captures the benchmark's NDJSON in UTF-8 without a BOM into a result file that is created exclusively and atomically
  before anything is dispatched, preserves partial evidence if the child fails, propagates its exit status, and reports
  an unauditable run as NOT ACCEPTED. It refuses legacy raw evidence configuration before creating any result.
  It prints an acceptance message only when the child exited 0 and the final summary was verified. Secrets are read with a masked prompt and removed in
  `finally`. Exit codes: 0 accepted, 1 evaluation failed, 2 refused before dispatch, 3 raw diagnostic evidence disabled,
  4 result file incomplete, 5 summary not verifiable. Any other value is the child's own status.

  Real use:   .\run-conversation-smoke.ps1 -Pilot <pilot dir> -Approval <approval file name>
  Self test:  .\run-conversation-smoke.ps1 -SelfTest -ResultPath <new file> [-SelfTestMode stub|partial-failure|closed-pilot|sensitive-environment]
  Self tests never read a key, never reach a provider and never use paid flags.
#>
[CmdletBinding()]
param(
    [string]$Pilot,
    [string]$Approval = 'anthropic-conversation-smoke.json',
    [string]$ResultPath,
    [string]$DiagnosticEvidencePath,
    [switch]$SelfTest,
    [ValidateSet('stub', 'partial-failure', 'closed-pilot', 'sensitive-environment')]
    [string]$SelfTestMode = 'stub',
    [string]$ClosedPilotsFile = (Join-Path $env:LOCALAPPDATA 'CarePlusPilot\closed-pilots.txt')
)
$ErrorActionPreference = 'Stop'
$repositoryRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).Path
$rawEvidenceEnv = 'CARE_PLUS_DIAGNOSTIC_EVIDENCE_SHA256'
$sensitiveVariables = 'CARE_PLUS_PILOT_SHA256', 'CARE_PLUS_APPROVAL_SHA256', 'CARE_PLUS_EVAL_MODEL', 'ANTHROPIC_WORKSPACE_ID',
    'ANTHROPIC_API_KEY'

class OperatorRefusal : System.Exception {
    [int]$Code
    OperatorRefusal([string]$message, [int]$code) : base($message) { $this.Code = $code }
}

function Assert-PilotOpen([string]$PilotDirectory, [string]$ListPath) {
    # A successor pilot closes the original by listing its pilot.json SHA-256 here, so no file of the original needs to change.
    if (-not (Test-Path -LiteralPath $ListPath)) { return }
    $pilotSha = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $PilotDirectory 'pilot.json')).Hash.ToLowerInvariant()
    $closed = Get-Content -LiteralPath $ListPath | ForEach-Object { ($_ -split '#')[0].Trim().ToLowerInvariant() } | Where-Object { $_ }
    if ($closed -contains $pilotSha) { throw [OperatorRefusal]::new("PILOT_CLOSED: $pilotSha is superseded; use the successor pilot.", 2) }
}

function New-ExclusiveResultWriter([string]$Path) {
    if (-not [IO.Path]::IsPathFullyQualified($Path)) { throw [OperatorRefusal]::new('RESULT_PATH_INVALID: use an absolute path.', 2) }
    $full = [IO.Path]::GetFullPath($Path)
    try {
        # CreateNew is an atomic exclusive create: an existing file or a concurrent creator makes this throw before any dispatch.
        $stream = [IO.File]::Open($full, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::Read)
    } catch {
        throw [OperatorRefusal]::new("RESULT_FILE_EXISTS_OR_UNAVAILABLE: $full was not created; nothing was dispatched.", 2)
    }
    $writer = [IO.StreamWriter]::new($stream, [Text.UTF8Encoding]::new($false))
    $writer.AutoFlush = $true
    $writer.NewLine = "`n"
    return $writer
}

function Invoke-CapturedRun([IO.StreamWriter]$Writer, [string]$Executable, [string[]]$Arguments) {
    $state = @{ WriteFailed = $false; Summary = $null }
    & $Executable @Arguments | ForEach-Object {
        $line = [string]$_
        try { $Writer.WriteLine($line) } catch { $state.WriteFailed = $true }
        if ($line -like '*"event":"summary"*') { $state.Summary = $line }
        Write-Host $line
    }
    $state.ChildCode = $LASTEXITCODE
    return $state
}

function Resolve-Verdict($Run) {
    if ($Run.WriteFailed) { return @{ Code = 4; Text = 'NOT ACCEPTED: the result file could not be written completely. The run is unauditable.' } }
    if ($Run.ChildCode -ne 0) { return @{ Code = $Run.ChildCode; Text = "NOT ACCEPTED: the benchmark exited with status $($Run.ChildCode). Partial evidence was preserved. Reconcile before authorizing another run." } }
    $summary = if ($Run.Summary) { try { $Run.Summary | ConvertFrom-Json } catch { $null } } else { $null }
    $verified = $summary -and $summary.pass -eq $true -and $null -eq $summary.stopped
    if (-not $verified) { return @{ Code = 5; Text = 'NOT ACCEPTED: exit status was 0 but the final summary could not be verified.' } }
    return @{ Code = 0; Text = 'ACCEPTED: the smoke passed and the summary was verified.' }
}

$exitCode = 1
$previousEncoding = $null
$previousLocation = Get-Location
$writer = $null
try {
    try { $previousEncoding = [Console]::OutputEncoding; [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false) } catch { }
    # The helper only runs from a repository checkout. A copy elsewhere would resolve the wrong root, so it refuses.
    foreach ($required in 'package.json', 'scripts\evaluate-direct-models.ts', 'scripts\operator\run-conversation-smoke.ps1') {
        if (-not (Test-Path -LiteralPath (Join-Path $repositoryRoot $required) -PathType Leaf)) {
            throw [OperatorRefusal]::new('HELPER_NOT_IN_REPOSITORY: run this helper only from scripts\operator of the repository checkout, never from a copy elsewhere.', 2)
        }
    }
    if ($PSBoundParameters.ContainsKey('DiagnosticEvidencePath') -or (Test-Path -LiteralPath "Env:$rawEvidenceEnv")) {
        throw [OperatorRefusal]::new('DIAGNOSTIC_EVIDENCE_DISABLED: remove the legacy option and authorization variable.', 3)
    }
    Set-Location -LiteralPath $repositoryRoot

    if ($SelfTest -and $SelfTestMode -eq 'closed-pilot') {
        $temporary = Join-Path ([IO.Path]::GetTempPath()) ('care-plus-closed-' + [guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $temporary | Out-Null
        try {
            Set-Content -LiteralPath (Join-Path $temporary 'pilot.json') -Value '{"selftest":true}' -NoNewline
            $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $temporary 'pilot.json')).Hash.ToLowerInvariant()
            $list = Join-Path $temporary 'closed.txt'
            Set-Content -LiteralPath $list -Value "# closed pilots`n$hash # superseded by selftest"
            try { Assert-PilotOpen $temporary $list; throw [OperatorRefusal]::new('SELFTEST FAILED: a closed pilot was accepted.', 1) }
            catch [OperatorRefusal] { if ($_.Exception.Message -notlike 'PILOT_CLOSED*') { throw } }
            Assert-PilotOpen $temporary (Join-Path $temporary 'missing.txt')
            'SELFTEST OK: a closed pilot is refused'
            $exitCode = 0
        } finally { Remove-Item -LiteralPath $temporary -Recurse -Force -ErrorAction SilentlyContinue }
        exit $exitCode
    }

    if ($SelfTest) {
        if (-not $ResultPath) { throw [OperatorRefusal]::new('-ResultPath is required for a self test.', 2) }
        if ($SelfTestMode -eq 'sensitive-environment') {
            foreach ($name in $sensitiveVariables) { Set-Item -LiteralPath "Env:$name" -Value 'selftest-not-a-secret' }
        }
        $writer = New-ExclusiveResultWriter $ResultPath
        switch ($SelfTestMode) {
            'partial-failure' {
                $run = Invoke-CapturedRun $writer 'node' @('-e', "console.log(JSON.stringify({event:'partial',value:'الرنين'}));process.exit(7)")
            }
            default {
                $arguments = @('run', '--silent', 'eval:direct', '--', '--stub', 'anthropic', 'conversation', '--smoke')
                $run = Invoke-CapturedRun $writer 'npm.cmd' $arguments
            }
        }
    } else {
        if (-not $Pilot) { throw [OperatorRefusal]::new('Pass -Pilot <pilot directory>.', 2) }
        $Pilot = (Resolve-Path -LiteralPath $Pilot).Path
        Assert-PilotOpen $Pilot $ClosedPilotsFile
        $approvalPath = Join-Path $Pilot $Approval
        if (-not (Test-Path -LiteralPath $approvalPath -PathType Leaf)) { throw [OperatorRefusal]::new("Approval file not found: $approvalPath", 2) }
        if (-not $ResultPath) { $ResultPath = Join-Path $Pilot ([IO.Path]::GetFileNameWithoutExtension($Approval) + '.ndjson') }
        Get-FileHash -Algorithm SHA256 -LiteralPath $approvalPath
        $env:CARE_PLUS_PILOT_SHA256 = (Read-Host 'Approved pilot SHA-256').Trim().ToLowerInvariant()
        $env:CARE_PLUS_APPROVAL_SHA256 = (Read-Host 'Approved run SHA-256').Trim().ToLowerInvariant()
        $env:NODE_ENV = 'development'
        $env:CARE_PLUS_EVAL_MODEL = 'claude-haiku-5-5'
        $env:ANTHROPIC_WORKSPACE_ID = Read-Host 'Approved Claude workspace ID'
        $env:ANTHROPIC_API_KEY = Read-Host 'Claude workspace Developer API key' -MaskInput
        # Exclusive creation happens after validation and before dispatch, so a collision spends nothing.
        $writer = New-ExclusiveResultWriter $ResultPath
        $env:ALLOW_PAID_LLM = 'true'
        $arguments = @('run', '--silent', 'eval:direct', '--', '--allow-paid', 'anthropic', 'conversation', '--smoke', $Pilot, $approvalPath)
        $run = Invoke-CapturedRun $writer 'npm.cmd' $arguments
    }

    $verdict = Resolve-Verdict $run
    $exitCode = $verdict.Code
    if ($exitCode -eq 0) { Write-Host $verdict.Text } else { [Console]::Error.WriteLine($verdict.Text) }
} catch [OperatorRefusal] {
    [Console]::Error.WriteLine("REFUSED: $($_.Exception.Message)")
    $exitCode = $_.Exception.Code
} catch {
    [Console]::Error.WriteLine("FAILED: $($_.Exception.Message)")
    $exitCode = 2
} finally {
    if ($writer) { try { $writer.Dispose() } catch { } }
    $env:ALLOW_PAID_LLM = 'false'
    foreach ($name in ($sensitiveVariables + $rawEvidenceEnv)) { Remove-Item -LiteralPath "Env:$name" -ErrorAction SilentlyContinue }
    if ($null -ne $previousEncoding) { try { [Console]::OutputEncoding = $previousEncoding } catch { } }
    Set-Location -LiteralPath $previousLocation.Path
}
exit $exitCode
