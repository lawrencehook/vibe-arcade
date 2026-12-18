// Sprawl v4 — Hardened against all 6 Elo-discovered exploits while keeping 3-tool simplicity!
// Fixes over v3:
//   1. Strict orthogonal adjacency to an existing STABLE owned tile for all post-Hall builds
//   2. Minimum Hall spacing (MIN_HALL_DIST = 7 Manhattan) — eliminates Turn-1 Hall snuggling
//   3. Stable-only scoring + decayed 1-tile debris vanishes to empty land (no infinite ruin loop!)
//   4. Un-cancellable Starfalls (crush non-Hall tiles) + fair multi-claimant tie handling
//   5. Owner-scoped overheat & bloomCool, Citadel road re-verification, Citadels > bare piers
//   6. syncCharges called every tick in stepSimulationTick

import apexBot from "./sprawl-apex-ai.js";

export const GRID_W = 28;
export const GRID_H = 18;

export const MAX_CHARGES = 5;
export const BASE_RECHARGE_MS = 1550;
export const MIN_RECHARGE_MS = 950;
export const MAX_GRIDLOCK_PENALTY_MS = 1400;

export const MIN_HALL_DIST = 7;
export const BASE_REACH = 6;
export const ROAD_REACH_LIMIT = 18;
export const DECAY_TICKS_TO_EVENT = 4;
export const OVERHEAT_TICKS_TO_SPARK = 3;
export const TICK_MS = 1500;

export const ROUND_DURATION_TICKS = 120; // 3 minutes
export const WIN_SCORE = 200;
export const PODIUM_HOLD_TICKS = 10;

export const STARFALL_MIN_INTERVAL = 12; // ~18-36s wide jitter so neither AI nor humans can silently count ticks
export const STARFALL_MAX_INTERVAL = 24;
export const STARFALL_TELEGRAPH_TICKS = 3;
export const TRADE_EMBARGO_TICKS = 6; // ~9s embargo after severing a Trade Link (prevents endgame unplug/replug yo-yo)
export const HUMAN_IDLE_TIMEOUT_MS = 45_000; // Pause room if no human acts for 45s (or 0 humans online)

const TOOLS = {
  build: { allowWater: false, cost: 1 },
  road: { allowWater: true, cost: 1 },
  bloom: { allowWater: false, cost: 1 },
};

const BOT_PROFILES = [
  { id: "bot-milo", name: "Milo", color: "#a78bfa", style: "trader" },
  { id: "bot-pip", name: "Pip", color: "#fb923c", style: "architect" },
  { id: "bot-nova", name: "Nova", color: "#f472b6", style: "trader" },
];
const MIN_TOTAL_PLAYERS = 3;
export const AI_DIFFICULTIES = ["chill", "normal", "apex"];
const AI_DIFFICULTY_LABELS = { chill: "Chill", normal: "Normal", apex: "Apex" };

export const DIRS = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

export function inBounds(x, y) {
  return x >= 0 && x < GRID_W && y >= 0 && y < GRID_H;
}

export function key(x, y) {
  return `${x},${y}`;
}

export function neighbors(x, y) {
  const out = [];
  for (const [dx, dy] of DIRS) {
    const nx = x + dx;
    const ny = y + dy;
    if (inBounds(nx, ny)) out.push([nx, ny]);
  }
  return out;
}

function pushMilestone(state, icon, text, color = "#94a3b8") {
  if (!state.events) state.events = [];
  state.events.unshift({ id: ++state.eventSeq, icon, text, color });
  if (state.events.length > 14) state.events.length = 14;
}

function createBuilder(id, name, color, isBot = false, style = null, now = Date.now()) {
  return {
    id,
    name,
    color,
    isBot,
    style,
    charges: MAX_CHARGES,
    lastChargeAt: now,
    rechargeMs: BASE_RECHARGE_MS,
    gridlocked: false,
    halfwayNotified: false,
    starsHarvested: 0,
    starSplits: 0,
    federations: 0,
    tradePulses: 0,
    salvaged: 0,
    overheatsSuffered: 0,
  };
}

export function syncCharges(builder, now) {
  if (builder.charges >= MAX_CHARGES) {
    builder.charges = MAX_CHARGES;
    builder.lastChargeAt = now;
    return;
  }
  const elapsed = Math.max(0, now - builder.lastChargeAt);
  const gained = Math.floor(elapsed / builder.rechargeMs);
  if (gained > 0) {
    builder.charges = Math.min(MAX_CHARGES, builder.charges + gained);
    builder.lastChargeAt =
      builder.charges >= MAX_CHARGES
        ? now
        : builder.lastChargeAt + gained * builder.rechargeMs;
  }
}

export function createTerrainAndGrid(rng = Math.random) {
  const terrain = Array.from({ length: GRID_H }, () => Array(GRID_W).fill("grass"));
  const grid = Array.from({ length: GRID_H }, () => Array(GRID_W).fill(null));

  // Continuous winding river
  let rx = 11 + Math.floor(rng() * 5);
  for (let y = 0; y < GRID_H; y++) {
    terrain[y][rx] = "water";
    if (rx + 1 < GRID_W && (y % 4 === 1 || y % 4 === 2)) {
      terrain[y][rx + 1] = "water";
    }
    const drift = Math.floor(rng() * 3) - 1;
    const nextRx = Math.max(5, Math.min(GRID_W - 7, rx + drift));
    if (nextRx !== rx && y + 1 < GRID_H) {
      terrain[y][nextRx] = "water";
    }
    rx = nextRx;
  }

  // Fertile meadows
  const meadows = [
    [4, 4],
    [22, 4],
    [5, 13],
    [22, 13],
    [14, 9],
  ];
  for (const [cx, cy] of meadows) {
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const x = cx + dx;
        const y = cy + dy;
        if (
          inBounds(x, y) &&
          terrain[y][x] === "grass" &&
          Math.abs(dx) + Math.abs(dy) <= 2 &&
          rng() < 0.72
        ) {
          terrain[y][x] = "fertile";
        }
      }
    }
  }

  // Wild Bloom groves (unowned -> helpful to everyone)
  const groves = [
    [3, 9],
    [9, 3],
    [19, 3],
    [24, 9],
    [9, 15],
    [19, 14],
  ];
  for (const [gx, gy] of groves) {
    if (inBounds(gx, gy) && terrain[gy][gx] !== "water") {
      grid[gy][gx] = {
        x: gx,
        y: gy,
        type: "bloom",
        ownerId: null,
        color: "#34d399",
        stable: true,
        decay: 0,
        heat: 0,
        level: 1,
      };
    }
  }

  // Ancient ruins (natural salvage hotspots)
  let ruins = 0;
  for (let i = 0; i < 90 && ruins < 7; i++) {
    const x = 3 + Math.floor(rng() * (GRID_W - 6));
    const y = 2 + Math.floor(rng() * (GRID_H - 4));
    if (terrain[y][x] !== "water" && !grid[y][x]) {
      grid[y][x] = {
        x,
        y,
        type: "ruins",
        ownerId: null,
        color: "#64748b",
        stable: true,
        decay: 0,
        heat: 0,
        level: 1,
      };
      ruins++;
    }
  }

  return { terrain, grid };
}

function ensureMinPlayers(room, now = Date.now()) {
  const state = room.state;
  if (!state) return false;
  const humanCount = room.players.length;
  if (humanCount === 0) return false;

  const existingBots = Object.values(state.builders).filter((b) => b.isBot);
  const needed = Math.max(0, MIN_TOTAL_PLAYERS - (humanCount + existingBots.length));
  if (needed === 0) return false;

  let added = false;
  for (let i = 0; i < needed; i++) {
    const next = BOT_PROFILES.find((bp) => !state.builders[bp.id]);
    if (!next) break;
    state.builders[next.id] = createBuilder(next.id, next.name, next.color, true, next.style, now);
    added = true;
  }
  return added;
}

