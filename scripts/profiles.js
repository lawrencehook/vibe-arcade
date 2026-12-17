// Sprawl v4 Baseline 5-Profile Roster (Playstyles + Skill Tiers)
// Strictly respects v4 locality (adjacent to stable owned tiles) and MIN_HALL_DIST = 7.

import { MIN_HALL_DIST } from "../server/games/sprawl.js";
import v4Gen1Winner from "./candidates/v4_gen1_b.js";

export function makeHelpers({ GRID_W, GRID_H, DIRS, inBounds, neighbors, key }) {
  function getMyHallAndTiles(state, agentId) {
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
  }

  function pickHallSpot(state, rng, preferWater = false) {
    const others = [];
    for (let y = 0; y < GRID_H; y++)
      for (let x = 0; x < GRID_W; x++)
        if (state.grid[y][x]?.type === "hall") others.push([x, y]);

    let best = null;
    let bestScore = -1e9;
    for (let i = 0; i < 80; i++) {
      const x = 2 + Math.floor(rng() * (GRID_W - 4));
      const y = 2 + Math.floor(rng() * (GRID_H - 4));
      if (state.terrain[y][x] === "water") continue;
      const cell = state.grid[y][x];
      if (cell && (cell.ownerId || cell.type === "star" || cell.type === "freetown")) continue;
      const minD = others.length
        ? Math.min(...others.map(([hx, hy]) => Math.abs(hx - x) + Math.abs(hy - y)))
        : 12;
      if (minD < MIN_HALL_DIST) continue;
      const nearWater = neighbors(x, y).some(([nx, ny]) => state.terrain[ny][nx] === "water") ? 1 : 0;
      const nearFertile = neighbors(x, y).filter(([nx, ny]) => state.terrain[ny][nx] === "fertile").length;
      const onRuin = cell?.type === "ruins" ? 1 : 0;
      const centerDist = Math.abs(x - GRID_W / 2) + Math.abs(y - GRID_H / 2);
      const sc =
        Math.min(minD, 12) +
        (preferWater ? nearWater * 5 : 0) +
        nearFertile * 0.6 +
        onRuin * 2 -
        centerDist * 0.25 +
        rng() * 0.6;
      if (sc > bestScore) {
        bestScore = sc;
        best = { type: "place", x, y, tool: "build" };
      }
    }
    return best;
  }

  function getFrontier(state, agentId, myTiles) {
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
  }

  function findTargets(state, agentId, includeNeighborRoads = true) {
    const targets = [];
    for (let y = 0; y < GRID_H; y++) {
      for (let x = 0; x < GRID_W; x++) {
        const t = state.grid[y][x];
        if (!t) continue;
        if (t.type === "star") targets.push({ x, y, kind: "star", priority: 10 });
        else if (t.type === "freetown") targets.push({ x, y, kind: "freetown", priority: 8 });
        else if (
          includeNeighborRoads &&
          t.ownerId &&
          t.ownerId !== agentId &&
          t.stable &&
          (t.type === "road" || t.type === "hall")
        ) {
          targets.push({ x, y, kind: "trade", ownerId: t.ownerId, priority: 7 });
        }
      }
    }
    return targets;
  }

  return {
    GRID_W,
    GRID_H,
    DIRS,
    MIN_HALL_DIST,
    inBounds,
    neighbors,
    key,
    getMyHallAndTiles,
    pickHallSpot,
    getFrontier,
    findTargets,
  };
}

// Slot 0: CasualNovice — bounded human-like casual player (55% decision cadence, noisy choices)
const CasualNovice = {
  id: "slot-0",
  name: "CasualNovice",
  color: "#f87171",
  chooseMove(state, agent, rng, api) {
    if (rng() > 0.55) return null; // realistic casual human click pace
    const { hall, myTiles } = api.getMyHallAndTiles(state, agent.id);
    if (!hall) return api.pickHallSpot(state, rng, false);
    const frontier = api.getFrontier(state, agent.id, myTiles);
    if (frontier.length === 0) return null;
    const dry = frontier.filter((f) => f.terr !== "water");
    if (dry.length === 0) return { type: "place", x: frontier[0].x, y: frontier[0].y, tool: "road" };

    // Sometimes spots a nearby Star or Ruin
    const ruin = dry.find((f) => f.cell?.type === "ruins");
    if (ruin && rng() < 0.7) return { type: "place", x: ruin.x, y: ruin.y, tool: "build" };

    const pick = dry[Math.floor(rng() * dry.length)];
    const r = rng();
    const tool = r < 0.58 ? "build" : r < 0.82 ? "road" : "bloom";
    return { type: "place", x: pick.x, y: pick.y, tool };
  },
};

