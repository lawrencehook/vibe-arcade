// Sprawl v4 Elo Arena + Game-Feel Telemetry ("Fun Proxies")
// Usage:
//   node scripts/elo-arena.js [--maps=25]
//   node scripts/elo-arena.js --replace=0 --candidate=./scripts/candidates/v4_gen1_a.js [--maps=25]

import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  GRID_W,
  GRID_H,
  DIRS,
  TICK_MS,
  ROUND_DURATION_TICKS,
  inBounds,
  neighbors,
  key,
  sprawlGame,
  applyPlaceAction,
  stepSimulationTick,
  recomputeWorld,
} from "../server/games/sprawl.js";
import { PROFILES, makeHelpers } from "./profiles.js";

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

const api = makeHelpers({ GRID_W, GRID_H, DIRS, inBounds, neighbors, key });

function runMatch(seed, trio) {
  const rng = mulberry32(seed);
  const room = {
    code: "ELO",
    gameId: "sprawl",
    game: sprawlGame,
    status: "playing",
    persistent: true,
    hostId: trio[0].id,
    players: trio.map((p) => ({ id: p.id, name: p.name, color: p.color })),
    state: null,
  };
  room.state = sprawlGame.createState(room);
  recomputeWorld(room);

  let now = 1_000_000;
  const subStepMs = TICK_MS / 3;
  const toolCounts = Object.fromEntries(trio.map((p) => [p.id, { build: 0, road: 0, bloom: 0, demolish: 0 }]));
  let endTick = ROUND_DURATION_TICKS;

  // Game-feel tracking (sample midpoint dynamically from leader timeline)
  let prevLeader = null;
  let leadChanges = 0;
  const leaderHistory = [];

  for (let tick = 1; tick <= ROUND_DURATION_TICKS; tick++) {
    for (let sub = 0; sub < 3; sub++) {
      now += subStepMs;
      const offset = (tick + sub) % 3;
      for (let i = 0; i < 3; i++) {
        const agent = trio[(i + offset) % 3];
        if (room.state.phase !== "playing") break;
        const move = agent.chooseMove(room.state, agent, rng, api);
        if (move && move.type === "place") {
          if (applyPlaceAction(room, agent.id, move, null, now)) {
            if (toolCounts[agent.id][move.tool] !== undefined) {
              toolCounts[agent.id][move.tool] += 1;
            }
          }
        }
      }
      if (room.state.phase === "podium") break;
    }

    if (room.state.phase === "podium") {
      endTick = tick;
      break;
    }

    stepSimulationTick(room, null, now, rng);

    // Track leader transitions after opening 6 ticks
    const lb = room.state.leaderboard;
    if (lb.length > 0) leaderHistory.push(lb[0].id);
    if (tick >= 6 && lb.length > 1 && lb[0].score > lb[1].score) {
      if (prevLeader && prevLeader !== lb[0].id) leadChanges++;
      prevLeader = lb[0].id;
    }

    if (room.state.phase === "podium") {
      endTick = tick;
      break;
    }
  }

  const finalWinnerId = room.state.leaderboard[0]?.id || null;
  const midLeader = leaderHistory.length > 4 ? leaderHistory[Math.floor(leaderHistory.length / 2)] : null;
  const comeback = Boolean(midLeader && finalWinnerId && midLeader !== finalWinnerId);

  return {
    durationSec: Math.round((endTick * TICK_MS) / 1000),
    winReason: room.state.winReason,
    leaderboard: room.state.leaderboard,
    toolCounts,
    tradeEdges: room.state.tradeEdges.length,
    metrics: room.state.metrics,
    leadChanges,
    comeback,
    winnerSeat: trio.findIndex((p) => p.id === finalWinnerId),
  };
}

function computeBradleyTerryElo(ids, wins, games) {
  const n = ids.length;
  const W = Array.from({ length: n }, () => Array(n).fill(0));
  const N = Array.from({ length: n }, () => Array(n).fill(0));

  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      const k = `${ids[i]}|${ids[j]}`;
      W[i][j] = (wins[k] || 0) + 0.25;
      N[i][j] = (games[k] || 0) + 0.5;
    }
  }

  let p = Array(n).fill(1);
  for (let iter = 0; iter < 120; iter++) {
    const next = Array(n).fill(1);
    for (let i = 0; i < n; i++) {
      let num = 0;
      let den = 0;
      for (let j = 0; j < n; j++) {
        if (i === j) continue;
        num += W[i][j];
        den += N[i][j] / (p[i] + p[j]);
      }
      next[i] = num / Math.max(1e-12, den);
    }
    const geoMean = Math.exp(next.reduce((s, v) => s + Math.log(v), 0) / n);
    p = next.map((v) => v / geoMean);
  }

  const elo = {};
  const scale = 400 / Math.log(10);
  for (let i = 0; i < n; i++) elo[ids[i]] = Math.round(1500 + scale * Math.log(p[i]));
  return elo;
}

