#Requires -Version 7.5
[CmdletBinding()]
param(
    [switch]$AllowLanHttp,
    [switch]$OperatorOtpPreview,
    [switch]$MemberAFromVerifier,
    [ValidateRange(1, 65535)]
    [int]$Port = 3000
)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$settings = @{
    NODE_ENV = 'development'
    TPA_BACKEND = 'core'
    TPA_CORE_SYNTHETIC_DEV = 'true'
    TPA_CORE_ALLOW_LAN_HTTP = ([bool]$AllowLanHttp).ToString().ToLowerInvariant()
    TPA_CORE_OPERATOR_OTP_PREVIEW = ([bool]$OperatorOtpPreview).ToString().ToLowerInvariant()
    ENABLE_DEMO_AUTH = 'false'
    ALLOW_PAID_LLM = 'false'
    PORT = $Port.ToString()
}

function Read-CoreValue([string]$Prompt) {
    $value = Read-Host -Prompt $Prompt -AsSecureString
    try { [System.Net.NetworkCredential]::new('', $value).Password }
    finally { $value.Dispose() }
}

function Read-VerifiedMemberASubject {
    if ([string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
        throw 'LOCALAPPDATA is not set.'
    }
    $path = Join-Path $env:LOCALAPPDATA 'TPACarePlus' 'member-a-subject.clixml'
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
        throw 'The focused verifier has not supplied the protected Member A handoff.'
    }
    try {
        $subject = Import-Clixml -LiteralPath $path
    } catch {
        throw 'The protected Member A handoff could not be opened by this Windows user.'
    }
    if ($subject -isnot [System.Security.SecureString]) {
        throw 'The Member A handoff must contain a DPAPI-protected string.'
    }
    try {
        if ($subject.Length -eq 0) { throw 'The protected Member A handoff is empty.' }
        [System.Net.NetworkCredential]::new('', $subject).Password
    } finally {
        $subject.Dispose()
    }
}

$previous = @{}
$exitCode = 1
Push-Location -LiteralPath $projectRoot
try {
    $privateMapping = 'secrets/core-synthetic-members.local.json'
    if (-not $MemberAFromVerifier -and (Test-Path -LiteralPath $privateMapping -PathType Leaf)) {
        if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
            throw 'Git is required to verify secret-file ignore status.'
        }
        git check-ignore -q -- $privateMapping
        if ($LASTEXITCODE -ne 0) { throw 'The designated member mapping must be Git-ignored.' }
        $settings.TPA_CORE_SYNTHETIC_MEMBERS = Get-Content -Raw -LiteralPath $privateMapping -Encoding utf8
    } else {
        $subjectId = if ($MemberAFromVerifier) { Read-VerifiedMemberASubject }
            else { Read-CoreValue 'Exact string subject from the verifier' }
        $member = [ordered]@{
            cardNumber = Read-CoreValue 'Verifier-approved synthetic card number'
            mobileNumber = Read-CoreValue 'Registered synthetic mobile number'
            tenantCode = Read-CoreValue 'Expected tenant from the verifier'
            subjectId = $subjectId
        }
        $settings.TPA_CORE_SYNTHETIC_MEMBERS = ConvertTo-Json -InputObject @($member) -Compress
        $member = $null
        $subjectId = $null
    }
    $settings.TPA_CORE_ORIGIN = Read-CoreValue 'Approved Core origin'
    $settings.TPA_CORE_STAFF_USERNAME = Read-CoreValue 'Dedicated AiOrchestrator username'
    $settings.TPA_CORE_STAFF_PASSWORD = Read-CoreValue 'Dedicated AiOrchestrator password'
    foreach ($proxyVar in @('NODE_USE_ENV_PROXY', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY')) {
        $previous[$proxyVar] = [Environment]::GetEnvironmentVariable($proxyVar, 'Process')
        [Environment]::SetEnvironmentVariable($proxyVar, $null, 'Process')
    }
    foreach ($name in $settings.Keys) {
        $previous[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
        [Environment]::SetEnvironmentVariable($name, $settings[$name], 'Process')
    }
    $settings.Clear()
    & node --experimental-strip-types src/index.ts
    $exitCode = $LASTEXITCODE
} finally {
    foreach ($name in $previous.Keys) {
        [Environment]::SetEnvironmentVariable($name, $previous[$name], 'Process')
    }
    $previous.Clear()
    $settings.Clear()
    $member = $subjectId = $null
    Pop-Location
}
exit $exitCode
