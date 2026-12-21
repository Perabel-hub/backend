# Snowflake IDs

The central backend generates new user, room and server chat-message IDs as decimal strings. Never parse IDs as JavaScript numbers. Each room has an internal Snowflake `id` and a separate public `roomCode` of six uppercase English letters. Codes are generated cryptographically and checked for collisions against active rooms. Room URLs use `/rooms/<roomCode>`; legacy room links remain accepted.

Layout: 41 timestamp bits (milliseconds since 2025-01-01 UTC), 10 worker bits and 12 sequence bits. All entity types share one generator per backend process. Clock rollback and more than 4096 IDs in one millisecond fail rather than wrap and issue duplicates; retry after the clock catches up.

Set `SNOWFLAKE_WORKER_ID=0` for the current single central backend. Every simultaneously running backend process needs its own integer from 0 through 1023, including overlapping deployments and local development if they share a database. Do not reuse a worker ID on another machine with a clock behind the previous owner. Synchronize host clocks. Game workers do not issue user or room IDs.

MongoDB `_id` stays an internal ObjectId. New accounts store their public Snowflake in the existing unique `userId` field; JWT subjects, socket identities, profiles and admin configuration use that public ID. Existing accounts keep their original IDs, sessions and admin grants; old room links are also accepted. This change does not rewrite existing database identities. Any future migration must remap active sessions and admin configuration together.

`ADMIN_USER_IDS` accepts public Snowflake user IDs and legacy account IDs. Copy the member ID shown in the profile menu. Empty configuration denies all administrators.

OAuth state, PKCE verifiers, session IDs, token identifiers and client request nonces continue to use cryptographic randomness. Snowflakes are identifiers, not authentication secrets or access grants. Game-state revision IDs remain opaque UUIDs on game workers.