async function main() {
  const args = Object.fromEntries(
    process.argv.slice(2).map((a) => {
      const [k, v] = a.replace(/^--/, "").split("=");
      return [k, v ?? "true"];
    })
  );

  const mapsPerPod = Number(args.maps || 25);
  const roster = [...PROFILES];

  if (args.replace !== undefined && args.candidate) {
    const slot = Number(args.replace);
    const mod = await import(pathToFileURL(path.resolve(args.candidate)).href);
    const cand = mod.default || mod.profile || mod.CANDIDATE;
    roster[slot] = {
      color: roster[slot].color,
      ...cand,
      id: `slot-${slot}`,
    };
  }

  const pods = [];
  for (let i = 0; i < roster.length; i++)
    for (let j = i + 1; j < roster.length; j++)
      for (let k = j + 1; k < roster.length; k++) pods.push([roster[i], roster[j], roster[k]]);

  const pairWins = {};
  const pairGames = {};
  const agg = Object.fromEntries(
    roster.map((p) => [
      p.id,
      {
        name: p.name,
        slot: roster.indexOf(p),
        games: 0,
        firsts: 0,
        scoreSum: 0,
        citadelsSum: 0,
        tradeSum: 0,
        starsSum: 0,
        fedSum: 0,
        overheatSum: 0,
        tools: { build: 0, road: 0, bloom: 0 },
      },
    ])
  );

  let totalMatches = 0;
  let durationSum = 0;
  let crownWins = 0;
  let leadChangesSum = 0;
  let comebacks = 0;
  const seatWins = [0, 0, 0];
  const engage = { citadels: 0, bridges: 0, trades: 0, stars: 0, feds: 0, overheats: 0 };
  const totals = { citadels: 0, bridges: 0, trades: 0, stars: 0, feds: 0, overheats: 0 };

  for (let podIdx = 0; podIdx < pods.length; podIdx++) {
    const trio = pods[podIdx];
    for (let m = 0; m < mapsPerPod; m++) {
      // Rotate starting seat across maps for exact seat-fairness measurement
      const rot = m % 3;
      const seated = [trio[rot], trio[(rot + 1) % 3], trio[(rot + 2) % 3]];
      const seed = 20000 + podIdx * 1000 + m * 17;
      const res = runMatch(seed, seated);

      totalMatches++;
      durationSum += res.durationSec;
      if (res.winReason === "score") crownWins++;
      leadChangesSum += res.leadChanges;
      if (res.comeback) comebacks++;
      if (res.winnerSeat >= 0) seatWins[res.winnerSeat]++;

      if (res.metrics.citadelsFormed > 0) engage.citadels++;
      if (res.metrics.bridgesBuilt > 0) engage.bridges++;
      if (res.tradeEdges > 0) engage.trades++;
      if (res.metrics.starsHarvested > 0) engage.stars++;
      if (res.metrics.federations > 0) engage.feds++;
      if (res.metrics.overheats > 0) engage.overheats++;

      totals.citadels += res.metrics.citadelsFormed;
      totals.bridges += res.metrics.bridgesBuilt;
      totals.trades += res.tradeEdges;
      totals.stars += res.metrics.starsHarvested;
      totals.feds += res.metrics.federations;
      totals.overheats += res.metrics.overheats;

      const lb = res.leaderboard;
      const topScore = lb[0]?.score ?? 0;
      const winners = lb.filter((b) => b.score === topScore);

      for (const b of lb) {
        const a = agg[b.id];
        if (!a) continue;
        a.games++;
        if (b.score === topScore) a.firsts += 1 / winners.length;
        a.scoreSum += b.score;
        a.citadelsSum += b.citadels;
        a.tradeSum += b.tradeLinks;
        a.starsSum += b.stars;
        a.fedSum += b.federations;
        a.overheatSum += b.overheats;
        const tc = res.toolCounts[b.id];
        if (tc) {
          a.tools.build += tc.build;
          a.tools.road += tc.road;
          a.tools.bloom += tc.bloom;
        }
      }

      for (let i = 0; i < lb.length; i++) {
        for (let j = i + 1; j < lb.length; j++) {
          const a = lb[i];
          const b = lb[j];
          const kab = `${a.id}|${b.id}`;
          const kba = `${b.id}|${a.id}`;
          pairGames[kab] = (pairGames[kab] || 0) + 1;
          pairGames[kba] = (pairGames[kba] || 0) + 1;
          if (a.score > b.score) pairWins[kab] = (pairWins[kab] || 0) + 1;
          else if (b.score > a.score) pairWins[kba] = (pairWins[kba] || 0) + 1;
          else {
            pairWins[kab] = (pairWins[kab] || 0) + 0.5;
            pairWins[kba] = (pairWins[kba] || 0) + 0.5;
          }
        }
      }
    }
  }

  const elo = computeBradleyTerryElo(
    roster.map((p) => p.id),
    pairWins,
    pairGames
  );

  const ranked = roster
    .map((p) => {
      const a = agg[p.id];
      const totalTools = Math.max(1, a.tools.build + a.tools.road + a.tools.bloom);
      return {
        slot: a.slot,
        id: p.id,
        name: p.name,
        elo: elo[p.id],
        winPct: +((a.firsts / a.games) * 100).toFixed(1),
        avgScore: +(a.scoreSum / a.games).toFixed(1),
        citadels: +(a.citadelsSum / a.games).toFixed(1),
        trades: +(a.tradeSum / a.games).toFixed(2),
        stars: +(a.starsSum / a.games).toFixed(2),
        feds: +(a.fedSum / a.games).toFixed(2),
        overheats: +(a.overheatSum / a.games).toFixed(1),
        mix: `${Math.round((a.tools.build / totalTools) * 100)}B/${Math.round((a.tools.road / totalTools) * 100)}R/${Math.round((a.tools.bloom / totalTools) * 100)}L`,
      };
    })
    .sort((a, b) => b.elo - a.elo);

  const pct = (n) => `${Math.round((n / totalMatches) * 100)}%`;
  const per = (n) => (n / totalMatches).toFixed(1);

  console.log(
    `TOURNAMENT: ${totalMatches} matches (${mapsPerPod}/pod) | avgDur=${(durationSum / totalMatches).toFixed(1)}s | crownWins=${pct(crownWins)}`
  );
  console.log(
    `GAME-FEEL : leadChanges=${per(leadChangesSum)}/match | comebacks=${pct(comebacks)} | seatWin=${seatWins.map(pct).join("/")}`
  );
  console.log(
    `MECHANICS : Citadels=${pct(engage.citadels)}(${per(totals.citadels)}) | Bridges=${pct(engage.bridges)}(${per(totals.bridges)}) | Trades=${pct(engage.trades)}(${per(totals.trades)}) | Stars=${pct(engage.stars)}(${per(totals.stars)}) | Feds=${pct(engage.feds)}(${per(totals.feds)}) | Overheat=${pct(engage.overheats)}(${per(totals.overheats)})`
  );
  console.log(
    "Rank | Slot | Profile          |  Elo | Win%  | Score | Cit | Trd  | Str  | Fed  | Hot  | Mix(B/R/L)"
  );
  console.log(
    "-----+------+------------------+------+-------+-------+-----+------+------+------+------+-----------"
  );
  ranked.forEach((r, i) => {
    console.log(
      `#${i + 1}   |  [${r.slot}] | ${r.name.padEnd(16)} | ${String(r.elo).padStart(4)} | ${String(r.winPct).padStart(5)}% | ${String(r.avgScore).padStart(5)} | ${String(r.citadels).padStart(3)} | ${String(r.trades).padStart(4)} | ${String(r.stars).padStart(4)} | ${String(r.feds).padStart(4)} | ${String(r.overheats).padStart(4)} | ${r.mix}`
    );
  });

  console.log("\nH2H Win% (row beats col):");
  console.log("                 " + ranked.map((r) => r.name.slice(0, 8).padStart(9)).join(""));
  for (const r1 of ranked) {
    const row =
      r1.name.slice(0, 16).padEnd(17) +
      ranked
        .map((r2) => {
          if (r1.id === r2.id) return "        -";
          const k = `${r1.id}|${r2.id}`;
          return `${Math.round(((pairWins[k] || 0) / Math.max(1, pairGames[k] || 1)) * 100)}%`.padStart(9);
        })
        .join("");
    console.log(row);
  }
}

main();
