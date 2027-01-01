# Perabel rolling releases

Apply Redis, backend and frontend in that order on develop. Run the same sequence through reviewed master PRs after a two-browser test. Keep the VM's current NATS, MongoDB, game workers and outer proxy running. Use Compose 2.24.4 or newer with !override and !reset. Reserve worker IDs 101–103 and 201–203. Budget for three app instances per service and seven days of immutable assets. The frontend uses the backend checkout's scripts on both stages.

## First cutover only

The legacy containers own the public ports. Schedule maintenance, lock new games, wait for all rooms to empty and have users leave. Check the old clients have drained. After confirming the target stage, run on the VM as the deploy user:

    stage=develop
    mkdir -p ~/.config/perabel
    touch ~/.config/perabel/allow-migration-$stage-{backend,frontend}

Run the matching backend then frontend deployment workflows. Change stage to master only during the approved production migration. The markers are consumed on successful migration. The initial port change can interrupt connections. Remove unused markers if cancelled. Unlock admissions after testing. Never run bare compose up/down or --remove-orphans on the stack. Keep the named routing volumes. Router changes require a separate drained restart.

## Room ownership v2 on one VM

Mode is opt-in per environment. No automatic router restart. Use Node 24 and a local Docker volume with POSIX locking. Never scale a single named slot horizontally. Do not share the journal between environments. The DB contains the encryption key, account reservations and summaries. Restrict host and volume access and preserve the volume. Losing the VM or its journal is outside the recovery guarantee.

1. Deploy Redis first. Verify state-a and state-b on the private stage network, AOF status, available RAM and disk. Check room-journal ownership matches the container node user (UID 1000).
2. Deploy the compatible frontend, backend code and game-core workers. The .health subject is additive. Old workers show as unconfirmed. Check all twelve games before enabling v2.
3. For initial conversion only, lock admissions, finish all matches and drain lobby sockets. Keep the routing volumes. With the new scripts mounted, restart only the backend router under the stage deployment lock. Verify GET /protocol on the loopback control port returns 2. Set ROOM_DIRECTORY=1 in the stage Compose interpolation file and deploy an idle candidate. Wait until web and live match before unlocking. Do not enable during a match. Check /_perabel/runtime from inside the candidate, never on a public port.
4. Later releases switch new sockets immediately. Existing rooms remain on the original slot. The router tracks draining slots and refuses further releases when all three are busy. A room can intentionally delay slot reuse. Do not replace the owner to free space. If an owner crashes, let Docker restart that same slot with its original image and volume. Do not promote a second writer. Reconnection allows 60 seconds, preserving earlier reservations. A connection may drop during failure.
5. For rollback use a compatible revert. To leave v2, drain all clients and rooms, confirm no draining slots, then perform a planned idle conversion with a compatible router and matching flags on all slots. Never disable the flag on just one active owner.

The directory commits the encrypted room, seat reservations and public summary together before broadcasting. Redis stores two independent copies with a ten minute expiry. Reads use only the committed version. Missing replicas fall back to the local journal. An invalid authentication tag stops recovery. If a disk write fails, stop admissions and inspect free space before restarting. AOF and SQLite volumes require regular capacity checks.

## Staging checks for v2

Run the integration build and node --test scripts/router.test.mjs test/room-directory.test.mjs. Run node scripts/room-load.mjs against test dist only. It exercises local storage, not network throughput. With sibling checkouts, run node game-core/scripts/catalog.mjs . to check the generated player counts. Use --write after editing game-core/games.json, then review both diffs.

Keep two browsers playing a private match while deploying twice. Confirm the original socket and clock remain, a new lobby moves, a fresh spectator joins via the room owner, and a new match starts on the new slot. Check both polling and WebSocket. Verify wrong passwords, duplicate commands, maintenance from the latest slot, one unavailable Redis, both unavailable, and a same-slot restart on staging. Reconnect both players and verify turn, previous moves and hidden hands. Confirm /public/live totals and old-slot reclamation. Never test outages against master.

## Routine deploy in legacy mode

The shared lock serializes changes. GitHub Actions builds the backend and frontend images and sends them to the VM over SSH, where they are tagged perabel-<service>:<stage>. The VM never builds these two: to retry a release, rerun its deployment workflow. Game workers still build on the VM. Only an unused slot is recreated. The router validates readiness before moving HTTP. Existing requests finish on their original slot. All Socket.IO connections (including new joins and polling) and admin requests stay together until zero rooms and zero connections, including lobby clients. The router retries every three seconds and will not transfer a draining or mismatched maintenance state. A perpetually occupied site can defer realtime changes indefinitely. Keep protocols backwards compatible. For a pending release with different maintenance modes, align the live mode and redeploy. An unsuccessful candidate leaves the active route in place. For application rollback deploy a reviewed revert. The router never replays writes.

Inspect /state/routes.json inside the backend router for web and live slots. GET /public/live returns counts cached by both Redis nodes with a local fallback. In legacy mode neither Redis nor the router stores authoritative game state. VM, router or active room process failure is outside this guarantee. On an empty production VM bootstrap the database, NATS and workers first.

## Acceptance

Open a match in two browsers on develop.perabel.net. Record socket IDs, the room code, turn and clocks. Keep moving while deploying each repository twice. Confirm HTTP has switched, no reconnect events occur, old chunks load and a spectator can join. Disconnect one player and recover before timeout. Close all clients and verify live catches web. Check the next match, admin lock and login. Reject a deliberately unhealthy candidate in staging and verify current traffic continues.
