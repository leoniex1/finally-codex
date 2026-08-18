#!/usr/bin/env bash
set -euo pipefail

if docker container inspect finally >/dev/null 2>&1; then
  docker rm -f finally >/dev/null
  echo "FinAlly stopped. The finally-data volume was preserved."
else
  echo "FinAlly is already stopped."
fi
