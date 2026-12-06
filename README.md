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
