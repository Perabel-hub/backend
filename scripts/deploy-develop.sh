#!/usr/bin/env bash
# Invoked on the GCP VM, never against the production checkouts.
set -euo pipefail
commit="${1:?Expected tested develop SHA}"
repository="${2:?Expected repository}"
[[ "$commit" =~ ^[0-9a-f]{40}$ ]] || exit 1
case "$repository" in
  Perabel-hub/backend) service=backend ;;
  Perabel-hub/frontend) service=frontend ;;
  Perabel-hub/perabel-gomoku) service=gomoku-server ;;
  Perabel-hub/perabel-go) service=go-server ;;
  Perabel-hub/perabel-janggi) service=janggi-server ;;
  Perabel-hub/perabel-chess) service=chess-server ;;
  Perabel-hub/perabel-othello) service=othello-server ;;
  Perabel-hub/perabel-yacht) service=yacht-server ;;
  Perabel-hub/perabel-skullking) service=skullking-server ;;
  Perabel-hub/perabel-tichu) service=tichu-server ;;
  Perabel-hub/perabel-mahjong) service=mahjong-server ;;
  Perabel-hub/perabel-yutnori) service=yutnori-server ;;
  Perabel-hub/perabel-mighty) service=mighty-server ;;
  Perabel-hub/perabel-quoridor) service=quoridor-server ;;
  *) echo "Unknown repository" >&2; exit 1 ;;
esac
root="$HOME/perabel-develop"
export PERABEL_DEVELOP_ENV_FILE="$HOME/.config/perabel/develop.env"
[[ ! -L "$root" && ! -L "$PERABEL_DEVELOP_ENV_FILE" ]] || { echo "Symlinks are not allowed." >&2; exit 1; }
# Built by GitHub Actions and loaded before this script runs. Deployments never build on the VM.
image="perabel-${service%-server}:develop-$commit"
docker image inspect "$image" >/dev/null || { echo "Missing $image: rerun the deployment workflow." >&2; exit 1; }
trap 'docker image rm "$image" >/dev/null 2>&1 || true' EXIT
mkdir -p "$root"
exec 9>"$HOME/.perabel-deploy.lock"
flock -w 900 9
# First deployment: create development-only secrets. An existing file is never changed.
if [[ ! -e "$PERABEL_DEVELOP_ENV_FILE" ]]; then
  random() { od -An -tx1 -N32 /dev/urandom | tr -d ' \n'; }
  mkdir -p "${PERABEL_DEVELOP_ENV_FILE%/*}"
  (
    umask 077
    new_env=$(mktemp "$PERABEL_DEVELOP_ENV_FILE.XXXXXX")
    printf '%s\n' "NATS_TOKEN=$(random)" "ACCESS_JWT_SECRET=$(random)" "REFRESH_JWT_SECRET=$(random)" \
      'GOOGLE_CLIENT_ID=' 'GOOGLE_CLIENT_SECRET=' 'ADMIN_USER_IDS=' > "$new_env"
    mv "$new_env" "$PERABEL_DEVELOP_ENV_FILE"
  )
  echo "Created ~/.config/perabel/develop.env with random secrets."
fi
[[ -r "$PERABEL_DEVELOP_ENV_FILE" ]] || { echo "Cannot read ~/.config/perabel/develop.env." >&2; exit 1; }
if ! grep -Eq '^GOOGLE_CLIENT_ID=.+' "$PERABEL_DEVELOP_ENV_FILE"; then
  echo "::warning::Google login is off on develop: set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in ~/.config/perabel/develop.env."
fi
export GIT_TERMINAL_PROMPT=0
repo_for() {
  case "$1" in
    backend|frontend) printf '%s' "$1" ;;
    *) printf 'perabel-%s' "${1%-server}" ;;
  esac
}
checkout() {
  local name="$1" path="$root/$1" repo latest
  repo=$(repo_for "$name")
  [[ ! -L "$path" ]] || exit 1
  if [[ ! -d "$path/.git" ]]; then
    git clone --branch develop --single-branch "git@github.com:Perabel-hub/$repo.git" "$path"
  fi
  [[ -z "$(git -C "$path" status --porcelain)" ]] || { echo "Dirty checkout: $path" >&2; exit 1; }
  if [[ "$name" == "$service" ]]; then
    git -C "$path" fetch --no-tags origin develop
    latest=$(git -C "$path" rev-parse FETCH_HEAD)
    if [[ "$latest" != "$commit" ]]; then
      echo "Skipping outdated develop deployment."
      exit 0
    fi
    git -C "$path" checkout --detach "$commit"
  fi
}
# First bootstrap clones all sibling develop repositories; subsequent deploys update only the tested repository.
checkout "$service"
for name in backend frontend gomoku-server go-server chess-server janggi-server othello-server \
  yacht-server skullking-server tichu-server mahjong-server yutnori-server mighty-server quoridor-server; do
  [[ "$name" == "$service" ]] || checkout "$name"
done
token_file="$HOME/.config/perabel/game-core-token"
if [[ -z "${GAME_CORE_READ_TOKEN:-}" ]]; then
  [[ -r "$token_file" ]] || { echo "Provision game-core read token first." >&2; exit 1; }
  export GAME_CORE_READ_TOKEN="$(<"$token_file")"
fi
[[ -n "$GAME_CORE_READ_TOKEN" && ! "$GAME_CORE_READ_TOKEN" =~ [[:space:]] ]] || exit 1
# Explicit project, file and environment prevent accidental production deployment.
unset NATS_TOKEN COMPOSE_FILE COMPOSE_PROJECT_NAME
compose=(docker compose --project-name perabel-develop --project-directory "$root/backend" --env-file "$PERABEL_DEVELOP_ENV_FILE" -f "$root/backend/docker-compose.develop.yaml")
"${compose[@]}" config --quiet
stage=develop
if [[ ! -f "$root/.initialized" ]]; then
  # Bring up dependencies only. Never rebuild the running stack for an API release.
  mapfile -t workers < <("${compose[@]}" config --services | grep -- '-server$')
  "${compose[@]}" up -d --build --no-recreate --wait --wait-timeout 180 mongo nats "${workers[@]}"
  touch "$root/.initialized"
fi
case "$service" in
  backend|frontend)
    compose+=(-f "$root/backend/rolling.develop.yaml")
    docker tag "$image" "perabel-$service:develop"
    source "$root/backend/scripts/roll.sh"
    ;;
  *)
    # Compose's own name for an image that it would otherwise build.
    docker tag "$image" "perabel-develop-$service"
    "${compose[@]}" up -d --no-build --no-deps --wait --wait-timeout 180 "$service"
    ;;
esac
"${compose[@]}" ps
