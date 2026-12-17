#!/usr/bin/env node
// Turn-based Sprawl v4 Test Harness (zero wall-clock timers, 100% real v4 engine!)
// Mirrors elo-arena.js 500ms sub-step interleaving (3 sub-steps = 1 simulation tick),
// allowing a human or AI agent to duel ApexSovereign (or Chill/Normal) turn-by-turn.
//
// CLI usage (stateless per-command for agents & scripts):
//   node scripts/turn-arena.js new [--seed=42] [--opponents=apex,apex] [--name=Antigravity]
//   node scripts/turn-arena.js status [--frontier]
//   node scripts/turn-arena.js move <build|road|bloom|demolish> <x> <y>
//   node scripts/turn-arena.js pass
//   node scripts/turn-arena.js batch "build 10 8; road 11 8; build 11 9"
//   node scripts/turn-arena.js play   (interactive terminal REPL for humans)

import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import {
  GRID_W,
  GRID_H,
  DIRS,
  TICK_MS,
  ROUND_DURATION_TICKS,
  WIN_SCORE,
  MIN_HALL_DIST,
  BASE_REACH,
  ROAD_REACH_LIMIT,
  inBounds,
  neighbors,
  key,
  sprawlGame,
  applyPlaceAction,
  stepSimulationTick,
  recomputeWorld,
  syncCharges,
  pickBotActionByDifficulty,
} from "../server/games/sprawl.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_SAVE = path.join(__dirname, ".turn-match.json");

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

function makeRngFromState(rngState) {
  let a = rngState >>> 0;
  return {
    next() {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    },
    getState() {
      return a >>> 0;
    },
  };
}

function serializeMatch(match) {
  // Convert Sets inside state (announcedTrades) to arrays for JSON persistence
  const clone = structuredClone({
    ...match,
    room: {
      ...match.room,
      game: undefined,
      state: {
        ...match.room.state,
        announcedTrades: [...(match.room.state.announcedTrades || [])],
      },
    },
  });
  return JSON.stringify(clone);
}

function deserializeMatch(raw) {
  const m = JSON.parse(raw);
  m.room.game = sprawlGame;
  m.room.state.announcedTrades = new Set(m.room.state.announcedTrades || []);
  return m;
}

function saveMatch(match, savePath = DEFAULT_SAVE) {
  fs.writeFileSync(savePath, serializeMatch(match), "utf8");
}

function loadMatch(savePath = DEFAULT_SAVE) {
  if (!fs.existsSync(savePath)) {
    throw new Error(`No active match at ${savePath}. Run: node scripts/turn-arena.js new`);
  }
  return deserializeMatch(fs.readFileSync(savePath, "utf8"));
}

const OPPONENT_META = [
  { id: "opp-1", name: "Milo", color: "#a78bfa", glyph: "1" },
  { id: "opp-2", name: "Pip", color: "#fb923c", glyph: "2" },
  { id: "opp-3", name: "Nova", color: "#f472b6", glyph: "3" },
];

export function createTurnMatch({
  seed = Math.floor(Math.random() * 1_000_000),
  opponents = ["apex", "apex"],
  playerName = "You",
  apexCadence = "full", // "full" = every sub-step like elo-arena, "live" = live server paced (4/5 ticks)
} = {}) {
  const rngObj = makeRngFromState(seed);
  const rng = () => rngObj.next();
  const now = 1_000_000;

  const human = { id: "human", name: playerName, color: "#38bdf8", isBot: false, glyph: "Y" };
  const bots = opponents.map((diff, idx) => {
    const meta = OPPONENT_META[idx % OPPONENT_META.length];
    return {
      id: meta.id,
      name: `${meta.name}(${diff})`,
      color: meta.color,
      isBot: true,
      difficulty: diff,
      glyph: meta.glyph,
    };
  });

  // Put all seats in room.players so createState does NOT auto-spawn extra live bots
  const seats = [human, ...bots];
  const room = {
    code: "TURN",
    gameId: "sprawl",
    game: sprawlGame,
    status: "playing",
    persistent: true,
    hostId: human.id,
    players: seats.map((s) => ({ id: s.id, name: s.name, color: s.color })),
    state: null,
  };

  // Create state with deterministic seed + synthetic clock
  room.state = sprawlGame.createState(room);
  // Re-generate terrain with deterministic seeded RNG & fresh synthetic clock!
  const { terrain, grid } = createSeededMap(rng);
  room.state.terrain = terrain;
  room.state.grid = grid;
  for (const s of seats) {
    const b = room.state.builders[s.id];
    if (b) {
      b.isBot = false; // We drive bots explicitly in turn-step loop so stepSimulationTick won't double-move them!
      b.lastChargeAt = now;
      b.charges = 5;
    }
  }
  room.state.nextStarTick = 12 + Math.floor(rng() * 13);
  recomputeWorld(room);

  const match = {
    seed,
    rngState: rngObj.getState(),
    now,
    tick: 1,
    sub: 0, // 0, 1, 2 (each sub = 500ms)
    turnIdx: 0, // index inside current sub-step's rotated seat order
    apexCadence,
    seats,
    room,
    toolCounts: Object.fromEntries(seats.map((s) => [s.id, { build: 0, road: 0, bloom: 0, demolish: 0, pass: 0 }])),
    recentLog: [],
    history: [],
    turnCount: 0,
  };

  // Advance until it's the human's first actionable turn
  advanceToHumanTurn(match);
  return match;
}

