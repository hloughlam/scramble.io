# scramble.io

Real-time multiplayer word game. Phase 5 ships one in-memory Fly.io Machine with idle room expiry.

## Scripts

```bash
npm install
npm run dev        # Vite client + Node server (proxied)
npm run typecheck
npm test
npm run build
npm start          # production server (serves dist/client)
```

## Deploy

One process, one Fly.io Machine. HTTPS and WSS terminate at Fly; the app listens on `PORT` (3000). In-memory rooms die on restart.

```bash
npm run build
docker build -t scramble.io .
fly launch --copy-config   # first time; creates the app if needed
fly deploy
```

Keep `auto_stop_machines = "off"` and `min_machines_running = 1` so WebSocket connections are not dropped by autostop.

## Environment

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP and WebSocket listen port |
| `HOST` | `0.0.0.0` | Bind address |

In development, Vite runs on port 5173 and proxies `/health` and `/ws` to the Node server.

## WebSocket limits

Incoming messages are capped at 4 KB (`maxPayload`). A malformed frame or oversized message closes only that connection. If the socket belonged to a player, they go through the normal 45s disconnect grace and can resume. Socket errors are logged in one line with the `ws` error code, never the payload or session token.

## Disconnect after 45 seconds

- **Lobby competitor:** removed. Seat and nickname are released. The session token cannot resume; they must join again.
- **Playing competitor:** seat, nickname, score, and token stay reserved until the room ends. They can late-resume. An unused guess for the current round is forfeited when grace expires.
- **Playing spectator:** kept for 45 seconds, then removed. Nickname and spectator slot are released and the token is revoked. `resume` then fails; they may rejoin with the room code as a new spectator. They never become competitors or hosts.

## Play

- One guess per competitor per round. A wrong guess is out for that round.
- First correct guess scores +1. Later correct guesses are too late.
- If every remaining guess is wrong or forfeited, the round reveals with 0 points.
- Host skip is locked until 30 seconds after the round starts, then allowed even if unused guesses remain (0 points).
- Playing snapshots include scrambled letters and frozen slots, never `answer` / `answerDisplay` / `homes`.
- Matching: case, trim, collapse space, ignore punctuation; accents must match (`Don't` = `dont`, `cafe` ≠ `café`).
- The scramble is built from non-overlapping pairwise swaps, so each letter moves at most once. The server owns the swap sequence and shuffles it with private randomness (not a seed the client can derive). Playing snapshots send the scrambled letters, total swap count, `motionStartedAt`, tiles that already start on the correct cell (green), and only swaps that have started. Each swap is announced with `swap_started` when it begins; that message does not replace the room snapshot. Reconnecting players and new spectators get every swap started so far. Swap timers follow the server clock and do not reset the 10-minute idle expiry; they are cancelled on reveal, skip, room expiry, and a new round. Each swap is at most 3s (including pause); leftover time in the 30s window sits on the solved green board. Skip stays locked until 30s. Only two tiles move at a time. A slightly late `swap_started` animates from the tiles' starting cells and still finishes on schedule (no jump to mid-swap). Tiles turn green (`--tile-correct-bg`) when they reach home. Reveal jumps to the solved green board and stays still. Reconnect jumps to the current swap and does not replay.
- Clients scale a server-defined grid (no wrap). Spaces and punctuation stay frozen, so phrase word counts and lengths stay visible. Duplicate letters are distinct instances.

Content lives in `content/categories.json` and `content/prompts.json`, loaded once at server boot. Disabled categories and prompts are skipped. Random draws from every enabled prompt, including uncategorized ones. Category mode draws only from the selected category. Each room excludes used prompt IDs until that pool is exhausted, then the exclusion set resets. Hosts pick Random or a category in the lobby; those settings lock with round count when the game starts. Start applies the host's current lobby form, including unsaved changes. Save still broadcasts those settings to the lobby without starting.

Rooms with no join, settings, start, guess, skip, or resume activity expire after 10 minutes, including occupied results screens. The room code stays retired for another 10 minutes. SIGTERM broadcasts `server_restarting`, refuses new rooms, and exits.

Reconnect at or after 45 seconds is judged from `disconnectedAt`, not from whether the timer callback has run. Lobby competitors and playing spectators are dropped and `resume` fails; playing competitors may still late-resume. Dropping a player cancels the pending grace timer so it cannot remove them twice.

## Client reconnect

When `/ws` drops, the client opens one new socket after a jittered backoff (500ms doubling, cap 8s) and stops the old ping interval first. It auto-resumes only if this tab was already in a room. Typing a saved room code on the home screen does not resume until you click Join; Join with a saved session still sends `resume`.

If automatic resume fails because the room ended or the seat expired, the client shows that and a Back to home button. Home clears the old room, opens a fresh socket without a page refresh, and Create and Join work again.

Clients ping every 30 seconds. If no `pong` arrives within 10 seconds, the client shows Reconnecting… and opens a new socket immediately, without waiting for the old socket’s close event. If a socket stays CONNECTING for 10 seconds, including the first connection, it is abandoned and retried with the same backoff. Late events from the old socket are ignored. The connect timer is cleared on open, close, error, stop, and restart.

Room mutations are synchronous methods on a single-threaded event loop. WebSocket handlers and grace timers cannot interleave inside a method, so an explicit per-room FIFO queue is not used. If a mutation later `await`s, enqueue both intents and timer callbacks on one per-room promise chain.
