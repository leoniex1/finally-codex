$ErrorActionPreference = "Stop"

docker container inspect finally 2>$null | Out-Null
if ($LASTEXITCODE -eq 0) {
    docker rm -f finally | Out-Null
    Write-Host "FinAlly stopped. The finally-data volume was preserved."
} else {
    Write-Host "FinAlly is already stopped."
}