function createSeededMap(rng) {
  const terrain = Array.from({ length: GRID_H }, () => Array(GRID_W).fill("land"));
  const grid = Array.from({ length: GRID_H }, () => Array(GRID_W).fill(null));

  let rx = Math.floor(GRID_W * (0.4 + rng() * 0.2));
  for (let y = 0; y < GRID_H; y++) {
    terrain[y][rx] = "water";
    if (rx + 1 < GRID_W && rng() < 0.7) terrain[y][rx + 1] = "water";
    const drift = rng();
    if (drift < 0.28 && rx > 6) rx--;
    else if (drift > 0.72 && rx < GRID_W - 7) rx++;
  }

  for (let i = 0; i < 6; i++) {
    const cx = 2 + Math.floor(rng() * (GRID_W - 4));
    const cy = 2 + Math.floor(rng() * (GRID_H - 4));
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const nx = cx + dx;
        const ny = cy + dy;
        if (inBounds(nx, ny) && terrain[ny][nx] === "land" && Math.abs(dx) + Math.abs(dy) <= 2 && rng() < 0.7) {
          terrain[ny][nx] = "fertile";
        }
      }
    }
  }

  const wildTarget = 6 + Math.floor(rng() * 3);
  for (let i = 0; i < 60 && wildTarget > 0; i++) {
    const x = 1 + Math.floor(rng() * (GRID_W - 2));
    const y = 1 + Math.floor(rng() * (GRID_H - 2));
    if (terrain[y][x] === "land" && !grid[y][x]) {
      grid[y][x] = { x, y, type: "bloom", ownerId: null, color: "#34d399", stable: true, decay: 0, heat: 0, level: 1 };
      let count = 0;
      for (let gy = 0; gy < GRID_H; gy++) for (let gx = 0; gx < GRID_W; gx++) if (grid[gy][gx]?.type === "bloom") count++;
      if (count >= wildTarget) break;
    }
  }

  for (let i = 0; i < 4; i++) {
    for (let a = 0; a < 30; a++) {
      const x = 2 + Math.floor(rng() * (GRID_W - 4));
      const y = 2 + Math.floor(rng() * (GRID_H - 4));
      if (terrain[y][x] !== "water" && !grid[y][x]) {
        grid[y][x] = { x, y, type: "ruins", ownerId: null, color: "#94a3b8", stable: true, decay: 0, heat: 0, level: 1 };
        break;
      }
    }
  }

  return { terrain, grid };
}

function getTurnOrder(match) {
  const n = match.seats.length;
  const offset = (match.tick + match.sub) % n;
  const order = [];
  for (let i = 0; i < n; i++) order.push(match.seats[(i + offset) % n]);
  return order;
}

function humanHasAdjacentRuin(state, playerId) {
  for (let y = 0; y < GRID_H; y++) {
    for (let x = 0; x < GRID_W; x++) {
      const t = state.grid[y][x];
      if (t?.ownerId === playerId && t.stable) {
        for (const [nx, ny] of neighbors(x, y)) {
          if (state.grid[ny][nx]?.type === "ruins") return true;
        }
      }
    }
  }
  return false;
}

function humanHasHall(state, playerId) {
  for (let y = 0; y < GRID_H; y++)
    for (let x = 0; x < GRID_W; x++)
      if (state.grid[y][x]?.ownerId === playerId && state.grid[y][x]?.type === "hall") return true;
  return false;
}

