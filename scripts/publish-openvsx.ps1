# Deliberately publish a verified local VSIX through the Open VSX CLI.
param([Parameter(Mandatory)][string]$Vsix)
$ErrorActionPreference = 'Stop'
if (-not $env:OVSX_PAT) { throw 'Set OVSX_PAT in the current process environment.' }
$package = (Resolve-Path -LiteralPath $Vsix).Path
Push-Location (Split-Path $PSScriptRoot -Parent)
try {
  npm run test:vsix -- $package
  if ($LASTEXITCODE -ne 0) { throw 'VSIX verification failed.' }
  npx --no-install ovsx publish $package
  exit $LASTEXITCODE
} finally {
  Pop-Location
}