function resetRoundState(room, rng = Math.random, now = Date.now()) {
  const prev = room.state;
  const { terrain, grid } = createTerrainAndGrid(rng);
  const builders = {};

  for (const p of room.players) {
    builders[p.id] = createBuilder(p.id, p.name, p.color, false, null, now);
  }

  room.state = {
    round: (prev?.round || 0) + 1,
    phase: "playing",
    aiDifficulty: AI_DIFFICULTIES.includes(room.aiDifficulty) ? room.aiDifficulty : "normal",
    ticksRemaining: ROUND_DURATION_TICKS,
    podiumTicksLeft: 0,
    roundStarted: false,
    humanEngagedThisRound: false,
    lastHumanActionAt: 0,
    paused: true,
    pauseReason: "waiting",
    winner: null,
    winReason: null,
    winTiebreak: null,
    matchRecorded: false,
    matchSaved: false,
    width: GRID_W,
    height: GRID_H,
    terrain,
    grid,
    builders,
    cursors: {},
    tradeEdges: [],
    tradeEmbargoes: {},
    pendingStar: null,
    nextStarTick: STARFALL_MIN_INTERVAL + Math.floor(rng() * (STARFALL_MAX_INTERVAL - STARFALL_MIN_INTERVAL + 1)),
    leaderboard: [],
    breakdowns: {},
    events: [],
    eventSeq: 0,
    announcedTrades: new Set(),
    tick: 0,
    _citadelSeq: 0,
    metrics: {
      citadelsFormed: 0,
      bridgesBuilt: 0,
      starsSpawned: 0,
      starsHarvested: 0,
      secessions: 0,
      federations: 0,
      overheats: 0,
    },
  };
  ensureMinPlayers(room, now);
  recomputeWorld(room);
}

// Helper: compute owner-scoped bloomCool & bloomSafe sets (includes wild unowned blooms!)
function computeBloomZonesForOwner(state, ownerId) {
  const { grid, terrain } = state;
  const bloomCool = new Set();
  const bloomSafe = new Set();
  for (let y = 0; y < GRID_H; y++) {
    for (let x = 0; x < GRID_W; x++) {
      const t = grid[y][x];
      if (!t || t.type !== "bloom") continue;
      if (t.ownerId && t.ownerId !== ownerId) continue; // owner-scoped + wild blooms!
      const coolR = terrain[y][x] === "fertile" ? 2 : 1;
      const reachR = terrain[y][x] === "fertile" ? 3 : 2;
      for (let dy = -reachR; dy <= reachR; dy++) {
        for (let dx = -reachR; dx <= reachR; dx++) {
          const md = Math.abs(dx) + Math.abs(dy);
          if (md <= reachR && inBounds(x + dx, y + dy)) {
            bloomSafe.add(key(x + dx, y + dy));
            if (md <= coolR) bloomCool.add(key(x + dx, y + dy));
          }
        }
      }
    }
  }
  return { bloomCool, bloomSafe };
}

