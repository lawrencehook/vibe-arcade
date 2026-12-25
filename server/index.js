import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import express from "express";
import { WebSocketServer } from "ws";
import { DATA_DIR } from "./db.js";
import {
  mountAuthRoutes,
  getSessionUser,
  getAuthProviders,
  updateSignedInDisplayName,
} from "./auth.js";
import { getGame, getGameList } from "./games/index.js";
import { recordMatch, getHistorySummary } from "./history.js";
import {
  getDailyState,
  submitDailyGuess,
  revealDailyHint,
  startPracticeRun,
  getPracticeRun,
  submitPracticeGuess,
  revealPracticeHint,
  getEraArchive,
  startArchiveRun,
  getArchiveRun,
  submitArchiveGuess,
  revealArchiveHint,
  getEraLeaderboard,
  getEraDashboard,
  getEventById,
  updatePlayerName,
  getTodayKey,
  getMsUntilNextDaily,
} from "./era-daily.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "..", "public");

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "0.0.0.0";

const app = express();
app.use(express.json({ limit: "32kb" }));
app.use(express.static(PUBLIC_DIR));

function resolveRequestPlayer(req) {
  const user = getSessionUser(req);
  if (user) {
    return {
      playerId: user.id,
      playerName: user.displayName,
      user,
    };
  }
  const pid = req.query?.pid ? String(req.query.pid) : req.body?.playerId ? String(req.body.playerId) : "";
  const name = req.query?.name ? String(req.query.name) : req.body?.playerName ? String(req.body.playerName) : "";
  return { playerId: pid, playerName: name, user: null };
}

mountAuthRoutes(app, {
  onLeaderboardChanged: () => {
    broadcastEraLeaderboard();
    broadcastHistory();
  },
});

app.get("/health", (_req, res) => {
  res.json({ ok: true, rooms: rooms.size, games: getGameList().length });
});

app.get("/privacy", (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, "privacy.html"));
});

app.get("/api/games", (_req, res) => {
  res.json({ games: getGameList() });
});

app.get("/api/history", (req, res) => {
  const gameId = req.query.game ? String(req.query.game) : null;
  res.json(getHistorySummary(gameId));
});

app.get("/api/era/daily", (req, res) => {
  const { playerId, playerName } = resolveRequestPlayer(req);
  const date = req.query.date ? String(req.query.date) : null;
  res.json(getDailyState(playerId, playerName, date));
});

app.post("/api/era/daily/guess", (req, res) => {
  const { playerId, playerName } = resolveRequestPlayer(req);
  const result = submitDailyGuess({
    ...(req.body || {}),
    playerId,
    playerName,
  });
  if (result.error) {
    return res.status(400).json(result);
  }
  if (result.justCompleted) {
    broadcastEraLeaderboard();
  }
  res.json(result);
});

app.post("/api/era/daily/hint", (req, res) => {
  const { playerId, playerName } = resolveRequestPlayer(req);
  const result = revealDailyHint({
    ...(req.body || {}),
    playerId,
    playerName,
  });
  if (result.error) {
    return res.status(400).json(result);
  }
  res.json(result);
});

app.post("/api/era/practice/start", (req, res) => {
  const { playerId } = resolveRequestPlayer(req);
  res.json(startPracticeRun(playerId));
});

app.get("/api/era/practice/run/:runId", (req, res) => {
  const result = getPracticeRun(req.params.runId);
  res.status(result.error ? 404 : 200).json(result);
});

app.post("/api/era/practice/guess", (req, res) => {
  const result = submitPracticeGuess(req.body || {});
  if (result.error) {
    return res.status(400).json(result);
  }
  res.json(result);
});

app.post("/api/era/practice/hint", (req, res) => {
  const result = revealPracticeHint(req.body || {});
  if (result.error) {
    return res.status(400).json(result);
  }
  res.json(result);
});

// Daily Archive: past Dailies, never written to era_daily_sessions or any leaderboard
app.get("/api/era/archive", (req, res) => {
  const { playerId } = resolveRequestPlayer(req);
  res.json(getEraArchive(playerId));
});

