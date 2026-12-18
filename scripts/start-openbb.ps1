[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$runtime = Join-Path $env:LOCALAPPDATA "OpenBB-dev\siteping"
if (Get-NetTCPConnection -State Listen -LocalPort 1425 -ErrorAction SilentlyContinue) {
    throw "Port 1425 is already in use; no process was stopped."
}
foreach ($bundle in @("widget.js", "inbox.js")) {
    if (-not (Test-Path (Join-Path $root "integrations\openbb\dist\$bundle"))) {
        throw "Run bun run openbb:build before starting the feedback service."
    }
}
New-Item -ItemType Directory -Path $runtime -Force | Out-Null
$userSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
& icacls.exe $runtime /inheritance:r /grant:r (
    "*${userSid}:(OI)(CI)F"
) "*S-1-5-18:(OI)(CI)F" | Out-Null
if ($LASTEXITCODE -ne 0) { throw "Unable to protect the private feedback directory." }
Push-Location $root
try {
    & node (Join-Path $root "integrations\openbb\server.mjs") *>> (
        Join-Path $runtime "server.log"
    )
    if ($LASTEXITCODE -ne 0) { throw "Feedback service stopped; inspect its private log." }
} finally {
    Pop-Location
}