export function recomputeWorld(room, emitEvent = null) {
  const state = room.state;
  const { grid, terrain } = state;

  const ownerHalls = new Map();
  const ownerTiles = new Map();

  for (let y = 0; y < GRID_H; y++) {
    for (let x = 0; x < GRID_W; x++) {
      const t = grid[y][x];
      if (!t) continue;
      t.isPier = false;
      t.bloomed = false;
      t.supported = false;
      if (t.ownerId) {
        if (!ownerTiles.has(t.ownerId)) ownerTiles.set(t.ownerId, []);
        ownerTiles.get(t.ownerId).push(t);
        if (t.type === "hall") ownerHalls.set(t.ownerId, { x, y });
      }
    }
  }

  if (ownerHalls.size > 0 && !state.roundStarted) {
    state.roundStarted = true;
  }

  // Precompute owner-scoped bloom zones
  const ownerBlooms = new Map();
  for (const ownerId of ownerTiles.keys()) {
    ownerBlooms.set(ownerId, computeBloomZonesForOwner(state, ownerId));
  }

  // 1. Validate existing locked 2x2 Citadels (MUST still have 4 intact tiles AND touch a same-owner Road/Hall!)
  const citadelGroups = new Map();
  for (let y = 0; y < GRID_H; y++) {
    for (let x = 0; x < GRID_W; x++) {
      const t = grid[y][x];
      if (t?.type === "build" && t.citadelId) {
        if (!citadelGroups.has(t.citadelId)) citadelGroups.set(t.citadelId, []);
        citadelGroups.get(t.citadelId).push(t);
      } else if (t && t.citadelId) {
        t.citadelId = null;
        t.citadelCorner = null;
      }
    }
  }
  for (const [, tiles] of citadelGroups.entries()) {
    const owner = tiles[0]?.ownerId;
    const intactOwner = tiles.length === 4 && owner && tiles.every((t) => t.ownerId === owner);
    const hasRoad =
      intactOwner &&
      tiles.some((bt) =>
        neighbors(bt.x, bt.y).some(
          ([nx, ny]) =>
            grid[ny][nx]?.ownerId === owner &&
            (grid[ny][nx]?.type === "road" || grid[ny][nx]?.type === "hall")
        )
      );
    if (!hasRoad) {
      for (const t of tiles) {
        t.citadelId = null;
        t.citadelCorner = null;
      }
    }
  }

  // 2. Fuse newly completed 2x2 blocks into locked Citadels (must touch same-owner Road or Hall!)
  for (let y = 0; y < GRID_H - 1; y++) {
    for (let x = 0; x < GRID_W - 1; x++) {
      const a = grid[y][x];
      const b = grid[y][x + 1];
      const c = grid[y + 1][x];
      const d = grid[y + 1][x + 1];
      if (
        a && b && c && d &&
        a.type === "build" && b.type === "build" && c.type === "build" && d.type === "build" &&
        !a.citadelId && !b.citadelId && !c.citadelId && !d.citadelId &&
        a.ownerId && a.ownerId === b.ownerId && a.ownerId === c.ownerId && a.ownerId === d.ownerId
      ) {
        const block = [a, b, c, d];
        const hasRoadAccess = block.some((bt) =>
          neighbors(bt.x, bt.y).some(
            ([nx, ny]) =>
              grid[ny][nx]?.ownerId === a.ownerId &&
              (grid[ny][nx]?.type === "road" || grid[ny][nx]?.type === "hall")
          )
        );
        if (!hasRoadAccess) continue;

        const cid = ++state._citadelSeq;
        a.citadelId = cid; a.citadelCorner = "tl"; a.level = 3;
        b.citadelId = cid; b.citadelCorner = "tr"; b.level = 3;
        c.citadelId = cid; c.citadelCorner = "bl"; c.level = 3;
        d.citadelId = cid; d.citadelCorner = "br"; d.level = 3;
        state.metrics.citadelsFormed += 1;
        const bName = state.builders[a.ownerId]?.name || "City";
        pushMilestone(state, "✦", `${bName} fused a Citadel (+16)`, a.color);
        if (emitEvent) {
          emitEvent({
            kind: "fx",
            fx: "citadel",
            x: x + 0.5,
            y: y + 0.5,
            color: a.color,
            label: "✦ +16",
          });
        }
      }
    }
  }

  // 3. Emergent traits: Pier, owner-scoped Bloomed, Road-Supported
  for (let y = 0; y < GRID_H; y++) {
    for (let x = 0; x < GRID_W; x++) {
      const t = grid[y][x];
      if (!t || t.type !== "build" || !t.ownerId) continue;
      const adj = neighbors(x, y);
      const nearWater = adj.some(([nx, ny]) => terrain[ny][nx] === "water");
      const { bloomCool } = ownerBlooms.get(t.ownerId);
      const nearBloom = bloomCool.has(key(x, y));
      const nearRoad = adj.some(
        ([nx, ny]) =>
          grid[ny][nx]?.ownerId === t.ownerId &&
          (grid[ny][nx]?.type === "road" || grid[ny][nx]?.type === "hall")
      );

      t.isPier = nearWater;
      t.bloomed = nearBloom;
      t.supported = nearRoad; // Roads power buildings (water alone no longer skips roads!)
      if (!t.citadelId) {
        t.level = nearRoad ? 2 : 1;
      }
    }
  }

  // 4. Reach, Cohesion, and Owner-Scoped Anti-Spam Overheat
  const tradeLinks = new Map();
  const tradeEdges = [];

  for (const [ownerId, tiles] of ownerTiles.entries()) {
    tradeLinks.set(ownerId, new Set());
    const hall = ownerHalls.get(ownerId);
    const { bloomCool, bloomSafe } = ownerBlooms.get(ownerId);
    const dist = new Map();

    if (hall) {
      const queue = [{ x: hall.x, y: hall.y, d: 0 }];
      dist.set(key(hall.x, hall.y), 0);
      for (const t of tiles) {
        if (t.isOutpost) {
          dist.set(key(t.x, t.y), 2);
          queue.push({ x: t.x, y: t.y, d: 2 });
        }
      }
      while (queue.length > 0) {
        queue.sort((a, b) => a.d - b.d);
        const cur = queue.shift();
        if (cur.d > (dist.get(key(cur.x, cur.y)) ?? Infinity)) continue;
        if (cur.d >= ROAD_REACH_LIMIT + 4) continue;
        for (const [nx, ny] of neighbors(cur.x, cur.y)) {
          const nt = grid[ny][nx];
          if (!nt || nt.ownerId !== ownerId) continue;
          const step = nt.type === "road" || nt.type === "hall" ? 1 : 2;
          const nd = cur.d + step;
          const nk = key(nx, ny);
          if (nd < (dist.get(nk) ?? Infinity)) {
            dist.set(nk, nd);
            queue.push({ x: nx, y: ny, d: nd });
          }
        }
      }
    }

    for (const t of tiles) {
      if (t.type === "hall" || t.type === "bloom") {
        t.stable = true;
        t.decay = 0;
        t.heat = 0;
        t.overdense = false;
        continue;
      }
      const d = dist.get(key(t.x, t.y));
      const limit =
        (t.type === "road" ? ROAD_REACH_LIMIT : BASE_REACH) +
        (bloomSafe.has(key(t.x, t.y)) ? 4 : 0) +
        (t.citadelId ? 2 : 0);
      t.stable = d !== undefined && d <= limit;
      if (t.stable) {
        t.decay = Math.max(0, (t.decay || 0) - 1);
      }

      // OWNER-SCOPED OVERHEAT (enemies can NEVER weaponize overheat against your tiles!)
      if (t.type === "build") {
        const adj = neighbors(t.x, t.y);
        const ownAdjBuilds = adj.filter(
          ([nx, ny]) =>
            grid[ny][nx]?.ownerId === ownerId &&
            (grid[ny][nx]?.type === "build" || grid[ny][nx]?.type === "hall")
        ).length;
        const touchingOtherOwnCitadel =
          Boolean(t.citadelId) &&
          adj.some(([nx, ny]) => {
            const nt = grid[ny][nx];
            return nt?.citadelId && nt.citadelId !== t.citadelId && nt.ownerId === ownerId;
          });
        const cooled =
          bloomCool.has(key(t.x, t.y)) ||
          adj.some(([nx, ny]) => terrain[ny][nx] === "water");

        t.overdense = touchingOtherOwnCitadel || (!cooled && ownAdjBuilds >= 3);
        if (!t.overdense) {
          t.heat = Math.max(0, (t.heat || 0) - 1);
        }
      } else {
        t.overdense = false;
        t.heat = 0;
      }
    }
  }

  // 5. Fair Multi-Claimant Star & Free Town Captures (eliminates top-left scan-order bias!)
  const starClaims = new Map(); // "x,y" -> Set<ownerId>
  const freeTownClaims = new Map(); // "x,y" -> Set<ownerId>
  const seenPairs = new Set();

  for (let y = 0; y < GRID_H; y++) {
    for (let x = 0; x < GRID_W; x++) {
      const t = grid[y][x];
      if (!t || !t.ownerId || !t.stable) continue;
      if (t.type !== "road" && t.type !== "hall") continue;

      for (const [nx, ny] of neighbors(x, y)) {
        const nt = grid[ny][nx];
        if (!nt) continue;
        if (nt.type === "star") {
          const sk = key(nx, ny);
          if (!starClaims.has(sk)) starClaims.set(sk, new Set());
          starClaims.get(sk).add(t.ownerId);
        } else if (nt.type === "freetown") {
          const fk = key(nx, ny);
          if (!freeTownClaims.has(fk)) freeTownClaims.set(fk, new Set());
          freeTownClaims.get(fk).add(t.ownerId);
        } else if (
          nt.ownerId &&
          nt.ownerId !== t.ownerId &&
          nt.stable &&
          (nt.type === "road" || nt.type === "hall")
        ) {
          const pairKey = [t.ownerId, nt.ownerId].sort().join("|");
          if ((state.tradeEmbargoes?.[pairKey] || 0) > state.tick) continue;
          tradeLinks.get(t.ownerId)?.add(nt.ownerId);
          tradeLinks.get(nt.ownerId)?.add(t.ownerId);
          if (!seenPairs.has(pairKey)) {
            seenPairs.add(pairKey);
            tradeEdges.push({ x1: x, y1: y, x2: nx, y2: ny, c1: t.color, c2: nt.color });
            if (state.announcedTrades && !state.announcedTrades.has(pairKey)) {
              state.announcedTrades.add(pairKey);
              const n1 = state.builders[t.ownerId]?.name || "City";
              const n2 = state.builders[nt.ownerId]?.name || "City";
              pushMilestone(state, "🤝", `${n1} ↔ ${n2} Trade Link (+15)`, "#fde047");
            }
          }
        }
      }
    }
  }

  // Resolve Star claims fairly
  for (const [sk, claimantSet] of starClaims.entries()) {
    const [sx, sy] = sk.split(",").map(Number);
    const claimants = [...claimantSet];
    if (claimants.length === 1) {
      const wid = claimants[0];
      const b = state.builders[wid];
      if (b) {
        b.starsHarvested += 1;
        b.charges = MAX_CHARGES;
      }
      grid[sy][sx] = {
        x: sx,
        y: sy,
        type: "bloom",
        ownerId: wid,
        color: b?.color || "#fde047",
        stable: true,
        decay: 0,
        heat: 0,
        level: 2,
      };
      state.metrics.starsHarvested += 1;
      pushMilestone(state, "★", `${b?.name || "City"} claimed Starfall (+20)`, "#fde047");
      if (emitEvent) {
        emitEvent({ kind: "fx", fx: "star", x: sx, y: sy, color: "#fde047", label: "★ +20" });
      }
    } else if (claimants.length > 1) {
      // Simultaneous tie -> Split Star!
      for (const cid of claimants) {
        const b = state.builders[cid];
        if (b) {
          b.starSplits += 1;
          b.charges = Math.min(MAX_CHARGES, b.charges + 3);
        }
      }
      grid[sy][sx] = {
        x: sx,
        y: sy,
        type: "bloom",
        ownerId: null,
        color: "#34d399",
        stable: true,
        decay: 0,
        heat: 0,
        level: 2,
      };
      state.metrics.starsHarvested += 1;
      pushMilestone(state, "★", `Starfall split (+12 each)`, "#fde047");
      if (emitEvent) {
        emitEvent({ kind: "fx", fx: "star", x: sx, y: sy, color: "#fde047", label: "★ SPLIT +12" });
      }
    }
  }

  // Resolve Free Town claims fairly (tick-rotated tiebreak if simultaneous)
  for (const [fk, claimantSet] of freeTownClaims.entries()) {
    const [fx, fy] = fk.split(",").map(Number);
    const ft = grid[fy][fx];
    if (!ft || ft.type !== "freetown") continue;
    const claimants = [...claimantSet].sort();
    const wid = claimants[state.tick % claimants.length];
    const b = state.builders[wid];
    const wasOwnSecession = ft.prevOwnerId === wid;
    const annexed = federateFreeTown(state, fx, fy, wid, b?.color || "#c084fc");
    if (b && annexed > 0 && !wasOwnSecession) {
      b.federations += 1;
      b.charges = Math.min(MAX_CHARGES, b.charges + 2);
      pushMilestone(state, "⚑", `${b.name} federated Free Town (+15)`, b.color);
    }
    state.metrics.federations += 1;
    if (emitEvent) {
      emitEvent({
        kind: "fx",
        fx: "federate",
        x: fx,
        y: fy,
        color: b?.color || "#c084fc",
        label: wasOwnSecession ? "⚑ Rejoined" : "⚑ +15",
      });
    }
  }

  state.tradeEdges = tradeEdges;

  // 6. Scoring (STRICTLY t.stable === true tiles score; Citadels are the marquee town payoff!)
  const stats = new Map();
  const breakdowns = {};
  for (const [pid, meta] of Object.entries(state.builders)) {
    breakdowns[pid] = {
      hall: 0,
      citadels: 0,
      builds: 0,
      piers: 0,
      blooms: 0,
      roads: 0,
      trade: 0,
      tradePulses: 0,
      stars: 0,
      feds: 0,
      salvage: 0,
      overheats: 0,
    };
    stats.set(pid, {
      id: pid,
      name: meta.name,
      color: meta.color,
      isBot: Boolean(meta.isBot),
      online: meta.isBot || room.players.some((p) => p.id === pid),
      hasHall: ownerHalls.has(pid),
      tiles: 0,
      unsupportedBuilds: 0,
      citadels: 0,
      piers: 0,
      tradeLinks: tradeLinks.get(pid)?.size || 0,
      stars: meta.starsHarvested || 0,
      federations: meta.federations || 0,
      overheats: meta.overheatsSuffered || 0,
      score: 0,
    });
  }

  for (let y = 0; y < GRID_H; y++) {
    for (let x = 0; x < GRID_W; x++) {
      const t = grid[y][x];
      if (!t || !t.ownerId) continue;
      const s = stats.get(t.ownerId);
      const bd = breakdowns[t.ownerId];
      if (!s || !bd) continue;
      s.tiles += 1;
      if (!t.stable) continue; // Unstable tiles score 0!

      if (t.type === "hall") {
        s.score += 5;
        bd.hall += 5;
      } else if (t.type === "build") {
        if (t.citadelId) {
          const pts = t.bloomed ? 5 : 4;
          s.score += pts;
          bd.citadels += pts;
          if (t.citadelCorner === "tl") s.citadels += 1;
        } else if (t.supported) {
          const pts = t.bloomed ? 2.75 : 2;
          s.score += pts;
          bd.builds += pts;
        } else {
          const pts = t.isPier ? 1 : 0.5;
          s.score += pts;
          bd.builds += pts;
          s.unsupportedBuilds += 1;
        }
        if (t.isPier) {
          s.score += 1;
          bd.piers += 1;
          s.piers += 1;
        }
      } else if (t.type === "bloom") {
        const adjOwnBuild = neighbors(x, y).some(
          ([nx, ny]) =>
            grid[ny][nx]?.ownerId === t.ownerId &&
            (grid[ny][nx]?.type === "build" || grid[ny][nx]?.type === "hall")
        );
        const pts = adjOwnBuild ? (terrain[y][x] === "fertile" ? 3 : 2) : 0.5;
        s.score += pts;
        bd.blooms += pts;
      } else if (t.type === "road") {
        const pts = terrain[y][x] === "water" ? 2 : 0.5;
        s.score += pts;
        bd.roads += pts;
      }
    }
  }

  for (const s of stats.values()) {
    const b = state.builders[s.id];
    const bd = breakdowns[s.id];
    const tradePts = s.tradeLinks * 15;
    const pulsePts = (b?.tradePulses || 0) * 3;
    const starPts = s.stars * 20 + (b?.starSplits || 0) * 12;
    const fedPts = s.federations * 15;
    const salvPts = (b?.salvaged || 0) * 3;
    const penalty = (b?.overheatsSuffered || 0) * 3;

    bd.trade = tradePts;
    bd.tradePulses = pulsePts;
    bd.stars = starPts;
    bd.feds = fedPts;
    bd.salvage = salvPts;
    bd.overheats = -penalty;

    s.score = Math.max(0, Math.round(s.score + tradePts + pulsePts + starPts + fedPts + salvPts - penalty));

    if (b && !b.halfwayNotified && s.score >= Math.floor(WIN_SCORE / 2)) {
      b.halfwayNotified = true;
      pushMilestone(state, "⚡", `${b.name} passed ${Math.floor(WIN_SCORE / 2)} pts!`, b.color);
    }

    if (b) {
      const speedBonus = Math.min(550, s.tradeLinks * 180 + s.stars * 120 + s.federations * 100);
      const gridlockPenalty =
        s.unsupportedBuilds >= 4
          ? Math.min(MAX_GRIDLOCK_PENALTY_MS, (s.unsupportedBuilds - 3) * 280)
          : 0;
      b.gridlocked = gridlockPenalty > 0;
      b.rechargeMs = Math.max(MIN_RECHARGE_MS, BASE_RECHARGE_MS - speedBonus + gridlockPenalty);
    }
  }

  state.breakdowns = breakdowns;

  state.leaderboard = [...stats.values()]
    .filter((s) => s.tiles > 0 || s.online)
    .sort((a, b) => b.score - a.score || b.citadels - a.citadels || b.tiles - a.tiles);

  if (state.phase === "playing" && state.leaderboard.length > 0) {
    const top = state.leaderboard[0];
    if (top.score >= WIN_SCORE) {
      finishRound(state, top, "score", emitEvent);
    }
  }
}

