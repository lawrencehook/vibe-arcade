// Headless multi-agent simulation & analytics harness for Sprawl v3
// Explicitly tests a ruthless Build-Spammer against Architect, Trader, Gardener, and Balanced!

import {
  GRID_W,
  GRID_H,
  TICK_MS,
  ROUND_DURATION_TICKS,
  sprawlGame,
  applyPlaceAction,
  stepSimulationTick,
  recomputeWorld,
  neighbors,
  key,
} from "../server/games/sprawl.js";

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ARCHETYPES = [
  { id: "p-spam", name: "RawSpam", color: "#f87171", kind: "spammer" },
  { id: "p-cbspam", name: "Cit+Bloom", color: "#f472b6", kind: "cbspammer" },
  { id: "p-arch", name: "Architect", color: "#38bdf8", kind: "architect" },
  { id: "p-trade", name: "Trader", color: "#fbbf24", kind: "trader" },
  { id: "p-bal", name: "Balanced", color: "#a78bfa", kind: "balanced" },
];

function chooseAgentMove(state, agent, rng) {
  const { grid, terrain } = state;
  let hall = null;
  const myTiles = [];
  for (let y = 0; y < GRID_H; y++) {
    for (let x = 0; x < GRID_W; x++) {
      const t = grid[y][x];
      if (t?.ownerId === agent.id) {
        myTiles.push(t);
        if (t.type === "hall") hall = t;
      }
    }
  }

  // Found Town Hall
  if (!hall) {
    const others = [];
    for (let y = 0; y < GRID_H; y++)
      for (let x = 0; x < GRID_W; x++)
        if (grid[y][x]?.type === "hall") others.push([x, y]);
    let best = null;
    let bestD = -1;
    for (let i = 0; i < 40; i++) {
      const x = 2 + Math.floor(rng() * (GRID_W - 4));
      const y = 2 + Math.floor(rng() * (GRID_H - 4));
      if (terrain[y][x] === "water" || grid[y][x]?.ownerId || grid[y][x]?.type === "star") continue;
      const d = others.length
        ? Math.min(...others.map(([hx, hy]) => Math.abs(hx - x) + Math.abs(hy - y)))
        : 10;
      if (d > bestD) {
        bestD = d;
        best = { type: "place", x, y, tool: "build" };
      }
    }
    return best;
  }

  // Frontier adjacent to owned tiles
  const frontier = [];
  const seen = new Set();
  for (const t of myTiles) {
    for (const [nx, ny] of neighbors(t.x, t.y)) {
      const k = key(nx, ny);
      if (seen.has(k)) continue;
      seen.add(k);
      const cell = grid[ny][nx];
      if (cell && (cell.type === "hall" || cell.type === "star" || cell.type === "freetown")) continue;
      if (cell && cell.ownerId && (cell.ownerId === agent.id || cell.stable)) continue;
      frontier.push({ x: nx, y: ny, terr: terrain[ny][nx], cell });
    }
  }
  if (frontier.length === 0) return null;
  const dry = frontier.filter((f) => f.terr !== "water");

  // 1. RUTHLESS RAW SPAMMER: Only clicks Build near its hall
  if (agent.kind === "spammer") {
    if (dry.length === 0) return null;
    dry.sort(
      (a, b) =>
        Math.abs(a.x - hall.x) +
        Math.abs(a.y - hall.y) -
        (Math.abs(b.x - hall.x) + Math.abs(b.y - hall.y))
    );
    return { type: "place", x: dry[0].x, y: dry[0].y, tool: "build" };
  }

  // 2. CITADEL + BLOOM SPAMMER (the exact exploit the user discovered!):
  //    Alternates tight 2x2 Builds + Blooms in its own corner, NEVER builds Roads or chases Stars!
  if (agent.kind === "cbspammer") {
    if (dry.length === 0) return null;
    const bloomCount = myTiles.filter((t) => t.type === "bloom").length;
    const buildCount = myTiles.filter((t) => t.type === "build").length;
    if (buildCount >= 2 && bloomCount < Math.ceil(buildCount / 4)) {
      dry.sort(
        (a, b) =>
          Math.abs(a.x - hall.x) + Math.abs(a.y - hall.y) - (Math.abs(b.x - hall.x) + Math.abs(b.y - hall.y))
      );
      return { type: "place", x: dry[0].x, y: dry[0].y, tool: "bloom" };
    }
    dry.sort((a, b) => {
      const sc = (f) =>
        neighbors(f.x, f.y).filter(([nx, ny]) => grid[ny][nx]?.ownerId === agent.id && grid[ny][nx]?.type === "build")
          .length * 3 -
        (Math.abs(f.x - hall.x) + Math.abs(f.y - hall.y)) * 0.3;
      return sc(b) - sc(a);
    });
    return { type: "place", x: dry[0].x, y: dry[0].y, tool: "build" };
  }

  // Cool overheating tiles for non-spammers
  const hot = myTiles.find((t) => t.overdense);
  if (hot && dry.length > 0) {
    const cool = dry.find((f) => Math.abs(f.x - hot.x) + Math.abs(f.y - hot.y) <= 2);
    if (cool) return { type: "place", x: cool.x, y: cool.y, tool: "bloom" };
  }

  // Find Star / Free Town / Trade target
  let target = null;
  let bestTargetDist = Infinity;
  for (let y = 0; y < GRID_H; y++) {
    for (let x = 0; x < GRID_W; x++) {
      const t = grid[y][x];
      if (!t) continue;
      const goal =
        t.type === "star" ||
        t.type === "freetown" ||
        ((agent.kind === "trader" || agent.kind === "balanced") &&
          t.ownerId &&
          t.ownerId !== agent.id &&
          (t.type === "road" || t.type === "hall"));
      if (!goal) continue;
      const d = Math.abs(x - hall.x) + Math.abs(y - hall.y);
      if (d < bestTargetDist && d <= 18) {
        bestTargetDist = d;
        target = { x, y };
      }
    }
  }

  if (agent.kind === "trader" && target && rng() < 0.78) {
    frontier.sort(
      (a, b) =>
        Math.abs(a.x - target.x) +
        Math.abs(a.y - target.y) -
        (Math.abs(b.x - target.x) + Math.abs(b.y - target.y))
    );
    return { type: "place", x: frontier[0].x, y: frontier[0].y, tool: "road" };
  }

  if (agent.kind === "balanced" && target && rng() < 0.45) {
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

  if (agent.kind === "gardener") {
    const ruin = dry.find((f) => f.cell?.type === "ruins");
    if (ruin) return { type: "place", x: ruin.x, y: ruin.y, tool: "bloom" };
    const fertile = dry.find((f) => f.terr === "fertile");
    if (fertile && rng() < 0.5) return { type: "place", x: fertile.x, y: fertile.y, tool: "bloom" };
    // Build next to blooms / water without overcrowding
    dry.sort((a, b) => {
      const sc = (f) => {
        const adj = neighbors(f.x, f.y);
        const bc = adj.filter(([nx, ny]) => grid[ny][nx]?.ownerId === agent.id && grid[ny][nx]?.type === "build").length;
        const nearBloom = adj.some(([nx, ny]) => grid[ny][nx]?.type === "bloom");
        const nearWater = adj.some(([nx, ny]) => terrain[ny][nx] === "water");
        return (nearBloom ? 4 : 0) + (nearWater ? 3 : 0) + (bc === 2 ? 3 : bc >= 3 ? -6 : 1) + rng();
      };
      return sc(b) - sc(a);
    });
    const pick = dry[0];
    return { type: "place", x: pick.x, y: pick.y, tool: rng() < 0.62 ? "build" : rng() < 0.85 ? "bloom" : "road" };
  }

  // Architect / Balanced / Trader fallback: clean 2x2 Citadels with Roads & Blooms!
  const bloomCount = myTiles.filter((t) => t.type === "bloom").length;
  const buildCount = myTiles.filter((t) => t.type === "build").length;
  if (buildCount >= 3 && bloomCount < Math.ceil(buildCount / 5)) {
    const spot = dry.find((f) => f.terr === "fertile") || dry[Math.floor(rng() * dry.length)];
    return { type: "place", x: spot.x, y: spot.y, tool: "bloom" };
  }

  dry.sort((a, b) => {
    const sc = (f) => {
      const adj = neighbors(f.x, f.y);
      const bc = adj.filter(([nx, ny]) => grid[ny][nx]?.ownerId === agent.id && grid[ny][nx]?.type === "build").length;
      const supported = adj.some(
        ([nx, ny]) => grid[ny][nx]?.type === "road" || grid[ny][nx]?.type === "bloom" || grid[ny][nx]?.type === "hall"
      );
      const nearWater = adj.some(([nx, ny]) => terrain[ny][nx] === "water");
      let s = 0;
      if (bc === 2) s += 5;
      else if (bc === 1) s += 2;
      else if (bc >= 3) s -= 8;
      if (supported) s += 3;
      if (nearWater) s += 2;
      return s + rng();
    };
    return sc(b) - sc(a);
  });

  const pick = dry[0];
  const r = rng();
  return { type: "place", x: pick.x, y: pick.y, tool: r < 0.6 ? "build" : r < 0.82 ? "road" : "bloom" };
}

function runRound(seed, agents) {
  const rng = mulberry32(seed);
  const room = {
    code: "SIM",
    gameId: "sprawl",
    game: sprawlGame,
    status: "playing",
    persistent: true,
    hostId: agents[0].id,
    players: agents.map((a) => ({ id: a.id, name: a.name, color: a.color })),
    state: null,
  };
  room.state = sprawlGame.createState(room);
  recomputeWorld(room);

  let now = 1_000_000;
  let endTick = ROUND_DURATION_TICKS;

  for (let tick = 1; tick <= ROUND_DURATION_TICKS; tick++) {
    now += TICK_MS;
    for (const a of agents) {
      // Spammers try to click EVERY tick (aggressive spam!); others click realistically ~70% of ticks
      const rate = a.kind === "spammer" || a.kind === "cbspammer" ? 1.0 : 0.7;
      if (rng() < rate) {
        const move = chooseAgentMove(room.state, a, rng);
        if (move) applyPlaceAction(room, a.id, move, null, now);
      }
    }
    stepSimulationTick(room, null, now, rng);
    if (room.state.phase === "podium") {
      endTick = tick;
      break;
    }
  }

  return {
    durationSec: Math.round((endTick * TICK_MS) / 1000),
    winReason: room.state.winReason,
    winner: room.state.winner?.name || "none",
    leaderboard: room.state.leaderboard,
    metrics: room.state.metrics,
    tradeEdges: room.state.tradeEdges.length,
  };
}

function summarize(label, agents, runs = 20) {
  const results = [];
  for (let i = 0; i < runs; i++) results.push(runRound(2000 + i * 41, agents));

  const avg = (fn) => +(results.reduce((s, r) => s + fn(r), 0) / runs).toFixed(1);
  const wins = {};
  const scores = {};
  const overheats = {};
  for (const r of results) {
    wins[r.winner] = (wins[r.winner] || 0) + 1;
    for (const b of r.leaderboard) {
      scores[b.name] = (scores[b.name] || 0) + b.score;
      overheats[b.name] = (overheats[b.name] || 0) + (b.overheats || 0);
    }
  }

  const byScore = results.filter((r) => r.winReason === "score").length;
  console.log(`\n=== ${label} (${runs} rounds) ===`);
  console.log(
    `  Avg duration: ${avg((r) => r.durationSec)}s | Crown wins: ${byScore}/${runs} | Trade links: ${avg((r) => r.tradeEdges)} | Stars: ${avg((r) => r.metrics.starsHarvested)}/${avg((r) => r.metrics.starsSpawned)} | Federations: ${avg((r) => r.metrics.federations)} | Overheats: ${avg((r) => r.metrics.overheats)}`
  );
  for (const a of agents) {
    console.log(
      `  - ${a.name.padEnd(10)}: avgScore=${String(Math.round((scores[a.name] || 0) / runs)).padStart(3)} | wins=${String(wins[a.name] || 0).padStart(2)}/${runs} | avgOverheats=${((overheats[a.name] || 0) / runs).toFixed(1)}`
    );
  }
}

summarize("SOLO CITADEL+BLOOM SPAM (can it cheese < 60s?)", [ARCHETYPES[1]], 15);
summarize("CIT+BLOOM SPAM vs ARCHITECT (1v1)", [ARCHETYPES[1], ARCHETYPES[2]], 20);
summarize("ALL 5 ARCHETYPES (5-player)", ARCHETYPES, 20);
