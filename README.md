# scramble.io

Real-time multiplayer word game. Phase 1 adds rooms, lobby, and sessions.

## Scripts

```bash
npm install
npm run dev        # Vite client + Node server (proxied)
npm run typecheck
npm test
npm run build
npm start          # production server (serves dist/client)
```

## Environment

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP and WebSocket listen port |
| `HOST` | `0.0.0.0` | Bind address |

In development, Vite runs on port 5173 and proxies `/health` and `/ws` to the Node server.

## Disconnect after 45 seconds

- **Lobby competitor:** removed. Seat and nickname are released. The session token cannot resume; they must join again.
- **Playing competitor:** seat, nickname, score, and token stay reserved until the room ends. They can late-resume. A forfeited guess is a later-phase rule.
- **Playing spectator:** kept for 45 seconds, then removed. Nickname and spectator slot are released and the token is revoked. `resume` then fails; they may rejoin with the room code as a new spectator. They never become competitors or hosts.

Reconnect at or after 45 seconds is judged from `disconnectedAt`, not from whether the timer callback has run. Lobby competitors and playing spectators are dropped and `resume` fails; playing competitors may still late-resume. Dropping a player cancels the pending grace timer so it cannot remove them twice.

Room mutations are synchronous methods on a single-threaded event loop. WebSocket handlers and grace timers cannot interleave inside a method, so an explicit per-room FIFO queue is not used. If a mutation later `await`s, enqueue both intents and timer callbacks on one per-room promise chain.