function executeBotSubStep(match, seat, rng) {
  const state = match.room.state;
  const b = state.builders[seat.id];
  syncCharges(b, match.now);

  // Respect live cadence if requested
  if (match.apexCadence === "live") {
    if (match.sub !== 0) return;
    if (seat.difficulty === "chill" && !(match.tick % 3 === 0 || rng() < 0.15)) return;
    if (seat.difficulty === "normal" && !(match.tick % 2 === 0 || rng() < 0.45)) return;
    if (seat.difficulty === "apex" && match.tick % 5 === 0) return;
  } else {
    // Full tournament cadence (elo-arena parity)
    if (seat.difficulty === "chill" && (match.sub !== 0 || match.tick % 2 === 1)) return;
    if (seat.difficulty === "normal" && match.sub === 2) return;
  }

  const move = pickBotActionByDifficulty(state, seat.id, seat.difficulty || "apex", rng);
  if (move && move.type === "place") {
    const events = [];
    const ok = applyPlaceAction(match.room, seat.id, move, (ev) => events.push(ev), match.now);
    if (ok) {
      match.toolCounts[seat.id][move.tool] = (match.toolCounts[seat.id][move.tool] || 0) + 1;
      const fxLabels = events.filter((e) => e.label && e.fx !== "place").map((e) => e.label).join(" ");
      match.recentLog.push(
        `[T${match.tick}.${match.sub}] ${seat.name}: ${move.tool} (${move.x},${move.y})${fxLabels ? " -> " + fxLabels : ""}`
      );
      match.history.push({ tick: match.tick, sub: match.sub, actor: seat.id, ...move, fx: fxLabels });
    }
  }
}

export function advanceToHumanTurn(match) {
  const rngObj = makeRngFromState(match.rngState);
  const rng = () => rngObj.next();
  const subStepMs = TICK_MS / 3; // 500ms

  while (match.room.state.phase === "playing" && match.tick <= ROUND_DURATION_TICKS) {
    const order = getTurnOrder(match);

    while (match.turnIdx < order.length && match.room.state.phase === "playing") {
      const seat = order[match.turnIdx];
      if (!seat.isBot) {
        const b = match.room.state.builders[seat.id];
        syncCharges(b, match.now);
        const canAct = !humanHasHall(match.room.state, seat.id) || b.charges >= 1 || humanHasAdjacentRuin(match.room.state, seat.id);
        if (canAct) {
          match.rngState = rngObj.getState();
          return; // Pause cleanly for human/agent decision!
        }
        // Auto-skip 0-charge sub-steps when no free salvage exists
        match.turnIdx++;
      } else {
        executeBotSubStep(match, seat, rng);
        match.turnIdx++;
      }
    }

    if (match.room.state.phase !== "playing") break;

    // Advance sub-step clock
    match.turnIdx = 0;
    match.sub += 1;
    match.now += subStepMs;

    if (match.sub >= 3) {
      match.sub = 0;
      const tickEvents = [];
      stepSimulationTick(match.room, (ev) => tickEvents.push(ev), match.now, rng);
      for (const ev of tickEvents) {
        if (ev.label && ev.fx !== "trade_pulse") {
          match.recentLog.push(`[T${match.tick} TICK] ${ev.label} @ (${ev.x},${ev.y})`);
        }
      }
      match.tick += 1;
    }
  }

  match.rngState = rngObj.getState();
}