// Slot 1: RoadTrader — bridges rivers, chases Stars, Free Towns, and Trade Links
const RoadTrader = {
  id: "slot-1",
  name: "RoadTrader",
  color: "#fbbf24",
  chooseMove(state, agent, rng, api) {
    const { hall, myTiles } = api.getMyHallAndTiles(state, agent.id);
    if (!hall) return api.pickHallSpot(state, rng, true);
    const frontier = api.getFrontier(state, agent.id, myTiles);
    if (frontier.length === 0) return null;

    const linkedOwners = new Set();
    for (const t of myTiles) {
      if (t.type !== "road" && t.type !== "hall") continue;
      for (const [nx, ny] of api.neighbors(t.x, t.y)) {
        const nt = state.grid[ny][nx];
        if (nt?.ownerId && nt.ownerId !== agent.id && nt.stable && (nt.type === "road" || nt.type === "hall")) {
          linkedOwners.add(nt.ownerId);
        }
      }
    }

    const targets = api
      .findTargets(state, agent.id, true)
      .filter((tg) => tg.kind !== "trade" || !linkedOwners.has(tg.ownerId));
    if (state.pendingStar) {
      targets.push({ x: state.pendingStar.x, y: state.pendingStar.y, kind: "star", priority: 9 });
    }

    if (targets.length > 0) {
      let bestPair = null;
      let bestDist = Infinity;
      for (const tg of targets) {
        for (const f of frontier) {
          const d = Math.abs(f.x - tg.x) + Math.abs(f.y - tg.y) - tg.priority * 0.4;
          if (d < bestDist) {
            bestDist = d;
            bestPair = f;
          }
        }
      }
      if (bestPair && bestDist <= 14) {
        return { type: "place", x: bestPair.x, y: bestPair.y, tool: "road" };
      }
    }

    const dry = frontier.filter((f) => f.terr !== "water");
    if (dry.length === 0) return { type: "place", x: frontier[0].x, y: frontier[0].y, tool: "road" };

    dry.sort((a, b) => {
      const sc = (f) => {
        const adj = api.neighbors(f.x, f.y);
        const road = adj.some(
          ([nx, ny]) =>
            state.grid[ny][nx]?.ownerId === agent.id &&
            (state.grid[ny][nx]?.type === "road" || state.grid[ny][nx]?.type === "hall")
        );
        const touchesCit = adj.some(([nx, ny]) => state.grid[ny][nx]?.ownerId === agent.id && state.grid[ny][nx]?.citadelId);
        const bc = adj.filter(([nx, ny]) => state.grid[ny][nx]?.ownerId === agent.id && state.grid[ny][nx]?.type === "build").length;
        return (road ? 5 : 0) + (touchesCit ? -10 : 0) + (bc === 2 ? 4 : bc >= 3 ? -8 : 1) + rng();
      };
      return sc(b) - sc(a);
    });
    return { type: "place", x: dry[0].x, y: dry[0].y, tool: rng() < 0.72 ? "build" : "bloom" };
  },
};

// Slot 2: EcoGardener — fertile Blooms, riverfront piers, Ruins salvage, road-backed cottages
const EcoGardener = {
  id: "slot-2",
  name: "EcoGardener",
  color: "#34d399",
  chooseMove(state, agent, rng, api) {
    const { hall, myTiles } = api.getMyHallAndTiles(state, agent.id);
    if (!hall) return api.pickHallSpot(state, rng, true);
    const frontier = api.getFrontier(state, agent.id, myTiles);
    const dry = frontier.filter((f) => f.terr !== "water");
    if (dry.length === 0) return frontier.length ? { type: "place", x: frontier[0].x, y: frontier[0].y, tool: "road" } : null;

    const ruin = dry.find((f) => f.cell?.type === "ruins");
    if (ruin) return { type: "place", x: ruin.x, y: ruin.y, tool: "bloom" };

    const hot = myTiles.find((t) => t.overdense);
    if (hot) {
      const cool = dry.find((f) => Math.abs(f.x - hot.x) + Math.abs(f.y - hot.y) === 1);
      if (cool) return { type: "place", x: cool.x, y: cool.y, tool: "bloom" };
    }

    const roads = myTiles.filter((t) => t.type === "road").length;
    const builds = myTiles.filter((t) => t.type === "build").length;
    if (builds >= 3 && roads < Math.ceil(builds / 3)) {
      return { type: "place", x: frontier[Math.floor(rng() * frontier.length)].x, y: frontier[Math.floor(rng() * frontier.length)].y, tool: "road" };
    }

    const bloomRatio = myTiles.filter((t) => t.type === "bloom").length / Math.max(1, myTiles.length);
    if (bloomRatio < 0.28) {
      dry.sort((a, b) => {
        const sc = (f) => {
          const adjB = api.neighbors(f.x, f.y).filter(([nx, ny]) => state.grid[ny][nx]?.ownerId === agent.id && state.grid[ny][nx]?.type === "build").length;
          return adjB * 3 + (f.terr === "fertile" ? 3 : 0) + rng();
        };
        return sc(b) - sc(a);
      });
      return { type: "place", x: dry[0].x, y: dry[0].y, tool: "bloom" };
    }

    dry.sort((a, b) => {
      const sc = (f) => {
        const adj = api.neighbors(f.x, f.y);
        const nearWater = adj.some(([nx, ny]) => state.terrain[ny][nx] === "water");
        const nearBloom = adj.some(([nx, ny]) => state.grid[ny][nx]?.type === "bloom");
        const nearRoad = adj.some(([nx, ny]) => state.grid[ny][nx]?.ownerId === agent.id && (state.grid[ny][nx]?.type === "road" || state.grid[ny][nx]?.type === "hall"));
        const touchesCit = adj.some(([nx, ny]) => state.grid[ny][nx]?.ownerId === agent.id && state.grid[ny][nx]?.citadelId);
        const bc = adj.filter(([nx, ny]) => state.grid[ny][nx]?.ownerId === agent.id && state.grid[ny][nx]?.type === "build").length;
        return (nearWater ? 3 : 0) + (nearBloom ? 3 : 0) + (nearRoad ? 4 : 0) + (touchesCit ? -10 : 0) + (bc >= 3 ? -8 : bc === 2 ? 4 : 0) + rng();
      };
      return sc(b) - sc(a);
    });
    return { type: "place", x: dry[0].x, y: dry[0].y, tool: "build" };
  },
};

