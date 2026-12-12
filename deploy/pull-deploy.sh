#!/bin/sh
# Pull-based deploy: the server checks GitHub and rebuilds when main has moved.
# Nothing ever connects in to the server, and GitHub holds no secret for it.
set -eu
cd "$(dirname "$0")/.."
git fetch --quiet origin main
if [ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] && [ "${1:-}" != "--force" ]; then exit 0; fi
git reset --quiet --hard origin/main
docker compose up -d --build --remove-orphans
# Clean up only this app's old images; never touches other projects on the server.
docker image prune -f --filter label=app=scanner >/dev/null
echo "$(date -Is) deployed $(git rev-parse --short HEAD)"