export function applyHumanMove(match, tool, x, y) {
  const state = match.room.state;
  if (state.phase !== "playing") {
    return { ok: false, error: `Match already ended (${state.winner?.name || "Draw"} won).` };
  }
  const order = getTurnOrder(match);
  const seat = order[match.turnIdx];
  if (!seat || seat.isBot) {
    return { ok: false, error: "Not human's turn." };
  }

  match.recentLog = [];
  if (tool === "pass") {
    match.toolCounts[seat.id].pass += 1;
    match.recentLog.push(`[T${match.tick}.${match.sub}] ${seat.name}: PASS (banking charges)`);
    match.history.push({ tick: match.tick, sub: match.sub, actor: seat.id, tool: "pass" });
    match.turnIdx++;
    match.turnCount++;
    advanceToHumanTurn(match);
    return { ok: true };
  }

  if (!["build", "road", "bloom", "demolish"].includes(tool)) {
    return { ok: false, error: `Unknown tool "${tool}". Use build, road, bloom, demolish, or pass.` };
  }
  const xi = Number(x);
  const yi = Number(y);
  if (!Number.isInteger(xi) || !Number.isInteger(yi) || !inBounds(xi, yi)) {
    return { ok: false, error: `Coordinates (${x},${y}) out of bounds (0..${GRID_W - 1}, 0..${GRID_H - 1}).` };
  }

  const events = [];
  const ok = applyPlaceAction(
    match.room,
    seat.id,
    { type: "place", x: xi, y: yi, tool },
    (ev) => events.push(ev),
    match.now
  );
  if (!ok) {
    return {
      ok: false,
      error: `Illegal move: ${tool} (${xi},${yi}). Check adjacency, reach, water, hall distance (>=${MIN_HALL_DIST}), or charges.`,
    };
  }

  match.toolCounts[seat.id][tool] = (match.toolCounts[seat.id][tool] || 0) + 1;
  const fxLabels = events.filter((e) => e.label && e.fx !== "place").map((e) => e.label).join(" ");
  match.recentLog.push(
    `[T${match.tick}.${match.sub}] ${seat.name}: ${tool} (${xi},${yi})${fxLabels ? " -> " + fxLabels : ""}`
  );
  match.history.push({ tick: match.tick, sub: match.sub, actor: seat.id, tool, x: xi, y: yi, fx: fxLabels });
  match.turnIdx++;
  match.turnCount++;
  advanceToHumanTurn(match);
  return { ok: true };
}

function ownerPrefix(match, ownerId) {
  const s = match.seats.find((x) => x.id === ownerId);
  return s ? s.glyph : ".";
}

function tileCode(match, x, y) {
  const { grid, terrain, pendingStar } = match.room.state;
  const t = grid[y][x];
  if (pendingStar && pendingStar.x === x && pendingStar.y === y) {
    return `?*`;
  }
  if (!t) {
    const terr = terrain[y][x];
    if (terr === "water") return "~~";
    if (terr === "fertile") return ",,";
    return "..";
  }
  if (t.type === "star") return "**";
  if (t.type === "freetown") return "FT";
  if (t.type === "ruins") return "xx";
  if (t.type === "bloom" && !t.ownerId) return "wL";

  const p = ownerPrefix(match, t.ownerId);
  let ch = "?";
  if (t.type === "hall") ch = "H";
  else if (t.type === "build") ch = t.citadelId ? "C" : "B";
  else if (t.type === "road") ch = terrain[y][x] === "water" ? "=" : "r";
  else if (t.type === "bloom") ch = "L";
  if (t.overdense && t.heat > 0) ch = "!";
  else if (!t.stable) ch = ch.toLowerCase();
  return `${p}${ch}`;
}

