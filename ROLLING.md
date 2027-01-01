# Perabel rolling releases

Apply Redis, backend and frontend in that order on develop. Run the same sequence through reviewed master PRs after a two-browser test. Keep the VM's current NATS, MongoDB, game workers and outer proxy running. Use Compose 2.24.4 or newer with !override and !reset. Reserve worker IDs 101–103 and 201–203. Budget for three app instances per service, build peak memory and seven days of immutable assets. The frontend uses the backend checkout's scripts on both stages.

## First cutover only

The legacy containers own the public ports. Schedule maintenance, lock new games, wait for all rooms to empty and have users leave. Check the old clients have drained. After confirming the target stage, run on the VM as the deploy user:

    stage=develop
    mkdir -p ~/.config/perabel
    touch ~/.config/perabel/allow-migration-$stage-{backend,frontend}

Run the matching backend then frontend deployment workflows. Change stage to master only during the approved production migration. The markers are consumed on successful migration. The initial port change can interrupt connections. Remove unused markers if cancelled. Unlock admissions after testing. Never run bare compose up/down or --remove-orphans on the stack. Keep the named routing volumes. Router changes require a separate drained restart.

## Routine deploy

The shared lock serializes changes. Only an unused slot is rebuilt. The router validates readiness before moving HTTP. Existing requests finish on their original slot. All Socket.IO connections (including new joins and polling) and admin requests stay together until zero rooms and zero connections, including lobby clients. The router retries every three seconds and will not transfer a draining or mismatched maintenance state. A perpetually occupied site can defer realtime changes indefinitely. Keep protocols backwards compatible. For a pending release with different maintenance modes, align the live mode and redeploy. An unsuccessful candidate leaves the active route in place. For application rollback deploy a reviewed revert. The router never replays writes.

Inspect /state/routes.json inside the backend router for web and live slots. GET /public/live returns counts cached by both Redis nodes with a local fallback. Neither Redis nor the router stores authoritative game state. VM, router or active room process failure is outside this guarantee. On an empty production VM bootstrap the database, NATS and workers first.

## Acceptance

Open a match in two browsers on develop.perabel.net. Record socket IDs, the room code, turn and clocks. Keep moving while deploying each repository twice. Confirm HTTP has switched, no reconnect events occur, old chunks load and a spectator can join. Disconnect one player and recover before timeout. Close all clients and verify live catches web. Check the next match, admin lock and login. Reject a deliberately unhealthy candidate in staging and verify current traffic continues.
