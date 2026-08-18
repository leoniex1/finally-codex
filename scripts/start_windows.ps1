param(
    [switch]$Build,
    [switch]$Open
)

$ErrorActionPreference = "Stop"
$RepoDir = Split-Path -Parent $PSScriptRoot
Set-Location $RepoDir

if (-not (Test-Path ".env")) {
    Copy-Item ".env.example" ".env"
    Write-Host "Created .env from .env.example (chat remains disabled until a key is added)."
}

$ImageExists = docker image inspect finally:latest 2>$null
if ($Build -or -not $ImageExists) {
    docker build -t finally:latest .
    if ($LASTEXITCODE -ne 0) { throw "Docker build failed" }
}

docker rm -f finally 2>$null | Out-Null
docker run -d --name finally --restart unless-stopped -p 8000:8000 -v finally-data:/app/db --env-file .env finally:latest | Out-Null
if ($LASTEXITCODE -ne 0) { throw "Unable to start FinAlly" }

Write-Host "FinAlly is starting at http://localhost:8000"
if ($Open) { Start-Process "http://localhost:8000" }