function finishRound(state, winner, reason, emitEvent) {
  if (state.phase === "podium") return;
  state.phase = "podium";
  state.winner = winner
    ? {
        id: winner.id,
        name: winner.name,
        color: winner.color,
        score: winner.score,
        isBot: Boolean(winner.isBot),
      }
    : null;
  state.winReason = reason;
  const runnerUp = state.leaderboard[1];
  if (winner && runnerUp && winner.score === runnerUp.score) {
    state.winTiebreak =
      winner.citadels !== runnerUp.citadels
        ? `✦ Citadels ${winner.citadels}–${runnerUp.citadels}`
        : `Tiles ${winner.tiles}–${runnerUp.tiles}`;
  } else {
    state.winTiebreak = null;
  }
  state.podiumTicksLeft = PODIUM_HOLD_TICKS;
  if (emitEvent && winner) {
    emitEvent({
      kind: "fx",
      fx: "win",
      x: Math.floor(GRID_W / 2),
      y: Math.floor(GRID_H / 2),
      color: winner.color,
      label: `👑 ${winner.name}`,
    });
  }
}

function federateFreeTown(state, sx, sy, newOwnerId, newColor) {
  const { grid, terrain } = state;
  const { bloomCool } = computeBloomZonesForOwner(state, newOwnerId);
  const visited = new Set([key(sx, sy)]);
  const queue = [[sx, sy]];
  const annexed = [];

  while (queue.length > 0) {
    const [x, y] = queue.shift();
    const t = grid[y][x];
    if (!t || t.type !== "freetown") continue;
    t.type = "build";
    t.ownerId = newOwnerId;
    t.color = newColor;
    t.stable = true;
    t.decay = 0;
    t.heat = 0;
    t.citadelId = null;
    t.citadelCorner = null;
    t.prevOwnerId = null;
    if (annexed.length === 0) t.isOutpost = true;
    annexed.push(t);
    for (const [nx, ny] of neighbors(x, y)) {
      const k = key(nx, ny);
      if (!visited.has(k) && grid[ny][nx]?.type === "freetown") {
        visited.add(k);
        queue.push([nx, ny]);
      }
    }
  }
  // Immediately refresh road-support, pier, and bloom bonuses so scoring has zero 1-action lag!
  for (const t of annexed) {
    const adj = neighbors(t.x, t.y);
    t.supported = adj.some(([nx, ny]) => {
      const nt = grid[ny][nx];
      return nt && nt.ownerId === newOwnerId && (nt.type === "road" || nt.type === "hall");
    });
    t.isPier = adj.some(([nx, ny]) => terrain[ny][nx] === "water");
    t.bloomed = bloomCool.has(key(t.x, t.y));
  }
  return annexed.length;
}

function processCollapseAndSecession(state, emitEvent, rng = Math.random) {
  const { grid } = state;
  const visited = new Set();
  let changed = false;

  for (let y = 0; y < GRID_H; y++) {
    for (let x = 0; x < GRID_W; x++) {
      const t = grid[y][x];
      if (!t || !t.ownerId || t.type === "hall" || t.type === "bloom" || t.stable) continue;
      t.decay = (t.decay || 0) + 1;
      changed = true;
    }
  }

  for (let y = 0; y < GRID_H; y++) {
    for (let x = 0; x < GRID_W; x++) {
      const t = grid[y][x];
      if (!t || !t.ownerId || t.stable || t.decay < DECAY_TICKS_TO_EVENT) continue;
      if (visited.has(key(x, y))) continue;

      const ownerId = t.ownerId;
      const comp = [];
      const q = [[x, y]];
      visited.add(key(x, y));
      while (q.length > 0) {
        const [cx, cy] = q.shift();
        const ct = grid[cy][cx];
        comp.push(ct);
        for (const [nx, ny] of neighbors(cx, cy)) {
          const nk = key(nx, ny);
          const nt = grid[ny][nx];
          if (!visited.has(nk) && nt && nt.ownerId === ownerId && !nt.stable && nt.decay >= DECAY_TICKS_TO_EVENT - 1) {
            visited.add(nk);
            q.push([nx, ny]);
          }
        }
      }

      const buildCount = comp.filter((c) => c.type === "build").length;
      if (buildCount >= 2) {
        for (const c of comp) {
          if (c.type === "build") {
            grid[c.y][c.x] = {
              x: c.x,
              y: c.y,
              type: "freetown",
              ownerId: null,
              prevOwnerId: ownerId,
              color: "#c084fc",
              stable: true,
              decay: 0,
              heat: 0,
              level: 2,
            };
          } else {
            grid[c.y][c.x] = null;
          }
        }
        state.metrics.secessions += 1;
        const oldName = state.builders[ownerId]?.name || "A city";
        pushMilestone(state, "⚑", `${oldName}'s wing seceded → Free Town`, "#c084fc");
        if (emitEvent) {
          emitEvent({ kind: "fx", fx: "secede", x, y, color: "#c084fc", label: "⚑ FREE TOWN" });
        }
      } else {
        // Non-recyclable decay: small decaying debris vanishes to empty land (kills infinite ruin loop!)
        for (const c of comp) {
          grid[c.y][c.x] = null;
        }
      }
      changed = true;
    }
  }

  // Occasional Nomad Free Town sprouting on untouched ancient ruins
  if (state.tick > 0 && state.tick % 24 === 0) {
    const ruins = [];
    let existingFree = 0;
    for (let y = 0; y < GRID_H; y++) {
      for (let x = 0; x < GRID_W; x++) {
        if (grid[y][x]?.type === "freetown") existingFree++;
        if (grid[y][x]?.type === "ruins") {
          const touchingOwnedRoad = neighbors(x, y).some(
            ([nx, ny]) =>
              grid[ny][nx]?.ownerId && (grid[ny][nx]?.type === "road" || grid[ny][nx]?.type === "hall")
          );
          if (!touchingOwnedRoad) ruins.push([x, y]);
        }
      }
    }
    if (existingFree < 3 && ruins.length > 0 && rng() < 0.7) {
      const [rx, ry] = ruins[Math.floor(rng() * ruins.length)];
      grid[ry][rx] = {
        x: rx,
        y: ry,
        type: "freetown",
        ownerId: null,
        color: "#c084fc",
        stable: true,
        decay: 0,
        heat: 0,
        level: 2,
      };
      state.metrics.secessions += 1;
      if (emitEvent) {
        emitEvent({ kind: "fx", fx: "secede", x: rx, y: ry, color: "#c084fc", label: "⚑ FREE TOWN" });
      }
      changed = true;
    }
  }

  return changed;
}

