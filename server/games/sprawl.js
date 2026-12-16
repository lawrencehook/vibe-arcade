// Sprawl — Drop-in r/place-style multiplayer city builder with reach & collapse mechanics.

export const GRID_W = 28;
export const GRID_H = 18;

const TILE_TYPES = {
  road: { label: "Road", cooldownMs: 550, reachBonus: 2 },
  house: { label: "House", cooldownMs: 1100 },
  farm: { label: "Farm", cooldownMs: 1100 },
  factory: { label: "Factory", cooldownMs: 1400 },
  park: { label: "Park", cooldownMs: 1200 },
};

const BASE_REACH = 4; // Manhattan/BFS steps from Town Hall without extra roads
const ROAD_REACH_LIMIT = 11; // Max road-network distance from Town Hall
const DECAY_TICKS_TO_RUIN = 4; // Ticks of low cohesion before crumbling to ruins

function key(x, y) {
  return `${x},${y}`;
}

function inBounds(x, y) {
  return x >= 0 && x < GRID_W && y >= 0 && y < GRID_H;
}

const DIRS = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

function neighbors(x, y) {
  const out = [];
  for (const [dx, dy] of DIRS) {
    const nx = x + dx;
    const ny = y + dy;
    if (inBounds(nx, ny)) out.push([nx, ny]);
  }
  return out;
}

function pushFeed(state, text, color = "#93a1be") {
  state.feed.unshift({
    id: ++state.feedSeq,
    text,
    color,
    at: Date.now(),
  });
  if (state.feed.length > 18) state.feed.length = 18;
}

function computeCohesionAndScores(room) {
  const state = room.state;
  const grid = state.grid;

  // Group tiles by owner
  const ownerHalls = new Map(); // ownerId -> {x, y}
  const ownerTiles = new Map(); // ownerId -> array of tile refs

  for (let y = 0; y < GRID_H; y++) {
    for (let x = 0; x < GRID_W; x++) {
      const tile = grid[y][x];
      if (!tile || !tile.ownerId) continue;
      if (!ownerTiles.has(tile.ownerId)) ownerTiles.set(tile.ownerId, []);
      ownerTiles.get(tile.ownerId).push(tile);
      if (tile.type === "hall") {
        ownerHalls.set(tile.ownerId, { x, y });
      }
    }
  }

  // BFS reach from each player's Town Hall
  for (const [ownerId, tiles] of ownerTiles.entries()) {
    const hall = ownerHalls.get(ownerId);
    const dist = new Map(); // "x,y" -> steps
    const parkBoost = new Set();

    // Mark tiles stabilized by an owned Park (radius 2 Manhattan)
    for (const t of tiles) {
      if (t.type === "park") {
        for (let dy = -2; dy <= 2; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            if (Math.abs(dx) + Math.abs(dy) <= 2 && inBounds(t.x + dx, t.y + dy)) {
              parkBoost.add(key(t.x + dx, t.y + dy));
            }
          }
        }
      }
    }

    if (hall) {
      // Weighted BFS: moving through roads/hall costs 1, moving through non-road owned tiles costs 2
      const queue = [{ x: hall.x, y: hall.y, d: 0 }];
      dist.set(key(hall.x, hall.y), 0);

      while (queue.length > 0) {
        queue.sort((a, b) => a.d - b.d);
        const cur = queue.shift();
        if (cur.d > (dist.get(key(cur.x, cur.y)) ?? Infinity)) continue;
        if (cur.d >= ROAD_REACH_LIMIT + 3) continue;

        for (const [nx, ny] of neighbors(cur.x, cur.y)) {
          const nt = grid[ny][nx];
          if (!nt || nt.ownerId !== ownerId) continue;
          const stepCost = nt.type === "road" || nt.type === "hall" ? 1 : 2;
          const nd = cur.d + stepCost;
          const nk = key(nx, ny);
          if (nd < (dist.get(nk) ?? Infinity)) {
            dist.set(nk, nd);
            queue.push({ x: nx, y: ny, d: nd });
          }
        }
      }
    }

    for (const t of tiles) {
      if (t.type === "hall") {
        t.stable = true;
        t.decay = 0;
        continue;
      }
      const d = dist.get(key(t.x, t.y));
      const limit =
        (t.type === "road" ? ROAD_REACH_LIMIT : BASE_REACH * 2) +
        (parkBoost.has(key(t.x, t.y)) ? 3 : 0);
      t.stable = d !== undefined && d <= limit;
      if (t.stable) {
        t.decay = Math.max(0, (t.decay || 0) - 1);
      }
    }
  }

  // Recompute leaderboard stats for every known builder
  const stats = new Map();
  for (const [pid, meta] of Object.entries(state.builders)) {
    stats.set(pid, {
      id: pid,
      name: meta.name,
      color: meta.color,
      online: room.players.some((p) => p.id === pid),
      hasHall: ownerHalls.has(pid),
      tiles: 0,
      pop: 0,
      food: 0,
      wealth: 0,
      score: 0,
      ruinsCaused: meta.ruinsCaused || 0,
      salvaged: meta.salvaged || 0,
    });
  }

  for (let y = 0; y < GRID_H; y++) {
    for (let x = 0; x < GRID_W; x++) {
      const t = grid[y][x];
      if (!t || !t.ownerId) continue;
      const s = stats.get(t.ownerId);
      if (!s) continue;
      s.tiles += 1;

      const adj = neighbors(x, y)
        .map(([nx, ny]) => grid[ny][nx])
        .filter(Boolean);

      if (t.type === "hall") {
        s.pop += 3;
        s.food += 3;
        s.wealth += 2;
      } else if (t.type === "house") {
        let p = 2;
        if (adj.some((a) => a.type === "park")) p += 1;
        if (adj.some((a) => a.type === "road")) p += 1;
        if (adj.some((a) => a.type === "factory")) p -= 1;
        s.pop += Math.max(1, p);
      } else if (t.type === "farm") {
        let f = 3;
        if (adj.some((a) => a.type === "farm")) f += 1;
        s.food += f;
      } else if (t.type === "factory") {
        let w = 3;
        if (adj.some((a) => a.type === "road")) w += 2;
        s.wealth += w;
      } else if (t.type === "park") {
        s.wealth += 1;
      }
    }
  }

  for (const s of stats.values()) {
    // Fed population counts fully; unfed population only counts half
    const fedPop = Math.min(s.pop, s.food);
    const unfedPop = Math.max(0, s.pop - s.food);
    s.score = Math.round(fedPop * 3 + unfedPop * 1 + s.wealth * 2 + s.salvaged * 2);
  }

  state.leaderboard = [...stats.values()]
    .filter((s) => s.tiles > 0 || s.online)
    .sort((a, b) => b.score - a.score || b.tiles - a.tiles);
}

