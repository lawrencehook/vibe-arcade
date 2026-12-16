# Vibe Arcade

Lightweight multiplayer browser game hub (Node.js + Express + WebSockets).

## Architecture

- `server/index.js` — HTTP + WebSocket room/lobby server (4-letter room codes, `?room=CODE` invite links, host migration, per-room tick loop).
- `server/games/index.js` — Pluggable game registry. Add a new game by dropping a server module in `server/games/<id>.js` and a client module in `public/games/<id>.js`.
- `public/` — Zero-build-step frontend (vanilla ES modules + HTML5/CSS).

## Run locally

```bash
npm install
npm run dev
```

Open `http://localhost:3000`.