app.get("/api/era/archive/run/:runId", (req, res) => {
  const result = getArchiveRun(req.params.runId);
  res.status(result.error ? 404 : 200).json(result);
});

app.post("/api/era/archive/start", (req, res) => {
  const { playerId } = resolveRequestPlayer(req);
  const result = startArchiveRun({
    playerId,
    dateKey: req.body?.dateKey,
    restart: req.body?.restart === true,
  });
  res.status(result.error ? 400 : 200).json(result);
});

app.post("/api/era/archive/guess", (req, res) => {
  const result = submitArchiveGuess(req.body || {});
  res.status(result.error ? 400 : 200).json(result);
});

app.post("/api/era/archive/hint", (req, res) => {
  const result = revealArchiveHint(req.body || {});
  res.status(result.error ? 400 : 200).json(result);
});

// Spoiler-free disk-cached proxy for Wikimedia Commons event artwork (keeps RAM lean & hides filenames)
const IMG_CACHE_DIR = path.join(DATA_DIR, "img-cache");
fs.mkdirSync(IMG_CACHE_DIR, { recursive: true });
const WIKI_IMG_UA = "VibeArcadeEraGame/1.0 (https://github.com/lawrencehook/vibe-arcade)";

function inferImgExt(contentType) {
  if (contentType.includes("png")) return ".png";
  if (contentType.includes("webp")) return ".webp";
  if (contentType.includes("gif")) return ".gif";
  return ".jpg";
}

function contentTypeFromExt(ext) {
  if (ext === ".png") return "image/png";
  if (ext === ".webp") return "image/webp";
  if (ext === ".gif") return "image/gif";
  return "image/jpeg";
}

app.get("/api/era/img/:id", async (req, res) => {
  const ev = getEventById(String(req.params.id || ""));
  const imgUrl = ev?.media?.imageUrl;
  if (!imgUrl) return res.status(404).end();

  const urlHash = crypto.createHash("sha1").update(imgUrl).digest("hex").slice(0, 10);
  const safeId = ev.id.replace(/[^a-zA-Z0-9_-]/g, "");
  const prefix = `${safeId}_${urlHash}`;

  for (const ext of [".jpg", ".png", ".webp", ".gif"]) {
    const filePath = path.join(IMG_CACHE_DIR, `${prefix}${ext}`);
    if (fs.existsSync(filePath)) {
      res.setHeader("Content-Type", contentTypeFromExt(ext));
      res.setHeader("Cache-Control", "public, max-age=86400");
      return res.sendFile(filePath);
    }
  }

  try {
    const upstream = await fetch(imgUrl, {
      headers: { "User-Agent": WIKI_IMG_UA },
    });
    if (!upstream.ok) return res.status(502).end();
    const contentType = upstream.headers.get("content-type") || "image/jpeg";
    const ext = inferImgExt(contentType);
    const buf = Buffer.from(await upstream.arrayBuffer());
    const filePath = path.join(IMG_CACHE_DIR, `${prefix}${ext}`);
    const tmpPath = `${filePath}.tmp`;
    fs.writeFileSync(tmpPath, buf);
    fs.renameSync(tmpPath, filePath);

    res.setHeader("Content-Type", contentType);
    res.setHeader("Cache-Control", "public, max-age=86400");
    return res.send(buf);
  } catch {
    return res.status(502).end();
  }
});

app.get("/api/era/leaderboard", (req, res) => {
  const date = req.query.date ? String(req.query.date) : undefined;
  res.json(getEraLeaderboard(date));
});

app.get("/api/era/dashboard", (req, res) => {
  const date = req.query.date ? String(req.query.date) : null;
  const month = req.query.month ? String(req.query.month) : null;
  res.json(getEraDashboard(date, month));
});