export function renderBoard(match, showFrontier = false) {
  const state = match.room.state;
  const lines = [];
  const human = match.seats[0];
  const hb = state.builders[human.id];
  syncCharges(hb, match.now);

  const secLeft = Math.ceil((state.ticksRemaining * TICK_MS) / 1000);
  lines.push(
    `=== SPRAWL TURN ARENA | Seed ${match.seed} | Tick ${match.tick}/${ROUND_DURATION_TICKS} (sub ${match.sub}, ~${secLeft}s left) | Phase: ${state.phase.toUpperCase()} ===`
  );

  // Leaderboard + charges
  for (const lb of state.leaderboard) {
    const b = state.builders[lb.id];
    syncCharges(b, match.now);
    const glyph = ownerPrefix(match, lb.id);
    const tags = [
      lb.citadels ? `Cit:${lb.citadels}` : "",
      lb.tradeLinks ? `Tr:${lb.tradeLinks}` : "",
      lb.stars ? `Star:${lb.stars}` : "",
      lb.federations ? `Fed:${lb.federations}` : "",
      lb.overheats ? `Hot:${lb.overheats}` : "",
    ]
      .filter(Boolean)
      .join(" ");
    lines.push(
      `  [${glyph}] ${lb.name.padEnd(14)} Score: ${String(lb.score).padStart(3)}/${WIN_SCORE}  Chg: ${b.charges}/5 (${b.rechargeMs}ms${b.gridlocked ? " GRIDLOCK" : ""})  ${tags}`
    );
  }

  // Human score breakdown
  const bd = state.breakdowns?.[human.id];
  if (bd) {
    const parts = Object.entries(bd)
      .filter(([, v]) => v !== 0)
      .map(([k, v]) => `${k}:${v > 0 ? "+" : ""}${v}`);
    if (parts.length) lines.push(`  Your breakdown: ${parts.join(" | ")}`);
  }

  // Pending / active objectives
  const objs = [];
  if (state.pendingStar) {
    objs.push(`PENDING STAR (${state.pendingStar.x},${state.pendingStar.y}) in ${state.pendingStar.ticksLeft} ticks`);
  } else if ((state.nextStarTick || 12) - state.tick <= 2 && state.roundStarted) {
    objs.push(`STARFALL SOON (~${Math.max(1, (state.nextStarTick || 12) - state.tick)} ticks)`);
  }
  for (const [pk, until] of Object.entries(state.tradeEmbargoes || {})) {
    if (until > state.tick) {
      const [a, b] = pk.split("|");
      const na = state.builders[a]?.name || a;
      const nb = state.builders[b]?.name || b;
      objs.push(`EMBARGO ${na}↔${nb} (${until - state.tick}t)`);
    }
  }
  for (let y = 0; y < GRID_H; y++) {
    for (let x = 0; x < GRID_W; x++) {
      const t = state.grid[y][x];
      if (t?.type === "star") objs.push(`STAR (${x},${y}) +20`);
      if (t?.type === "freetown") objs.push(`FREETOWN (${x},${y}) +15`);
      if (t?.type === "ruins") objs.push(`ruin (${x},${y})`);
    }
  }
  if (objs.length) lines.push(`  Objectives: ${objs.join(" | ")}`);

  // Recent log since last turn
  if (match.recentLog.length > 0) {
    lines.push("  Recent moves:");
    for (const l of match.recentLog.slice(-10)) lines.push(`    ${l}`);
  }

  // ASCII map with coordinates
  lines.push("");
  let hdr = "    ";
  for (let x = 0; x < GRID_W; x++) hdr += String(x).padStart(2, " ") + " ";
  lines.push(hdr);
  for (let y = 0; y < GRID_H; y++) {
    let row = String(y).padStart(2, " ") + ": ";
    for (let x = 0; x < GRID_W; x++) {
      row += tileCode(match, x, y) + " ";
    }
    lines.push(row);
  }
  lines.push("  Legend: .. land | ,, fertile | ~~ water | wL wildBloom | xx ruin | ** Star | ?* incomingStar | FT FreeTown");
  lines.push("  Owners: Y=You, 1=Milo, 2=Pip | H=Hall B=Build C=Citadel r=Road ==Bridge L=Bloom !=Overheating");

  if (showFrontier && state.phase === "playing") {
    const frontier = [];
    const seen = new Set();
    for (let y = 0; y < GRID_H; y++) {
      for (let x = 0; x < GRID_W; x++) {
        const t = state.grid[y][x];
        if (t?.ownerId === human.id && t.stable) {
          for (const [nx, ny] of neighbors(x, y)) {
            const k = key(nx, ny);
            if (seen.has(k)) continue;
            seen.add(k);
            const c = state.grid[ny][nx];
            if (c && (c.type === "hall" || c.type === "star" || c.type === "freetown")) continue;
            if (c && c.ownerId && (c.ownerId === human.id || c.stable)) continue;
            const terr = state.terrain[ny][nx];
            const note = c?.type === "ruins" ? "RUIN(FREE+3)" : terr === "water" ? "WATER(road)" : terr === "fertile" ? "FERTILE" : "land";
            frontier.push(`(${nx},${ny})[${note}]`);
          }
        }
      }
    }
    if (frontier.length > 0) {
      lines.push(`  Legal frontier (${frontier.length}): ${frontier.join(" ")}`);
    } else if (!humanHasHall(state, human.id)) {
      lines.push(`  No Hall yet! Place your Hall on any dry land tile >= ${MIN_HALL_DIST} Manhattan from rival Halls.`);
    }
  }

  if (state.phase === "podium") {
    lines.push("");
    lines.push(
      `*** MATCH COMPLETE! Winner: ${state.winner?.name || "Draw"} (${state.winReason}${state.winTiebreak ? `, tiebreak: ${state.winTiebreak}` : ""}) after ${match.tick} ticks (${match.turnCount} your turns) ***`
    );
    lines.push("  Tool Mix:");
    for (const s of match.seats) {
      const tc = match.toolCounts[s.id];
      lines.push(`    ${s.name.padEnd(14)} build:${tc.build} road:${tc.road} bloom:${tc.bloom} demolish:${tc.demolish} pass:${tc.pass}`);
    }
    lines.push("  Milestones:");
    for (const ev of (state.events || []).slice(0, 12)) {
      lines.push(`    ${ev.icon} ${ev.text}`);
    }
  }

  return lines.join("\n");
}