// Slot 3: CitadelArchitect — deliberate spaced road-backed 2x2 Citadels + Bloom avenues
const CitadelArchitect = {
  id: "slot-3",
  name: "CitadelArchitect",
  color: "#38bdf8",
  chooseMove(state, agent, rng, api) {
    const { hall, myTiles } = api.getMyHallAndTiles(state, agent.id);
    if (!hall) return api.pickHallSpot(state, rng, false);
    const frontier = api.getFrontier(state, agent.id, myTiles);
    const dry = frontier.filter((f) => f.terr !== "water");
    if (dry.length === 0) return frontier.length ? { type: "place", x: frontier[0].x, y: frontier[0].y, tool: "road" } : null;

    const hot = myTiles.find((t) => t.overdense);
    if (hot) {
      const cool = dry.find((f) => Math.abs(f.x - hot.x) + Math.abs(f.y - hot.y) === 1);
      if (cool) return { type: "place", x: cool.x, y: cool.y, tool: "bloom" };
    }

    const ruin = dry.find((f) => f.cell?.type === "ruins");
    if (ruin) return { type: "place", x: ruin.x, y: ruin.y, tool: "bloom" };

    // Build avenues of Roads to unlock spaced Citadel sites
    const roads = myTiles.filter((t) => t.type === "road").length;
    const builds = myTiles.filter((t) => t.type === "build").length;
    if (builds >= 4 && roads < Math.ceil(builds / 3)) {
      dry.sort((a, b) => {
        const sc = (f) => {
          const adjR = api.neighbors(f.x, f.y).filter(([nx, ny]) => state.grid[ny][nx]?.ownerId === agent.id && (state.grid[ny][nx]?.type === "road" || state.grid[ny][nx]?.type === "hall")).length;
          const adjC = api.neighbors(f.x, f.y).filter(([nx, ny]) => state.grid[ny][nx]?.ownerId === agent.id && state.grid[ny][nx]?.citadelId).length;
          return (adjR === 1 ? 4 : 0) + (adjC > 0 ? 3 : 0) + rng();
        };
        return sc(b) - sc(a);
      });
      return { type: "place", x: dry[0].x, y: dry[0].y, tool: "road" };
    }

    // Score cells for clean road-backed 2x2 Citadels (strictly avoiding Citadel-touching-Citadel!)
    dry.sort((a, b) => {
      const sc = (f) => {
        const adj = api.neighbors(f.x, f.y);
        const touchesCit = adj.some(([nx, ny]) => state.grid[ny][nx]?.ownerId === agent.id && state.grid[ny][nx]?.citadelId);
        const unfusedB = adj.filter(([nx, ny]) => state.grid[ny][nx]?.ownerId === agent.id && state.grid[ny][nx]?.type === "build" && !state.grid[ny][nx]?.citadelId).length;
        const nearRoad = adj.some(([nx, ny]) => state.grid[ny][nx]?.ownerId === agent.id && (state.grid[ny][nx]?.type === "road" || state.grid[ny][nx]?.type === "hall"));
        const nearBloom = adj.some(([nx, ny]) => state.grid[ny][nx]?.type === "bloom");
        let s = (nearRoad ? 5 : 0) + (nearBloom ? 2 : 0);
        if (touchesCit) s -= 12;
        if (unfusedB === 2) s += 10;
        else if (unfusedB === 1) s += 4;
        else if (unfusedB >= 3) s -= 10;
        return s + rng() * 0.5;
      };
      return sc(b) - sc(a);
    });

    const top = dry[0];
    const touchesCit = api.neighbors(top.x, top.y).some(([nx, ny]) => state.grid[ny][nx]?.ownerId === agent.id && state.grid[ny][nx]?.citadelId);
    if (touchesCit) return { type: "place", x: top.x, y: top.y, tool: rng() < 0.55 ? "bloom" : "road" };
    return { type: "place", x: top.x, y: top.y, tool: "build" };
  },
};