function processOverheat(state, emitEvent) {
  const { grid } = state;
  let changed = false;
  const popped = [];

  for (let y = 0; y < GRID_H; y++) {
    for (let x = 0; x < GRID_W; x++) {
      const t = grid[y][x];
      if (!t || t.type !== "build" || !t.overdense) continue;
      t.heat = (t.heat || 0) + 1;
      changed = true;
      if (t.heat >= OVERHEAT_TICKS_TO_SPARK) {
        popped.push({ x, y, ownerId: t.ownerId });
      }
    }
  }

  for (const p of popped) {
    if (state.builders[p.ownerId]) {
      state.builders[p.ownerId].overheatsSuffered += 1;
    }
    grid[p.y][p.x] = {
      x: p.x,
      y: p.y,
      type: "ruins",
      ownerId: null,
      color: "#64748b",
      stable: true,
      decay: 0,
      heat: 0,
      level: 1,
    };
    for (const [nx, ny] of neighbors(p.x, p.y)) {
      const nt = grid[ny][nx];
      if (nt && nt.ownerId === p.ownerId && nt.type === "build" && !nt.bloomed) {
        nt.heat = Math.min(OVERHEAT_TICKS_TO_SPARK, (nt.heat || 0) + 1);
      }
    }
    state.metrics.overheats += 1;
    const bName = state.builders[p.ownerId]?.name || "A city";
    pushMilestone(state, "🔥", `${bName} overheated (-3)`, "#fb923c");
    if (emitEvent) {
      emitEvent({ kind: "fx", fx: "overheat", x: p.x, y: p.y, color: "#fb923c", label: "-3 🔥" });
    }
  }

  return changed;
}

function processLivingNature(state, rng = Math.random) {
  const { grid, terrain } = state;
  if (state.tick % 6 !== 0) return false;
  const candidates = [];
  for (let y = 0; y < GRID_H; y++) {
    for (let x = 0; x < GRID_W; x++) {
      if (grid[y][x]?.type !== "bloom") continue;
      for (const [nx, ny] of neighbors(x, y)) {
        if (!grid[ny][nx] && terrain[ny][nx] === "fertile") candidates.push([nx, ny]);
      }
    }
  }
  if (candidates.length === 0 || rng() > 0.35) return false;
  const [sx, sy] = candidates[Math.floor(rng() * candidates.length)];
  grid[sy][sx] = {
    x: sx,
    y: sy,
    type: "bloom",
    ownerId: null,
    color: "#34d399",
    stable: true,
    decay: 0,
    heat: 0,
    level: 1,
  };
  return true;
}

function processStarfall(state, emitEvent, rng = Math.random) {
  const { grid, terrain } = state;
  let changed = false;

  if (state.pendingStar) {
    state.pendingStar.ticksLeft -= 1;
    changed = true;
    if (state.pendingStar.ticksLeft <= 0) {
      const { x, y } = state.pendingStar;
      state.pendingStar = null;
      const existing = grid[y][x];
      // Un-cancellable: Starfall crushes anything except a Town Hall!
      if (!existing || existing.type !== "hall") {
        grid[y][x] = {
          x,
          y,
          type: "star",
          ownerId: null,
          color: "#fde047",
          stable: true,
          decay: 0,
          heat: 0,
          level: 1,
        };
        state.metrics.starsSpawned += 1;
        pushMilestone(state, "★", `Starfall landed! (+20)`, "#fde047");
        if (emitEvent) {
          emitEvent({ kind: "fx", fx: "starfall", x, y, color: "#fde047", label: "★" });
        }
      }
    }
    return changed;
  }

  let activeStars = 0;
  for (let y = 0; y < GRID_H; y++)
    for (let x = 0; x < GRID_W; x++)
      if (grid[y][x]?.type === "star") activeStars++;
  if (activeStars >= 2) return false;

  if (state.tick >= (state.nextStarTick || STARFALL_MIN_INTERVAL)) {
    state.nextStarTick =
      state.tick +
      STARFALL_MIN_INTERVAL +
      Math.floor(rng() * (STARFALL_MAX_INTERVAL - STARFALL_MIN_INTERVAL + 1));
    const open = [];
    const fallback = [];
    for (let y = 2; y < GRID_H - 2; y++) {
      for (let x = 2; x < GRID_W - 2; x++) {
        if (terrain[y][x] === "water") continue;
        const cell = grid[y][x];
        if (!cell) {
          const nearOwned = neighbors(x, y).some(([nx, ny]) => Boolean(grid[ny][nx]?.ownerId));
          if (!nearOwned) open.push([x, y]);
          else fallback.push([x, y]);
        } else if (cell.type === "ruins") {
          fallback.push([x, y]);
        }
      }
    }
    const pool = open.length > 0 ? open : fallback;
    if (pool.length > 0) {
      const [sx, sy] = pool[Math.floor(rng() * pool.length)];
      state.pendingStar = { x: sx, y: sy, ticksLeft: STARFALL_TELEGRAPH_TICKS };
      return true;
    }
  }
  return false;
}