function parseFlags(args) {
  const flags = {};
  const pos = [];
  for (const a of args) {
    if (a.startsWith("--")) {
      const [k, v] = a.slice(2).split("=");
      flags[k] = v === undefined ? true : v;
    } else {
      pos.push(a);
    }
  }
  return { flags, pos };
}

async function runCli() {
  const { flags, pos } = parseFlags(process.argv.slice(2));
  const cmd = pos[0] || "status";
  const savePath = flags.file ? path.resolve(flags.file) : DEFAULT_SAVE;

  if (cmd === "new") {
    const seed = flags.seed !== undefined ? Number(flags.seed) : Math.floor(Math.random() * 1_000_000);
    const opponents = flags.opponents ? String(flags.opponents).split(",").filter(Boolean) : ["apex", "apex"];
    const playerName = flags.name || "Antigravity";
    const apexCadence = flags.cadence || "full";
    const match = createTurnMatch({ seed, opponents, playerName, apexCadence });
    saveMatch(match, savePath);
    console.log(renderBoard(match, Boolean(flags.frontier)));
    return;
  }

  if (cmd === "status") {
    const match = loadMatch(savePath);
    console.log(renderBoard(match, Boolean(flags.frontier)));
    return;
  }

  if (cmd === "move") {
    const match = loadMatch(savePath);
    const [, tool, x, y] = pos;
    const res = applyHumanMove(match, tool, x, y);
    if (!res.ok) {
      console.error("ERROR:", res.error);
      process.exit(1);
    }
    saveMatch(match, savePath);
    console.log(renderBoard(match, Boolean(flags.frontier)));
    return;
  }

  if (cmd === "pass") {
    const match = loadMatch(savePath);
    const res = applyHumanMove(match, "pass");
    if (!res.ok) {
      console.error("ERROR:", res.error);
      process.exit(1);
    }
    saveMatch(match, savePath);
    console.log(renderBoard(match, Boolean(flags.frontier)));
    return;
  }

  if (cmd === "batch") {
    const match = loadMatch(savePath);
    const steps = String(pos[1] || "")
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean);
    for (const s of steps) {
      if (match.room.state.phase !== "playing") break;
      const parts = s.split(/\s+/);
      const res = parts[0] === "pass" ? applyHumanMove(match, "pass") : applyHumanMove(match, parts[0], parts[1], parts[2]);
      if (!res.ok) {
        console.error(`Batch stopped at "${s}": ${res.error}`);
        saveMatch(match, savePath);
        console.log(renderBoard(match, Boolean(flags.frontier)));
        process.exit(1);
      }
    }
    saveMatch(match, savePath);
    console.log(renderBoard(match, Boolean(flags.frontier)));
    return;
  }

  if (cmd === "play") {
    let match;
    try {
      match = loadMatch(savePath);
    } catch {
      match = createTurnMatch({
        seed: flags.seed ? Number(flags.seed) : Math.floor(Math.random() * 1_000_000),
        opponents: flags.opponents ? String(flags.opponents).split(",") : ["apex", "apex"],
        playerName: flags.name || "Player",
        apexCadence: flags.cadence || "full",
      });
      saveMatch(match, savePath);
    }
    console.log(renderBoard(match, true));
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const prompt = () => {
      if (match.room.state.phase !== "playing") {
        rl.close();
        return;
      }
      rl.question("\nMove (build|road|bloom|demolish x y | pass | status | quit): ", (line) => {
        const parts = line.trim().split(/\s+/);
        if (!parts[0] || parts[0] === "quit" || parts[0] === "q") {
          rl.close();
          return;
        }
        if (parts[0] === "status") {
          console.log(renderBoard(match, true));
        } else if (parts[0] === "pass") {
          applyHumanMove(match, "pass");
          saveMatch(match, savePath);
          console.log(renderBoard(match, true));
        } else {
          const res = applyHumanMove(match, parts[0], parts[1], parts[2]);
          if (!res.ok) console.log("!", res.error);
          else {
            saveMatch(match, savePath);
            console.log(renderBoard(match, true));
          }
        }
        prompt();
      });
    };
    prompt();
    return;
  }

  console.error(`Unknown command: ${cmd}`);
  process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli();
}
