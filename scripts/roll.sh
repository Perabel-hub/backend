#!/usr/bin/env bash
# Caller holds ~/.perabel-deploy.lock, sets compose[], service and commit.
set -euo pipefail
case "$service" in backend|frontend) ;; *) exit 2 ;; esac
export DEPLOYMENT_VERSION="$commit"
"${compose[@]}" config -q
router_id=$("${compose[@]}" ps -aq "$service")
control() {
  docker exec "$router_id" node -e '
    fetch("http://127.0.0.1:9090/"+process.argv[1], {
      method:process.argv[2],signal:AbortSignal.timeout(6000)
    }).then(async r=>{if(!r.ok) throw Error(await r.text()); console.log(await r.text())})
  ' "$1" "${2:-GET}"
}
slot=a
current=
if [[ -n "$router_id" ]] && docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$router_id" | grep -qx "KIND=$service"; then
  current=$(control current)
  slot=$(control next)
  [[ "$slot" =~ ^[abc]$ && "$current" =~ ^[abc]$ && "$slot" != "$current" ]] || exit 1
elif [[ -n "$router_id" ]]; then
  # Legacy installs own the public port. Do not displace live sessions automatically.
  marker="$HOME/.config/perabel/allow-migration-$stage-$service"
  [[ -f "$marker" ]] || { echo "Drain legacy service first, then touch $marker and rerun"; exit 1; }
fi
if [[ "$service" == backend ]]; then
  docker network inspect "perabel-$stage-cache" >/dev/null
fi
if [[ -z "$current" ]]; then
  "${compose[@]}" pull "$service"
fi
candidate="$service-$slot"
"${compose[@]}" up -d --build --no-deps --force-recreate --wait --wait-timeout 180 "$candidate"
if [[ "$service" == backend ]]; then
  directory=$("${compose[@]}" exec -T "$candidate" node -p 'process.env.ROOM_DIRECTORY || "0"')
  if [[ "$directory" == 1 && -n "$current" ]]; then
    [[ "$(control protocol)" == 2 ]] || { echo "Drain and restart the release router with v2 before enabling ROOM_DIRECTORY"; exit 1; }
  fi
  "${compose[@]}" exec -T "$candidate" node -e '
    fetch("http://127.0.0.1:3001/_perabel/runtime",{signal:AbortSignal.timeout(4000)})
      .then(r=>{if(!r.ok) process.exit(1)})'
fi
if [[ "$service" == frontend && -n "$current" ]]; then
  # Retain immutable Next chunks for existing tabs. Keep the candidate's own files.
  "${compose[@]}" exec -T "frontend-$current" tar -C /app/.next/static --newer-mtime='7 days ago' -cf - . |
    "${compose[@]}" exec -T "$candidate" tar --skip-old-files -C /app/.next/static -xf -
fi
if [[ -n "$current" ]]; then
  control "activate/$slot" POST
else
  "${compose[@]}" up -d --no-deps --wait "$service"
  router_id=$("${compose[@]}" ps -q "$service")
  for attempt in {1..20}; do
    if [[ "$(control current)" == a ]]; then
      if [[ -n "${marker:-}" ]]; then rm -f -- "$marker"; fi
      break
    fi
    sleep 1
  done
  [[ "$(control current)" == a ]]
fi
[[ "$(control current)" == "$slot" ]]
