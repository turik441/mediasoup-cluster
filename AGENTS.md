# AGENTS.md — mediasoup-cluster

## Build & run
- `npm run build` (tsc) is the only typecheck/lint step and is **required before running**. tsconfig is `strict` + `noUnusedLocals`, so unused imports/vars fail the build — run `npm run build` after every edit.
- Run after build:
  - master: `npm run start:master` (PORT 3100)
  - producer slave: `npm run start:slave:producer` (PORT 3101, `SLAVE_FOR=producer`)
  - consumer slave: `npm run start:slave:consumer` (PORT 3102, `SLAVE_FOR=consumer`)
  - `npm run dev` starts only the master.
- `start_cluster.bat` launches all three in separate cmd windows.
- **No test suite**: `npm test` fails by design ("no test specified"). Verify behavior by driving the HTTP API against a running cluster.

## Architecture (not documented in-repo — infer from code)
- Three independent Node processes share ONE Postgres DB. Master (3100) is the only client-facing API; slaves (3101 producer, 3102 consumer) run mediasoup worker processes and are driven via HTTP by the master.
- A "worker" in the API = a mediasoup worker process, stored as a `MediaWorker` row (`for` = producer|consumer, `apiHost`, `transportCount`, `pid`). The master picks the least-loaded worker and calls the slave's node API to create transports.
- Room/router/producer/consumer are TypeORM entities (`src/entities`). `transportCount` lives on `MediaWorker` and is the capacity counter.
- Entrypoints: `src/run_master.ts` (master routers) and `src/run_slave.ts` (registers mediasoup workers via `WorkerService.addWorkers`, first removing its own stale rows via `removeCurrent`).

## Critical correctness constraints
- **Capacity cap + router consolidation**: `SLAVE_MAX_TRANSPORT_PER_WORKER` (default 20) is per mediasoup worker. Placement uses `TransportService.claimRoomSlot`: it PREFERs an existing room router on a worker of the right type (producer/consumer) that still has capacity, so a room reuses its router instead of spawning a new one per transport; only when every existing room router of that type is full does it take the least-loaded worker and let a new router be created there. The slot reservation is atomic (`reserveOnWorker` / `claimSlot`: conditional `UPDATE ... SET transportCount = transportCount+1 WHERE transportCount < max`, with retry). NEVER pin placement to `room.worker`/`room.routerId` unconditionally — that overflows a single worker and makes the cluster "stop distributing", returning 409 forever.
- **Producer/consumer distribution**: a room may use multiple producer routers AND multiple consumer routers (one set per worker it spills onto). Do not assume a single `room.routerId`. Router count per room grows only as load demands.
- **Router-row race**: `MediaRouter` has a unique `(workerId, roomId)`. Never do a plain check-then-insert for a room router — concurrent transports in the same room throw `23505 duplicate key` (seen as 500 from `initRecvTransport`/`consumer_transports`). `RouterService.getOrCreateOnWorker` / `createForRoom` are already race-safe (catch the unique violation, delete the orphaned slave-side router, reuse the existing row); keep them that way.
- **Pipe source**: `RouterService.checkToPipe` must resolve the producer's source router from `MediaProducer -> MediaTransport`, NOT `room.routerId`. This is what lets consumers on different workers reach distributed producers.
- **Piping under load (no network-in-transaction)**: `checkToPipe` must NOT call the slave `fetchApi` (pipe creation) inside a DB transaction / row lock. That pins a pooled connection during network I/O and exhausts the pool (TypeORM default ~10), which stalls the whole cluster ("deadlock" feeling) when many consumers join at once. It uses a module-level `pipeInFlight` mutex keyed by `${routerId}:${producerId}` so exactly ONE request creates the pipe and all others `await` it — the pipe is fully READY before any `consume` proceeds (otherwise `consume` hits a not-yet-piped producer → 500). `DataSource.poolSize` is 50 as a safety net; do not drop it back to the default.
- **Slot accounting (decrement)**: the ONLY correct teardown is `TransportService.closeTransport`, which (1) deletes the `MediaTransport` row and (2) decrements `worker.transportCount`. `closeAll` in `consumer.ts`/`producer.ts` must call `closeTransport`. Deleting a `MediaTransport` row directly without decrementing leaks a slot forever (pre-existing bug, fixed). Room close also decrements via transport teardown.
- **Error mapping**: `ServiceError.code` is the numeric HTTP status. In `utils/bootstrap.ts` `setErrorHandler`, coerce non-numeric codes (e.g. Postgres `22P02`) to 500 — returning a non-numeric status throws Fastify `FST_ERR_BAD_STATUS_CODE`.

