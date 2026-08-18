#!/usr/bin/env bash
set -euo pipefail

repo_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_dir"

if [[ ! -f .env ]]; then
  cp .env.example .env
  echo "Created .env from .env.example (chat remains disabled until a key is added)."
fi

build=false
open_browser=false
for arg in "$@"; do
  case "$arg" in
    --build) build=true ;;
    --open) open_browser=true ;;
    *) echo "Usage: $0 [--build] [--open]" >&2; exit 2 ;;
  esac
done

if [[ "$build" == true ]] || ! docker image inspect finally:latest >/dev/null 2>&1; then
  docker build -t finally:latest .
fi

docker rm -f finally >/dev/null 2>&1 || true
docker run -d \
  --name finally \
  --restart unless-stopped \
  -p 8000:8000 \
  -v finally-data:/app/db \
  --env-file .env \
  finally:latest >/dev/null

echo "FinAlly is starting at http://localhost:8000"
if [[ "$open_browser" == true ]]; then
  if command -v open >/dev/null 2>&1; then open http://localhost:8000
  elif command -v xdg-open >/dev/null 2>&1; then xdg-open http://localhost:8000
  fi
fi