export function pickBotAction(state, botId, rng = Math.random) {
  const { grid, terrain } = state;
  const bot = state.builders[botId];
  if (!bot || state.phase !== "playing") return null;

  let hall = null;
  const myTiles = [];
  for (let y = 0; y < GRID_H; y++) {
    for (let x = 0; x < GRID_W; x++) {
      const t = grid[y][x];
      if (t?.ownerId === botId) {
        myTiles.push(t);
        if (t.type === "hall") hall = t;
      }
    }
  }

  if (!hall) {
    const otherHalls = [];
    for (let y = 0; y < GRID_H; y++)
      for (let x = 0; x < GRID_W; x++)
        if (grid[y][x]?.type === "hall") otherHalls.push([x, y]);
    let best = null;
    let bestDist = -1;
    for (let i = 0; i < 60; i++) {
      const x = 3 + Math.floor(rng() * (GRID_W - 6));
      const y = 3 + Math.floor(rng() * (GRID_H - 6));
      if (terrain[y][x] === "water" || grid[y][x]?.ownerId) continue;
      const minD = otherHalls.length
        ? Math.min(...otherHalls.map(([hx, hy]) => Math.abs(hx - x) + Math.abs(hy - y)))
        : 12;
      if (minD < MIN_HALL_DIST) continue;
      if (minD > bestDist) {
        bestDist = minD;
        best = { type: "place", x, y, tool: "build" };
      }
    }
    return best;
  }

  // Strictly adjacent to existing STABLE owned tiles
  const frontier = [];
  const seen = new Set();
  for (const t of myTiles) {
    if (!t.stable) continue;
    for (const [nx, ny] of neighbors(t.x, t.y)) {
      const k = key(nx, ny);
      if (seen.has(k)) continue;
      seen.add(k);
      const cell = grid[ny][nx];
      if (cell && cell.ownerId && (cell.ownerId === botId || cell.stable)) continue;
      if (cell?.type === "star" || cell?.type === "freetown") continue;
      frontier.push({ x: nx, y: ny, terr: terrain[ny][nx], cell });
    }
  }
  if (frontier.length === 0) return null;

  const dry = frontier.filter((f) => f.terr !== "water");

  // Cool any overheating own tile first
  const hot = myTiles.find((t) => t.overdense);
  if (hot && dry.length > 0) {
    const coolSpot = dry.find((f) => Math.abs(f.x - hot.x) + Math.abs(f.y - hot.y) === 1);
    if (coolSpot) return { type: "place", x: coolSpot.x, y: coolSpot.y, tool: "bloom" };
  }

  // Hunt Stars, Free Towns, or Trade Links with Roads
  let target = null;
  let bestTargetDist = Infinity;
  for (let y = 0; y < GRID_H; y++) {
    for (let x = 0; x < GRID_W; x++) {
      const t = grid[y][x];
      if (!t) continue;
      const isGoal =
        t.type === "star" ||
        t.type === "freetown" ||
        (bot.style === "trader" &&
          t.ownerId &&
          t.ownerId !== botId &&
          t.stable &&
          (t.type === "road" || t.type === "hall"));
      if (!isGoal) continue;
      const d = Math.abs(x - hall.x) + Math.abs(y - hall.y);
      if (d < bestTargetDist && d <= 18) {
        bestTargetDist = d;
        target = { x, y };
      }
    }
  }
  if (target && rng() < 0.6) {
    frontier.sort(
      (a, b) =>
        Math.abs(a.x - target.x) +
        Math.abs(a.y - target.y) -
        (Math.abs(b.x - target.x) + Math.abs(b.y - target.y))
    );
    return { type: "place", x: frontier[0].x, y: frontier[0].y, tool: "road" };
  }

  if (dry.length === 0) {
    const w = frontier[Math.floor(rng() * frontier.length)];
    return { type: "place", x: w.x, y: w.y, tool: "road" };
  }

  const ruin = dry.find((f) => f.cell?.type === "ruins");
  if (ruin) return { type: "place", x: ruin.x, y: ruin.y, tool: rng() < 0.5 ? "bloom" : "build" };

  // Keep enough roads to support Citadels
  const roads = myTiles.filter((t) => t.type === "road").length;
  const builds = myTiles.filter((t) => t.type === "build").length;
  if (builds >= 3 && roads < Math.ceil(builds / 3)) {
    const pick = frontier[Math.floor(rng() * frontier.length)];
    return { type: "place", x: pick.x, y: pick.y, tool: "road" };
  }

  const bloomCount = myTiles.filter((t) => t.type === "bloom").length;
  if (builds >= 4 && bloomCount < Math.ceil(builds / 5)) {
    const fertile = dry.find((f) => f.terr === "fertile") || dry[Math.floor(rng() * dry.length)];
    return { type: "place", x: fertile.x, y: fertile.y, tool: "bloom" };
  }

  dry.sort((a, b) => {
    const score = (f) => {
      const adj = neighbors(f.x, f.y);
      const touchesCit = adj.some(([nx, ny]) => Boolean(grid[ny][nx]?.citadelId) && grid[ny][nx]?.ownerId === botId);
      const bCount = adj.filter(([nx, ny]) => grid[ny][nx]?.ownerId === botId && grid[ny][nx]?.type === "build" && !grid[ny][nx]?.citadelId).length;
      const hasRoad = adj.some(([nx, ny]) => grid[ny][nx]?.ownerId === botId && (grid[ny][nx]?.type === "road" || grid[ny][nx]?.type === "hall"));
      let s = (hasRoad ? 4 : 0) + (touchesCit ? -10 : 0);
      if (bCount === 2) s += 7;
      else if (bCount === 1) s += 3;
      else if (bCount >= 3) s -= 8;
      return s + rng();
    };
    return score(b) - score(a);
  });

  const pick = dry[0];
  return { type: "place", x: pick.x, y: pick.y, tool: rng() < 0.65 ? "build" : "road" };
}

const apexApi = {
  GRID_W,
  GRID_H,
  DIRS,
  inBounds,
  neighbors,
  key,
  getMyHallAndTiles(state, agentId) {
    let hall = null;
    const myTiles = [];
    for (let y = 0; y < GRID_H; y++) {
      for (let x = 0; x < GRID_W; x++) {
        const t = state.grid[y][x];
        if (t?.ownerId === agentId) {
          myTiles.push(t);
          if (t.type === "hall") hall = t;
        }
      }
    }
    return { hall, myTiles };
  },
  getFrontier(state, agentId, myTiles) {
    const frontier = [];
    const seen = new Set();
    for (const t of myTiles) {
      if (!t.stable) continue;
      for (const [nx, ny] of neighbors(t.x, t.y)) {
        const k = key(nx, ny);
        if (seen.has(k)) continue;
        seen.add(k);
        const cell = state.grid[ny][nx];
        if (cell && (cell.type === "hall" || cell.type === "star" || cell.type === "freetown")) continue;
        if (cell && cell.ownerId && (cell.ownerId === agentId || cell.stable)) continue;
        frontier.push({ x: nx, y: ny, terr: state.terrain[ny][nx], cell });
      }
    }
    return frontier;
  },
};

function pickChillBotAction(state, botId, rng = Math.random) {
  const { hall, myTiles } = apexApi.getMyHallAndTiles(state, botId);
  if (!hall) return pickBotAction(state, botId, rng);
  // Relaxed neighbor: 55% follows normal heuristic, 45% builds organically nearby
  if (rng() < 0.55) return pickBotAction(state, botId, rng);
  const frontier = apexApi.getFrontier(state, botId, myTiles);
  if (frontier.length === 0) return null;
  const dry = frontier.filter((f) => f.terr !== "water");
  if (dry.length === 0) {
    const w = frontier[Math.floor(rng() * frontier.length)];
    return { type: "place", x: w.x, y: w.y, tool: "road" };
  }
  const pick = dry[Math.floor(rng() * dry.length)];
  const r = rng();
  const tool = r < 0.52 ? "build" : r < 0.8 ? "road" : "bloom";
  return { type: "place", x: pick.x, y: pick.y, tool };
}

export function pickBotActionByDifficulty(state, botId, difficulty = "normal", rng = Math.random) {
  if (difficulty === "apex") {
    try {
      return apexBot.chooseMove(state, { id: botId }, rng, apexApi);
    } catch {
      return pickBotAction(state, botId, rng);
    }
  }
  if (difficulty === "chill") {
    return pickChillBotAction(state, botId, rng);
  }
  return pickBotAction(state, botId, rng);
}

