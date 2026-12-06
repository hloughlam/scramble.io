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
- **Playing spectator (current, flagged for review):** not removed after 45 seconds. They stay on the roster as disconnected, keep their token, and can late-resume. They still cannot guess, score, or become host. Approved rules reserved active seats for competitors and did not specify spectator expiry; this is the current implementation, not a new product decision.