app.post("/api/era/profile", (req, res) => {
  const { playerId, user } = resolveRequestPlayer(req);
  const nextName = req.body?.playerName;
  if (user) {
    const upd = updateSignedInDisplayName(user.id, nextName);
    if (upd.error) return res.status(400).json(upd);
    for (const client of clients.values()) {
      if (client.id === user.id) {
        client.name = upd.displayName;
        if (client.user) client.user = { ...client.user, displayName: upd.displayName };
      }
    }
    broadcastEraLeaderboard();
    broadcastHistory();
    return res.json({
      ok: true,
      playerName: upd.displayName,
      updatedCount: 1,
      user: { ...user, displayName: upd.displayName },
      eraLeaderboard: getEraLeaderboard(),
    });
  }
  const result = updatePlayerName(playerId, nextName);
  if (result.error) {
    return res.status(400).json(result);
  }
  if (result.updatedCount > 0) {
    broadcastEraLeaderboard();
  }
  res.json(result);
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

// State
const rooms = new Map(); // code -> room
const clients = new Map(); // ws -> { id, name, roomCode }

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function generateRoomCode() {
  for (let attempt = 0; attempt < 50; attempt++) {
    let code = "";
    for (let i = 0; i < 4; i++) {
      code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
    }
    if (!rooms.has(code)) return code;
  }
  return crypto.randomBytes(2).toString("hex").toUpperCase();
}

function sanitizeName(raw) {
  const cleaned = String(raw || "")
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, 20);
  return cleaned || `Gremlin-${Math.floor(100 + Math.random() * 900)}`;
}

function send(ws, msg) {
  if (ws.readyState === 1) {
    ws.send(JSON.stringify(msg));
  }
}

function getLobbyRooms() {
  return [...rooms.values()].map((r) => ({
    code: r.code,
    gameId: r.gameId,
    gameName: r.game.name,
    status: r.status,
    playerCount: r.players.length,
    maxPlayers: r.game.maxPlayers,
    dropIn: Boolean(r.game.dropIn),
    hostName: r.players.find((p) => p.id === r.hostId)?.name || "",
  }));
}

function broadcastLobby() {
  const payload = { type: "lobby_rooms", rooms: getLobbyRooms() };
  for (const [ws, client] of clients.entries()) {
    if (!client.roomCode) {
      send(ws, payload);
    }
  }
}

function broadcastHistory() {
  const payload = { type: "history_updated", history: getHistorySummary() };
  for (const ws of clients.keys()) {
    send(ws, payload);
  }
}

function broadcastEraLeaderboard() {
  const payload = {
    type: "era_leaderboard_updated",
    eraLeaderboard: getEraLeaderboard(),
  };
  for (const ws of clients.keys()) {
    send(ws, payload);
  }
}

function roomHelpers(room) {
  return {
    broadcastRoom: () => broadcastRoomState(room),
    broadcastEvent: (event) => {
      for (const p of room.players) {
        send(p.ws, { type: "game_event", event });
      }
    },
    recordMatch: (entry) => {
      const saved = recordMatch({
        ...entry,
        gameId: room.gameId,
        gameName: room.game.name,
        roomCode: room.code,
      });
      if (saved) broadcastHistory();
      return saved;
    },
    endGame: (summary = null) => {
      room.status = "finished";
      room.summary = summary;
      stopRoomTicker(room);
      broadcastRoomState(room);
      broadcastLobby();
    },
  };
}

function stopRoomTicker(room) {
  if (room.timer) {
    clearInterval(room.timer);
    room.timer = null;
  }
}

function startRoomTicker(room) {
  stopRoomTicker(room);
  if (room.game.tickMs && typeof room.game.onTick === "function") {
    const helpers = roomHelpers(room);
    room.timer = setInterval(() => {
      if (room.status !== "playing") return;
      room.game.onTick(room, helpers);
    }, room.game.tickMs);
  }
}

function broadcastRoomState(room) {
  for (const viewer of room.players) {
    const gameState =
      room.state && typeof room.game.serialize === "function"
        ? room.game.serialize(room, viewer.id)
        : room.state;

    send(viewer.ws, {
      type: "room_state",
      room: {
        code: room.code,
        gameId: room.gameId,
        gameName: room.game.name,
        gameTagline: room.game.tagline,
        minPlayers: room.game.minPlayers,
        maxPlayers: room.game.maxPlayers,
        persistent: Boolean(room.persistent),
        status: room.status,
        hostId: room.hostId,
        players: room.players.map((p) => ({
          id: p.id,
          name: p.name,
          color: p.color,
        })),
        summary: room.summary || null,
        gameState,
      },
    });
  }
}

const PLAYER_COLORS = [
  "#ff6b6b",
  "#4ecdc4",
  "#ffd93d",
  "#a78bfa",
  "#fb923c",
  "#38bdf8",
  "#4ade80",
  "#f472b6",
];

function sanitizePlayerId(raw) {
  const s = String(raw || "").trim();
  if (/^[a-zA-Z0-9_-]{8,64}$/.test(s)) return s;
  return crypto.randomUUID();
}

function pickColor(room, preferredColor = null) {
  if (preferredColor) return preferredColor;
  const used = new Set(room.players.map((p) => p.color));
  return (
    PLAYER_COLORS.find((c) => !used.has(c)) ||
    PLAYER_COLORS[room.players.length % PLAYER_COLORS.length]
  );
}

function leaveCurrentRoom(ws) {
  const client = clients.get(ws);
  if (!client || !client.roomCode) return;

  const room = rooms.get(client.roomCode);
  client.roomCode = null;
  if (!room) return;

  const leaving = room.players.find((p) => p.id === client.id);
  room.players = room.players.filter((p) => p.id !== client.id);

  if (leaving && typeof room.game.onLeave === "function") {
    room.game.onLeave(room, leaving, roomHelpers(room));
  }

  if (room.players.length === 0) {
    if (room.persistent) {
      room.hostId = null;
    } else {
      stopRoomTicker(room);
      rooms.delete(room.code);
    }
  } else {
    if (room.hostId === client.id) {
      room.hostId = room.players[0].id;
    }
    broadcastRoomState(room);
  }

  broadcastLobby();
}

wss.on("connection", (ws, req) => {
  const sessionUser = getSessionUser(req);
  let requestedId = null;
  try {
    const parsed = new URL(req.url || "/", "http://localhost");
    requestedId = parsed.searchParams.get("pid");
  } catch {
    requestedId = null;
  }

  const client = {
    id: sessionUser ? sessionUser.id : sanitizePlayerId(requestedId),
    name: sessionUser ? sessionUser.displayName : sanitizeName(""),
    user: sessionUser,
    roomCode: null,
  };
  clients.set(ws, client);

  send(ws, {
    type: "hello",
    playerId: client.id,
    user: sessionUser,
    authProviders: getAuthProviders(),
    games: getGameList(),
    rooms: getLobbyRooms(),
    history: getHistorySummary(),
    eraLeaderboard: getEraLeaderboard(),
  });

  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }

    switch (msg.type) {
      case "create_room": {
        const game = getGame(msg.gameId);
        if (!game) {
          return send(ws, { type: "error", message: "Unknown game." });
        }
        leaveCurrentRoom(ws);
        client.name = client.user ? client.user.displayName : sanitizeName(msg.playerName);
        const code = generateRoomCode();
        const room = {
          code,
          gameId: game.id,
          game,
          status: "lobby",
          hostId: client.id,
          players: [],
          state: null,
          summary: null,
          timer: null,
        };
        room.players.push({
          id: client.id,
          name: client.name,
          color: pickColor(room),
          ws,
        });
        rooms.set(code, room);
        client.roomCode = code;
        broadcastRoomState(room);
        broadcastLobby();
        break;
      }

      case "join_room": {
        const code = String(msg.code || "")
          .trim()
          .toUpperCase();
        const room = rooms.get(code);
        if (!room) {
          return send(ws, { type: "error", message: `Room ${code} not found.` });
        }
        if (room.players.length >= room.game.maxPlayers) {
          return send(ws, { type: "error", message: "Room is full." });
        }
        if (room.status === "playing" && !room.game.dropIn) {
          return send(ws, {
            type: "error",
            message: "Game already in progress.",
          });
        }
        leaveCurrentRoom(ws);
        client.name = client.user ? client.user.displayName : sanitizeName(msg.playerName);
        // If a stale socket with the same playerId is still in this room (e.g. fast reload), replace it
        const existingIdx = room.players.findIndex((p) => p.id === client.id);
        let prevColor = room.state?.builders?.[client.id]?.color || null;
        if (existingIdx !== -1) {
          const oldPlayer = room.players[existingIdx];
          prevColor = oldPlayer.color || prevColor;
          const oldClient = clients.get(oldPlayer.ws);
          if (oldClient) oldClient.roomCode = null;
          room.players.splice(existingIdx, 1);
        }
        const player = {
          id: client.id,
          name: client.name,
          color: pickColor(room, prevColor),
          ws,
        };
        room.players.push(player);
        if (!room.hostId) {
          room.hostId = player.id;
        }
        client.roomCode = code;
        if (room.status === "playing" && typeof room.game.onJoin === "function") {
          room.game.onJoin(room, player, roomHelpers(room));
        }
        broadcastRoomState(room);
        broadcastLobby();
        break;
      }

      case "leave_room": {
        leaveCurrentRoom(ws);
        send(ws, { type: "left_room", rooms: getLobbyRooms() });
        break;
      }

      case "start_game": {
        const room = rooms.get(client.roomCode);
        if (!room || room.hostId !== client.id || room.persistent) return;
        if (room.players.length < room.game.minPlayers) {
          return send(ws, {
            type: "error",
            message: `Need at least ${room.game.minPlayers} player(s) to start.`,
          });
        }
        room.status = "playing";
        room.summary = null;
        room.state = room.game.createState(room);
        if (typeof room.game.onStart === "function") {
          room.game.onStart(room, roomHelpers(room));
        }
        startRoomTicker(room);
        broadcastRoomState(room);
        broadcastLobby();
        break;
      }

      case "return_to_lobby": {
        const room = rooms.get(client.roomCode);
        if (!room || room.hostId !== client.id || room.persistent) return;
        stopRoomTicker(room);
        room.status = "lobby";
        room.state = null;
        room.summary = null;
        broadcastRoomState(room);
        broadcastLobby();
        break;
      }

      case "game_action": {
        const room = rooms.get(client.roomCode);
        if (!room || room.status !== "playing") return;
        const player = room.players.find((p) => p.id === client.id);
        if (!player || typeof room.game.onAction !== "function") return;
        room.game.onAction(room, player, msg.action || {}, roomHelpers(room));
        break;
      }
    }
  });

  ws.on("close", () => {
    leaveCurrentRoom(ws);
    clients.delete(ws);
  });
});

// Seed a persistent drop-in room for the flagship grid game so visitors can jump right in
function seedDefaultRoom() {
  const sprawl = getGame("sprawl");
  if (!sprawl) return;
  const room = {
    code: "MAIN",
    gameId: sprawl.id,
    game: sprawl,
    status: "playing",
    persistent: true,
    hostId: null,
    players: [],
    state: null,
    summary: null,
    timer: null,
  };
  room.state = sprawl.createState(room);
  if (typeof sprawl.onStart === "function") {
    sprawl.onStart(room, roomHelpers(room));
  }
  startRoomTicker(room);
  rooms.set("MAIN", room);
}

function scheduleDailyRolloverBroadcast() {
  const currentKey = getTodayKey();
  const delayMs = getMsUntilNextDaily() + 250;
  const timer = setTimeout(() => {
    if (getTodayKey() !== currentKey) {
      broadcastEraLeaderboard();
    }
    scheduleDailyRolloverBroadcast();
  }, delayMs);
  timer.unref?.();
}

seedDefaultRoom();
scheduleDailyRolloverBroadcast();

server.listen(PORT, HOST, () => {
  console.log(`Vibe Arcade listening on http://${HOST}:${PORT}`);
});