export function applyPlaceAction(room, actorId, action, emitEvent = null, now = Date.now()) {
  const state = room.state;
  if (!state || state.phase !== "playing") return false;
  const builder = state.builders[actorId];
  if (!builder) return false;

  const x = Number(action.x);
  const y = Number(action.y);
  if (!inBounds(x, y)) return false;

  syncCharges(builder, now);
  const existing = state.grid[y][x];
  const under = state.terrain[y][x];

  let hasHall = false;
  const otherHalls = [];
  for (let gy = 0; gy < GRID_H; gy++) {
    for (let gx = 0; gx < GRID_W; gx++) {
      const cell = state.grid[gy][gx];
      if (cell?.type === "hall") {
        if (cell.ownerId === actorId) hasHall = true;
        else otherHalls.push([gx, gy]);
      }
    }
  }

  // First placement founds Town Hall (dry land, minimum distance >= MIN_HALL_DIST from other Halls!)
  if (!hasHall) {
    if (under === "water") return false;
    if (existing && (existing.ownerId || existing.type === "star" || existing.type === "freetown")) {
      return false;
    }
    const tooClose = otherHalls.some(([hx, hy]) => Math.abs(hx - x) + Math.abs(hy - y) < MIN_HALL_DIST);
    if (tooClose) return false;

    const salvaged = existing?.type === "ruins";
    state.grid[y][x] = {
      x,
      y,
      type: "hall",
      ownerId: actorId,
      color: builder.color,
      stable: true,
      decay: 0,
      heat: 0,
      level: 3,
    };
    if (salvaged) builder.salvaged += 1;
    pushMilestone(state, "🏛", `${builder.name} founded a city`, builder.color);
    recomputeWorld(room, emitEvent);
    if (emitEvent) emitEvent({ kind: "fx", fx: "found", x, y, color: builder.color, label: "★ +5" });
    return true;
  }

  if (action.tool === "demolish") {
    if (existing && existing.ownerId === actorId && existing.type !== "hall") {
      // Normal tile clearing is free; severing an active Trade-Link border road costs 1 charge + 6-tick embargo
      const touchingRivals = new Set();
      if (existing.type === "road") {
        for (const [nx, ny] of neighbors(x, y)) {
          const nt = state.grid[ny][nx];
          if (nt && nt.ownerId && nt.ownerId !== actorId && nt.stable && (nt.type === "road" || nt.type === "hall")) {
            const pairKey = [actorId, nt.ownerId].sort().join("|");
            if ((state.tradeEmbargoes?.[pairKey] || 0) <= state.tick) {
              touchingRivals.add(nt.ownerId);
            }
          }
        }
      }
      if (touchingRivals.size > 0) {
        if (builder.charges < 1) return false;
        if (builder.charges === MAX_CHARGES) builder.lastChargeAt = now;
        builder.charges -= 1;
      }
      state.grid[y][x] = null;
      // Apply a 6-tick Trade Embargo to any rival whose Trade Link was actually severed by this demolish
      if (touchingRivals.size > 0) {
        if (!state.tradeEmbargoes) state.tradeEmbargoes = {};
        for (const rivalId of touchingRivals) {
          let stillLinked = false;
          for (let gy = 0; gy < GRID_H && !stillLinked; gy++) {
            for (let gx = 0; gx < GRID_W && !stillLinked; gx++) {
              const ct = state.grid[gy][gx];
              if (!ct || ct.ownerId !== actorId || !ct.stable || (ct.type !== "road" && ct.type !== "hall")) continue;
              for (const [nx, ny] of neighbors(gx, gy)) {
                const nt = state.grid[ny][nx];
                if (nt && nt.ownerId === rivalId && nt.stable && (nt.type === "road" || nt.type === "hall")) {
                  stillLinked = true;
                  break;
                }
              }
            }
          }
          if (!stillLinked) {
            const pairKey = [actorId, rivalId].sort().join("|");
            state.tradeEmbargoes[pairKey] = state.tick + TRADE_EMBARGO_TICKS;
            const rName = state.builders[rivalId]?.name || "rival";
            pushMilestone(state, "✂", `${builder.name} severed trade with ${rName}`, "#f87171");
          }
        }
      }
      recomputeWorld(room, emitEvent);
      return true;
    }
    return false;
  }

  const spec = TOOLS[action.tool];
  if (!spec) return false;
  const isRuinSalvage = Boolean(existing && existing.type === "ruins");
  if (!isRuinSalvage && builder.charges < spec.cost) return false;
  if (under === "water" && !spec.allowWater) return false;
  if (existing && (existing.type === "hall" || existing.type === "star" || existing.type === "freetown")) {
    return false;
  }
  if (existing && existing.ownerId === actorId && existing.type === action.tool) return false;

  // STRICT ADJACENCY RULE: Every post-Hall placement MUST touch an existing STABLE owned tile
  // (or overwrite one of your own existing tiles)
  const isOwnTile = existing?.ownerId === actorId;
  const touchesOwnStable =
    isOwnTile ||
    neighbors(x, y).some(([nx, ny]) => {
      const nt = state.grid[ny][nx];
      return nt && nt.ownerId === actorId && nt.stable;
    });
  if (!touchesOwnStable) return false;

  let salvaged = false;
  if (existing && existing.type === "ruins") {
    salvaged = true;
    builder.salvaged += 1;
  } else if (existing && existing.ownerId && existing.ownerId !== actorId) {
    if (existing.stable) return false;
  }

  if (!salvaged) {
    if (builder.charges === MAX_CHARGES) builder.lastChargeAt = now;
    builder.charges -= spec.cost;
  }

  const prevScore = state.leaderboard.find((b) => b.id === actorId)?.score || 0;
  const prevLinks = state.leaderboard.find((b) => b.id === actorId)?.tradeLinks || 0;

  if (action.tool === "road" && under === "water") {
    state.metrics.bridgesBuilt += 1;
  }

  state.grid[y][x] = {
    x,
    y,
    type: action.tool,
    ownerId: actorId,
    color: builder.color,
    stable: true,
    decay: 0,
    heat: 0,
    level: 1,
    citadelId: null,
    citadelCorner: null,
  };

  if (action.tool === "bloom" && salvaged) {
    for (const [nx, ny] of neighbors(x, y)) {
      if (state.grid[ny][nx]?.type === "ruins") {
        state.grid[ny][nx] = {
          x: nx,
          y: ny,
          type: "bloom",
          ownerId: actorId,
          color: builder.color,
          stable: true,
          decay: 0,
          heat: 0,
          level: 1,
        };
      }
    }
  }

  recomputeWorld(room, emitEvent);
  const newStats = state.leaderboard.find((b) => b.id === actorId);
  const newLinks = newStats?.tradeLinks || 0;
  const delta = (newStats?.score || 0) - prevScore;

  if (emitEvent) {
    if (newLinks > prevLinks) {
      emitEvent({ kind: "fx", fx: "trade", x, y, color: "#fde047", label: "🤝 +15" });
    } else if (salvaged) {
      emitEvent({ kind: "fx", fx: "salvage", x, y, color: "#34d399", label: `+${Math.max(3, delta)} FREE` });
    } else {
      emitEvent({
        kind: "fx",
        fx: "place",
        x,
        y,
        color: builder.color,
        tool: action.tool,
        label: delta > 0 ? `+${delta}` : "",
      });
    }
  }
  return true;
}

export function stepSimulationTick(room, emitEvent = null, now = Date.now(), rng = Math.random) {
  const state = room.state;
  if (!state) return false;

  // Always keep every builder's charges fresh on every tick (fixes stale-charge freeze!)
  for (const b of Object.values(state.builders)) {
    syncCharges(b, now);
  }

  if (state.phase === "podium") {
    state.podiumTicksLeft -= 1;
    if (state.podiumTicksLeft <= 0) {
      resetRoundState(room, rng, now);
    }
    return true;
  }

  state.tick += 1;
  let changed = false;

  if (state.roundStarted) {
    state.ticksRemaining = Math.max(0, state.ticksRemaining - 1);
    changed = true;
    if (state.ticksRemaining <= 0) {
      finishRound(state, state.leaderboard[0] || null, "time", emitEvent);
      return true;
    }
  }

  if (state.tick % 6 === 0 && state.tradeEdges.length > 0) {
    for (const s of state.leaderboard) {
      if (s.tradeLinks > 0 && state.builders[s.id]) {
        state.builders[s.id].tradePulses += s.tradeLinks;
        changed = true;
      }
    }
    if (emitEvent) {
      for (const te of state.tradeEdges) {
        emitEvent({
          kind: "fx",
          fx: "trade_pulse",
          x: (te.x1 + te.x2) / 2,
          y: (te.y1 + te.y2) / 2,
          color: "#fde047",
          label: "+3 🤝",
        });
      }
    }
  }

  if (processCollapseAndSecession(state, emitEvent, rng)) changed = true;
  if (processOverheat(state, emitEvent)) changed = true;
  if (processLivingNature(state, rng)) changed = true;
  if (processStarfall(state, emitEvent, rng)) changed = true;

  if (room.players.length > 0) {
    const diff = state.aiDifficulty || "normal";
    for (const b of Object.values(state.builders)) {
      if (!b.isBot) continue;
      if (diff === "apex") {
        // Evolved v4 champion paced to a brisk, fair human-playable cadence (~1 move per 1.8s)
        if (state.tick % 5 !== 0) {
          const move = pickBotActionByDifficulty(state, b.id, "apex", rng);
          if (move && applyPlaceAction(room, b.id, move, emitEvent, now)) {
            changed = true;
          }
        }
      } else if (diff === "chill") {
        if (state.tick % 3 === 0 || rng() < 0.15) {
          const move = pickBotActionByDifficulty(state, b.id, "chill", rng);
          if (move && applyPlaceAction(room, b.id, move, emitEvent, now)) {
            changed = true;
          }
        }
      } else if (state.tick % 2 === 0 || rng() < 0.45) {
        const move = pickBotActionByDifficulty(state, b.id, "normal", rng);
        if (move && applyPlaceAction(room, b.id, move, emitEvent, now)) {
          changed = true;
        }
      }
    }
  }

  if (changed) recomputeWorld(room, emitEvent);
  return changed;
}