## mediasoup 3.26.0 quirks
- `mediasoup.Worker` has NO `getStats()`. Use `worker.dump()` / `worker.getResourceUsage()`. Calling `worker.getStats()` throws (used to crash admin stats).
- `ADVERTISE_HOST` must be a numeric LAN IP (e.g. `192.168.x.x`). A hostname or stale IP breaks RTC/pipe connections after an IP change; update `.env`/`.env.dev`/`.env.slave.docker`.

## Pipe idempotency (do not break)
- `MediasoupPipeTransportManager.createDestination` (src/services/mediasoup/pipe.transport.ts) is the slave-side pipe-producer creator. It MUST be idempotent: a `transport.produce({ id: sourceProducerId })` against a router that already has that pipe producer throws mediasoup `Channel request handler with ID <uuid> already exists` (the `<uuid>` is the producer id), surfacing as a 500 on consumer subscribe. Keep the static `pipedProducers` map (routerId -> Set<producerId>) early-return, plus the try/catch that treats `already exists` as success. Never remove both: the map covers the case where the DB `pipedProducers` array is stale/missing while the mediasoup router is still alive; the catch covers the case where the slave in-memory map was lost but the producer exists.
- `checkToPipe` (src/services/router.ts) re-pipes only when the room router's persisted `pipedProducers` (a Postgres `uuid[]`) lacks the producer. A stale/empty `pipedProducers` with a live pipe producer on the mediasoup router is exactly the re-pipe collision scenario — the idempotency above is what makes it safe.

## Operational gotchas
- `dotenv.config()` loads `.env` from the current working directory. Run node from the repo root. Env files: `.env` (common), `.env.dev`, `.env.slave.docker` (Docker node, RTC `42000-42199`).
- Relative imports in `src/` MUST keep the `.js` extension (ESM, `"type":"module"`). Keep them when editing.
- A trailing `Unknown: ChildProcess.kill` line when launching via shell/Start-Process is a tool artifact, not a failure.
- To stop a node: real processes are `node dist/run_master.js` / `node dist/run_slave.js`. Kill precisely (match `run_(master|slave)\.js`); do NOT use the reserved `$pid` variable in PowerShell. A slave that quits without `removeCurrent` leaves stale `MediaWorker` rows — delete them or they count against capacity.
- Demo (`examples/rooms`, Next.js): `npm run dev` (serves :3200; `local-ssl-proxy` fronts :4430 with HTTPS). `next.config.js` rewrites `/api/*` → `http://127.0.0.1:3100` (NOT `localhost`: the master binds IPv4 `0.0.0.0` only, and `localhost` resolves to `::1`, which is refused → the demo's "hangs" symptom). When restarting the demo, launch it detached (a scheduled task or `cmd /c start`) — `Start-Process -NoNewWindow` children get killed when the launching shell exits in a headless session. Admin UI: `https://localhost:4430/admin`.
- The demo uses balanced endpoints `POST /router/:routerId/consumer_transports` and `POST /rooms/:roomId/producer_transports`. The `POST /rooms/:roomId/consumer_transports` (same-host) path is NOT used by the demo and still increments capacity non-atomically — make it atomic if that flow is ever enabled.

## Docker
- A `Dockerfile` exists; image is `mediasoup-cluster:latest`. To run a cross-host consumer node, use `.env.slave.docker` (`SLAVE_FOR=consumer`, `announcedIp=<host IP>`, RTC `42000-42199`) and point it at the same Postgres as the master. All cluster nodes must share one DB.
