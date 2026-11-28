# Runs the isolated desktop VS Code integration suite.
param([switch]$Packaged)
$ErrorActionPreference = 'Stop'
Push-Location (Split-Path $PSScriptRoot -Parent)
try {
  if ($Packaged) {
    npm run test:integration -- --packaged
  } else {
    npm run test:integration
  }
  exit $LASTEXITCODE
} finally {
  Pop-Location
}