function maybeRecordFinishedMatch(room, helpers) {
  const state = room.state;
  if (!state || state.phase !== "podium" || state.matchRecorded) return;
  state.matchRecorded = true;
  if (typeof helpers?.recordMatch !== "function") return;
  const elapsedTicks = Math.max(1, ROUND_DURATION_TICKS - state.ticksRemaining);
  const saved = helpers.recordMatch({
    round: state.round,
    durationSec: Math.round((elapsedTicks * TICK_MS) / 1000),
    aiDifficulty: state.aiDifficulty || "normal",
    winReason: state.winReason || "score",
    winTiebreak: state.winTiebreak || null,
    winner: state.winner,
    standings: state.leaderboard,
  });
  state.matchSaved = Boolean(saved);
}

export const sprawlGame = {
  id: "sprawl",
  name: "Sprawl",
  tagline: "3 min or first to 200 👑. Expand from your Hall, fuse Citadels, bridge rivers & trade.",
  minPlayers: 1,
  maxPlayers: 12,
  dropIn: true,
  tickMs: TICK_MS,

  createState(room) {
    const temp = { players: room.players, state: null };
    resetRoundState(temp);
    return temp.state;
  },

  onStart(room) {
    ensureMinPlayers(room);
    recomputeWorld(room);
  },

  onJoin(room, player) {
    const state = room.state;
    if (!state) return;
    if (!state.builders[player.id]) {
      state.builders[player.id] = createBuilder(player.id, player.name, player.color, false);
    } else {
      state.builders[player.id].name = player.name;
      state.builders[player.id].color = player.color;
    }
    ensureMinPlayers(room);
    recomputeWorld(room);
  },

  onLeave(room, player) {
    const state = room.state;
    if (!state) return;
    delete state.cursors[player.id];
    if (room.players.length === 0) {
      state.paused = true;
      state.pauseReason = "empty";
    }
    recomputeWorld(room);
  },

  onTick(room, helpers) {
    const state = room.state;
    if (!state) return;
    const now = Date.now();

    // Pause simulation completely when no humans are connected
    if (room.players.length === 0) {
      if (!state.paused || state.pauseReason !== "empty") {
        state.paused = true;
        state.pauseReason = "empty";
      }
      return;
    }

    // Allow Podium countdown to finish cleanly, then reset into calm waiting state
    if (state.phase === "podium") {
      const changed = stepSimulationTick(room, (ev) => helpers.broadcastEvent(ev), now);
      if (changed) helpers.broadcastRoom();
      return;
    }

    // Fresh round waits calmly until a human makes their first move (prevents idle tabs looping bots!)
    if (!state.humanEngagedThisRound) {
      if (!state.paused || state.pauseReason !== "waiting") {
        state.paused = true;
        state.pauseReason = "waiting";
        helpers.broadcastRoom();
      }
      return;
    }

    // Pause if all connected humans have been inactive for HUMAN_IDLE_TIMEOUT_MS
    if (now - (state.lastHumanActionAt || 0) > HUMAN_IDLE_TIMEOUT_MS) {
      if (!state.paused || state.pauseReason !== "idle") {
        state.paused = true;
        state.pauseReason = "idle";
        helpers.broadcastRoom();
      }
      return;
    }

    if (state.paused) {
      state.paused = false;
      state.pauseReason = null;
    }
    const changed = stepSimulationTick(room, (ev) => helpers.broadcastEvent(ev), now);
    if (state.phase === "podium") maybeRecordFinishedMatch(room, helpers);
    if (changed) helpers.broadcastRoom();
  },

  onAction(room, player, action, helpers) {
    const state = room.state;
    if (!state) return;

    if (!state.builders[player.id]) {
      state.builders[player.id] = createBuilder(player.id, player.name, player.color, false);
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
          tool: action.tool || "build",
        };
      } else {
        delete state.cursors[player.id];
      }
      helpers.broadcastEvent({ kind: "cursors", cursors: state.cursors });
      return;
    }

    // Any deliberate human action (place, next_round, set_difficulty, toggle_bot) refreshes activity
    const now = Date.now();
    if (action.type === "place") {
      const wasPaused = state.paused;
      const wasIdlePause = wasPaused && state.pauseReason === "idle";
      if (wasIdlePause) {
        // Clicking anywhere while idle-paused refreshes charges and resumes
        state.paused = false;
        state.pauseReason = null;
        state.lastHumanActionAt = now;
        for (const b of Object.values(state.builders)) {
          b.lastChargeAt = now;
        }
      }
      const ok = applyPlaceAction(room, player.id, action, (ev) => helpers.broadcastEvent(ev), now);
      if (ok) {
        state.humanEngagedThisRound = true;
        state.lastHumanActionAt = now;
        if (state.paused) {
          state.paused = false;
          state.pauseReason = null;
          for (const b of Object.values(state.builders)) {
            b.lastChargeAt = now;
          }
        }
        if (state.phase === "podium") maybeRecordFinishedMatch(room, helpers);
      }
      if (ok || wasIdlePause) helpers.broadcastRoom();
      return;
    }

    if (action.type === "set_difficulty") {
      const current = state.aiDifficulty || "normal";
      const requested = AI_DIFFICULTIES.includes(action.difficulty)
        ? action.difficulty
        : AI_DIFFICULTIES[(AI_DIFFICULTIES.indexOf(current) + 1) % AI_DIFFICULTIES.length];
      if (requested !== current) {
        state.aiDifficulty = requested;
        room.aiDifficulty = requested;
        const diffColors = { chill: "#34d399", normal: "#60a5fa", apex: "#fbbf24" };
        pushMilestone(
          state,
          "🤖",
          `AI difficulty → ${AI_DIFFICULTY_LABELS[requested]}`,
          diffColors[requested]
        );
        helpers.broadcastRoom();
      }
      return;
    }

    if (action.type === "toggle_bot") {
      const activeBots = Object.values(state.builders).filter((b) => b.isBot);
      if (activeBots.length < BOT_PROFILES.length) {
        const next = BOT_PROFILES.find((bp) => !state.builders[bp.id]);
        if (next) {
          state.builders[next.id] = createBuilder(
            next.id,
            next.name,
            next.color,
            true,
            next.style
          );
          recomputeWorld(room);
          helpers.broadcastRoom();
        }
      }
      return;
    }

    if (action.type === "next_round" && state.phase === "podium") {
      resetRoundState(room);
      helpers.broadcastRoom();
      return;
    }
  },

  serialize(room, viewerPlayerId) {
    const state = room.state;
    const now = Date.now();
    const me = state.builders[viewerPlayerId];
    if (me) syncCharges(me, now);
    const botCount = Object.values(state.builders).filter((b) => b.isBot).length;
    const myEmbargoes = {};
    for (const [pairKey, untilTick] of Object.entries(state.tradeEmbargoes || {})) {
      if (untilTick > state.tick) {
        const [a, b] = pairKey.split("|");
        if (a === viewerPlayerId) myEmbargoes[b] = Math.ceil(((untilTick - state.tick) * TICK_MS) / 1000);
        else if (b === viewerPlayerId) myEmbargoes[a] = Math.ceil(((untilTick - state.tick) * TICK_MS) / 1000);
      }
    }
    const starSoon = Boolean(
      !state.pendingStar &&
        state.roundStarted &&
        state.phase === "playing" &&
        (state.nextStarTick || STARFALL_MIN_INTERVAL) - state.tick <= 2
    );
    return {
      round: state.round,
      phase: state.phase,
      roundStarted: state.roundStarted,
      paused: Boolean(state.paused),
      pauseReason: state.pauseReason || null,
      secondsLeft: Math.ceil((state.ticksRemaining * TICK_MS) / 1000),
      podiumSecondsLeft: Math.ceil((state.podiumTicksLeft * TICK_MS) / 1000),
      winScore: WIN_SCORE,
      minHallDist: MIN_HALL_DIST,
      winner: state.winner,
      winReason: state.winReason,
      winTiebreak: state.winTiebreak || null,
      matchSaved: Boolean(state.matchSaved),
      width: state.width,
      height: state.height,
      terrain: state.terrain,
      grid: state.grid,
      cursors: state.cursors,
      tradeEdges: state.tradeEdges,
      myEmbargoes,
      pendingStar: state.pendingStar,
      starSoon,
      leaderboard: state.leaderboard,
      myBreakdown: state.breakdowns?.[viewerPlayerId] || null,
      events: state.events || [],
      myCharges: me ? me.charges : MAX_CHARGES,
      myMaxCharges: MAX_CHARGES,
      myLastChargeAt: me ? me.lastChargeAt : now,
      myRechargeMs: me ? me.rechargeMs : BASE_RECHARGE_MS,
      myGridlocked: Boolean(me?.gridlocked),
      serverNow: now,
      botCount,
      maxBots: BOT_PROFILES.length,
      aiDifficulty: state.aiDifficulty || "normal",
    };
  },
};