// Slot 4: BalancedTactician — mixes Citadels, Blooms, Starfalls, and Trade Links
const BalancedTactician = {
  id: "slot-4",
  name: "BalancedTactician",
  color: "#a78bfa",
  chooseMove(state, agent, rng, api) {
    const { hall, myTiles } = api.getMyHallAndTiles(state, agent.id);
    if (!hall) return api.pickHallSpot(state, rng, true);
    const frontier = api.getFrontier(state, agent.id, myTiles);
    if (frontier.length === 0) return null;
    const dry = frontier.filter((f) => f.terr !== "water");

    const hot = myTiles.find((t) => t.overdense);
    if (hot && dry.length) {
      const cool = dry.find((f) => Math.abs(f.x - hot.x) + Math.abs(f.y - hot.y) === 1);
      if (cool) return { type: "place", x: cool.x, y: cool.y, tool: "bloom" };
    }

    // Opportunistically chase nearby Stars / Free Towns (within 8 steps)
    const goals = api.findTargets(state, agent.id, false);
    if (state.pendingStar) goals.push({ x: state.pendingStar.x, y: state.pendingStar.y, kind: "star", priority: 9 });
    if (goals.length > 0) {
      let bestF = null;
      let bestD = Infinity;
      for (const g of goals) {
        for (const f of frontier) {
          const d = Math.abs(f.x - g.x) + Math.abs(f.y - g.y);
          if (d < bestD) {
            bestD = d;
            bestF = f;
          }
        }
      }
      if (bestF && bestD <= 8) return { type: "place", x: bestF.x, y: bestF.y, tool: "road" };
    }

    if (dry.length === 0) return { type: "place", x: frontier[0].x, y: frontier[0].y, tool: "road" };

    const ruin = dry.find((f) => f.cell?.type === "ruins");
    if (ruin) return { type: "place", x: ruin.x, y: ruin.y, tool: "bloom" };

    const roads = myTiles.filter((t) => t.type === "road").length;
    const blooms = myTiles.filter((t) => t.type === "bloom").length;
    if (myTiles.length > 4 && roads < myTiles.length * 0.28) {
      return { type: "place", x: frontier[Math.floor(rng() * frontier.length)].x, y: frontier[Math.floor(rng() * frontier.length)].y, tool: "road" };
    }
    if (myTiles.length > 5 && blooms < myTiles.length * 0.18) {
      return { type: "place", x: dry[Math.floor(rng() * dry.length)].x, y: dry[Math.floor(rng() * dry.length)].y, tool: "bloom" };
    }

    dry.sort((a, b) => {
      const sc = (f) => {
        const adj = api.neighbors(f.x, f.y);
        const nearRoad = adj.some(([nx, ny]) => state.grid[ny][nx]?.ownerId === agent.id && (state.grid[ny][nx]?.type === "road" || state.grid[ny][nx]?.type === "hall"));
        const touchesCit = adj.some(([nx, ny]) => state.grid[ny][nx]?.ownerId === agent.id && state.grid[ny][nx]?.citadelId);
        const unfusedB = adj.filter(([nx, ny]) => state.grid[ny][nx]?.ownerId === agent.id && state.grid[ny][nx]?.type === "build" && !state.grid[ny][nx]?.citadelId).length;
        return (nearRoad ? 4 : 0) + (touchesCit ? -10 : 0) + (unfusedB === 2 ? 7 : unfusedB >= 3 ? -8 : 1) + rng();
      };
      return sc(b) - sc(a);
    });
    return { type: "place", x: dry[0].x, y: dry[0].y, tool: "build" };
  },
};

const Slot0 = { ...v4Gen1Winner, id: "slot-0", color: "#f87171" };

export const PROFILES = [Slot0, RoadTrader, EcoGardener, CitadelArchitect, BalancedTactician];
