#!/usr/bin/env bash
# Use the VM token as an environment-backed BuildKit secret, never a build arg.
set +x
set -euo pipefail

if [[ -z "${GAME_CORE_READ_TOKEN:-}" ]]; then
  token_file="${GAME_CORE_TOKEN_FILE:-$HOME/.config/perabel/game-core-token}"
  if [[ ! -f "$token_file" || ! -r "$token_file" ]]; then
    echo 'Set GAME_CORE_READ_TOKEN or provision the VM game-core token file (see GAME_CORE.md).' >&2
    exit 1
  fi
  GAME_CORE_READ_TOKEN=$(< "$token_file")
fi
if [[ -z "$GAME_CORE_READ_TOKEN" || "$GAME_CORE_READ_TOKEN" =~ [[:space:]] ]]; then
  echo 'The game-core read token is empty or contains whitespace.' >&2
  exit 1
fi
export GAME_CORE_READ_TOKEN

backend_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
exec docker compose --project-directory "$backend_dir" \
  --env-file "$backend_dir/.env" -f "$backend_dir/docker-compose.yaml" "$@"
