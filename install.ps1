# fuc-code installer for Windows
#   irm https://raw.githubusercontent.com/swarajchattaraj/fuc-cli/main/install.ps1 | iex
$ErrorActionPreference = "Stop"

function Write-Step($msg) { Write-Host "  > $msg" -ForegroundColor Magenta }

Write-Host ""
Write-Host "  fuc-code installer" -ForegroundColor Magenta
Write-Host ""

$node = Get-Command node -ErrorAction SilentlyContinue
$major = 0
if ($node) { $major = [int]((node --version).TrimStart("v").Split(".")[0]) }

if ($major -lt 20) {
  Write-Step "Node.js 20+ is required (found: $(if ($node) { node --version } else { 'none' }))."
  $winget = Get-Command winget -ErrorAction SilentlyContinue
  if (-not $winget) {
    Write-Host "  Install Node.js LTS from https://nodejs.org, then run this installer again." -ForegroundColor Yellow
    exit 1
  }
  Write-Step "Installing Node.js LTS with winget..."
  winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements
  $env:Path = [System.Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [System.Environment]::GetEnvironmentVariable("Path", "User")
}

Write-Step "Installing fuc-code from npm..."
npm install -g fuc-code@latest
if ($LASTEXITCODE -ne 0) { Write-Host "  npm install failed." -ForegroundColor Red; exit 1 }

Write-Host ""
Write-Host "  Installed $(fuc-code --version). Open a project folder and run:" -ForegroundColor Green
Write-Host ""
Write-Host "    fuc-code" -ForegroundColor Cyan
Write-Host ""