function createInitialGrid() {
  const grid = Array.from({ length: GRID_H }, () => Array(GRID_W).fill(null));
  // Seed a few ancient ruins near the center for immediate salvage targets
  const seeds = [
    [13, 8],
    [14, 8],
    [13, 9],
    [14, 9],
    [7, 5],
    [20, 12],
  ];
  for (const [x, y] of seeds) {
    grid[y][x] = {
      x,
      y,
      type: "ruins",
      ownerId: null,
      color: "#64748b",
      stable: true,
      decay: 0,
    };
  }
  return grid;
}

export const sprawlGame = {
  id: "sprawl",
  name: "Sprawl",
  tagline:
    "Drop-in r/place city builder — found a town, lay roads, grow fast, and watch overextended sprawl crumble to ruins.",
  minPlayers: 1,
  maxPlayers: 12,
  dropIn: true,
  tickMs: 2500,

  createState(room) {
    const builders = {};
    for (const p of room.players) {
      builders[p.id] = {
        name: p.name,
        color: p.color,
        cooldownUntil: 0,
        ruinsCaused: 0,
        salvaged: 0,
      };
    }

    const state = {
      width: GRID_W,
      height: GRID_H,
      grid: createInitialGrid(),
      builders,
      cursors: {}, // playerId -> { x, y, name, color, tool }
      feed: [],
      feedSeq: 0,
      leaderboard: [],
      tick: 0,
    };

    pushFeed(state, "Click any open tile to found your Town Hall!", "#4ecdc4");
    return state;
  },

  onStart(room) {
    computeCohesionAndScores(room);
  },

  onJoin(room, player) {
    const state = room.state;
    if (!state) return;
    if (!state.builders[player.id]) {
      state.builders[player.id] = {
        name: player.name,
        color: player.color,
        cooldownUntil: 0,
        ruinsCaused: 0,
        salvaged: 0,
      };
    } else {
      state.builders[player.id].name = player.name;
      state.builders[player.id].color = player.color;
    }
    pushFeed(state, `${player.name} dropped into the city.`, player.color);
    computeCohesionAndScores(room);
  },

  onLeave(room, player) {
    const state = room.state;
    if (!state) return;
    delete state.cursors[player.id];
    computeCohesionAndScores(room);
  },

  onTick(room, helpers) {
    const state = room.state;
    if (!state) return;
    state.tick += 1;

    let changed = false;
    const crumbledByOwner = new Map();

    for (let y = 0; y < GRID_H; y++) {
      for (let x = 0; x < GRID_W; x++) {
        const t = state.grid[y][x];
        if (!t || !t.ownerId || t.type === "hall") continue;
        if (!t.stable) {
          t.decay = (t.decay || 0) + 1;
          changed = true;
          if (t.decay >= DECAY_TICKS_TO_RUIN) {
            const prevOwner = t.ownerId;
            state.grid[y][x] = {
              x,
              y,
              type: "ruins",
              ownerId: null,
              color: "#64748b",
              stable: true,
              decay: 0,
            };
            crumbledByOwner.set(prevOwner, (crumbledByOwner.get(prevOwner) || 0) + 1);
            if (state.builders[prevOwner]) {
              state.builders[prevOwner].ruinsCaused += 1;
            }
          }
        }
      }
    }

    for (const [ownerId, count] of crumbledByOwner.entries()) {
      const name = state.builders[ownerId]?.name || "A district";
      const color = state.builders[ownerId]?.color || "#ff6b6b";
      pushFeed(
        state,
        `${name} lost ${count} overextended tile${count > 1 ? "s" : ""} to ruins!`,
        color
      );
    }

    if (changed) {
      computeCohesionAndScores(room);
      helpers.broadcastRoom();
    }
  },

  onAction(room, player, action, helpers) {
    const state = room.state;
    if (!state) return;

    if (!state.builders[player.id]) {
      state.builders[player.id] = {
        name: player.name,
        color: player.color,
        cooldownUntil: 0,
        ruinsCaused: 0,
        salvaged: 0,
      };
    }

    if (action.type === "cursor") {
      const x = Number(action.x);
      const y = Number(action.y);
      if (inBounds(x, y)) {
        state.cursors[player.id] = {
          x,
          y,
          name: player.name,
          color: player.color,
          tool: action.tool || "house",
        };
      } else {
        delete state.cursors[player.id];
      }
      helpers.broadcastEvent({
        kind: "cursors",
        cursors: state.cursors,
      });
      return;
    }

    if (action.type === "clear_board" && room.hostId === player.id) {
      state.grid = createInitialGrid();
      for (const b of Object.values(state.builders)) {
        b.cooldownUntil = 0;
        b.ruinsCaused = 0;
        b.salvaged = 0;
      }
      pushFeed(state, `${player.name} reset the map for a fresh era!`, "#ffd93d");
      computeCohesionAndScores(room);
      helpers.broadcastRoom();
      return;
    }

    if (action.type !== "place") return;

    const x = Number(action.x);
    const y = Number(action.y);
    if (!inBounds(x, y)) return;

    const builder = state.builders[player.id];
    const now = Date.now();
    if (now < builder.cooldownUntil) return;

    const existing = state.grid[y][x];

    // Check if player already has a Town Hall
    let hasHall = false;
    for (let gy = 0; gy < GRID_H && !hasHall; gy++) {
      for (let gx = 0; gx < GRID_W; gx++) {
        const cell = state.grid[gy][gx];
        if (cell && cell.ownerId === player.id && cell.type === "hall") {
          hasHall = true;
          break;
        }
      }
    }

    // First placement founds the player's Town Hall
    if (!hasHall) {
      if (existing && existing.type === "hall") return;
      if (existing && existing.ownerId && existing.ownerId !== player.id) return;
      const salvaged = existing?.type === "ruins";
      state.grid[y][x] = {
        x,
        y,
        type: "hall",
        ownerId: player.id,
        color: player.color,
        stable: true,
        decay: 0,
      };
      if (salvaged) builder.salvaged += 1;
      builder.cooldownUntil = now + 500;
      pushFeed(state, `${player.name} founded a Town Hall at (${x}, ${y})!`, player.color);
      computeCohesionAndScores(room);
      helpers.broadcastRoom();
      return;
    }

    // Demolish own tile (except hall)
    if (action.tool === "demolish") {
      if (existing && existing.ownerId === player.id && existing.type !== "hall") {
        state.grid[y][x] = null;
        builder.cooldownUntil = now + 400;
        computeCohesionAndScores(room);
        helpers.broadcastRoom();
      }
      return;
    }

    const toolSpec = TILE_TYPES[action.tool];
    if (!toolSpec) return;

    // Can't overwrite Town Halls
    if (existing && existing.type === "hall") return;

    // Can overwrite own tile, empty tile, ruins, or an unstable/border enemy tile
    let extraCooldown = 0;
    let salvaged = false;

    if (existing && existing.type === "ruins") {
      salvaged = true;
      builder.salvaged += 1;
    } else if (existing && existing.ownerId && existing.ownerId !== player.id) {
      // Allow claiming an enemy tile only if you border it OR it's already decaying
      const touchesOwn = neighbors(x, y).some(
        ([nx, ny]) => state.grid[ny][nx]?.ownerId === player.id
      );
      if (!touchesOwn && existing.stable) return;
      extraCooldown = existing.stable ? 1200 : 200;
      const victimName = state.builders[existing.ownerId]?.name || "someone";
      pushFeed(
        state,
        `${player.name} claimed a ${existing.type} from ${victimName}!`,
        player.color
      );
    }

    state.grid[y][x] = {
      x,
      y,
      type: action.tool,
      ownerId: player.id,
      color: player.color,
      stable: true,
      decay: 0,
    };

    const cd = salvaged
      ? Math.round(toolSpec.cooldownMs * 0.5)
      : toolSpec.cooldownMs + extraCooldown;
    builder.cooldownUntil = now + cd;

    computeCohesionAndScores(room);
    helpers.broadcastRoom();
  },

  serialize(room, viewerPlayerId) {
    const state = room.state;
    const me = state.builders[viewerPlayerId];
    return {
      width: state.width,
      height: state.height,
      grid: state.grid,
      cursors: state.cursors,
      leaderboard: state.leaderboard,
      feed: state.feed,
      myCooldownUntil: me ? me.cooldownUntil : 0,
      serverNow: Date.now(),
      isHost: room.hostId === viewerPlayerId,
    };
  },
};
