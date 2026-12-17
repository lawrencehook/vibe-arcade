// Gen 1 Candidate B — Waterfront Citadel + Trade Hybrid ("RiverCitadel") v3
// Strictly adjacent, zero-overheat, zero-gridlock, leader-aware Sprawl strategist.

const GRID_W = 28;
const GRID_H = 18;
const BASE_REACH = 6;
const ROAD_REACH_LIMIT = 18;
const WIN_SCORE = 160;
const DIRS = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

function inBounds(x, y) {
  return x >= 0 && x < GRID_W && y >= 0 && y < GRID_H;
}

function idx(x, y) {
  return y * GRID_W + x;
}

function analyzeBoard(state, agentId) {
  const { grid, terrain } = state;
  let hall = null;
  const myTiles = [];
  const otherHalls = [];
  const stars = [];
  const freetowns = [];
  const bloomCool = new Uint8Array(GRID_W * GRID_H);
  const bloomSafe = new Uint8Array(GRID_W * GRID_H);
  const waterAdj = new Uint8Array(GRID_W * GRID_H);
  const myStableAdj = new Uint8Array(GRID_W * GRID_H);

  for (let y = 0; y < GRID_H; y++) {
    for (let x = 0; x < GRID_W; x++) {
      const id = idx(x, y);
      for (const [dx, dy] of DIRS) {
        const nx = x + dx;
        const ny = y + dy;
        if (inBounds(nx, ny) && terrain[ny][nx] === "water") {
          waterAdj[id] = 1;
          break;
        }
      }

      const t = grid[y][x];
      if (!t) continue;
      if (t.ownerId === agentId) {
        myTiles.push(t);
        if (t.type === "hall") hall = t;
        if (t.stable) {
          for (const [dx, dy] of DIRS) {
            const nx = x + dx;
            const ny = y + dy;
            if (inBounds(nx, ny)) myStableAdj[idx(nx, ny)] = 1;
          }
        }
      } else if (t.type === "hall") {
        otherHalls.push(t);
      } else if (t.type === "star") {
        stars.push(t);
      } else if (t.type === "freetown") {
        freetowns.push(t);
      }

      if (t.type === "bloom") {
        const coolR = terrain[y][x] === "fertile" ? 2 : 1;
        const reachR = terrain[y][x] === "fertile" ? 3 : 2;
        for (let dy = -reachR; dy <= reachR; dy++) {
          for (let dx = -reachR; dx <= reachR; dx++) {
            const md = Math.abs(dx) + Math.abs(dy);
            const nx = x + dx;
            const ny = y + dy;
            if (md <= reachR && inBounds(nx, ny)) {
              const nid = idx(nx, ny);
              bloomSafe[nid] = 1;
              if (md <= coolR) bloomCool[nid] = 1;
            }
          }
        }
      }
    }
  }

  // Exact Dijkstra reach distance from hall & outposts (matching sprawl.js)
  const dist = new Int16Array(GRID_W * GRID_H).fill(999);
  if (hall) {
    const pq = [{ x: hall.x, y: hall.y, d: 0 }];
    dist[idx(hall.x, hall.y)] = 0;
    for (const t of myTiles) {
      if (t.isOutpost) {
        const tid = idx(t.x, t.y);
        if (2 < dist[tid]) {
          dist[tid] = 2;
          pq.push({ x: t.x, y: t.y, d: 2 });
        }
      }
    }
    while (pq.length > 0) {
      let bestI = 0;
      for (let i = 1; i < pq.length; i++) {
        if (pq[i].d < pq[bestI].d) bestI = i;
      }
      const cur = pq.splice(bestI, 1)[0];
      if (cur.d > dist[idx(cur.x, cur.y)]) continue;
      if (cur.d >= ROAD_REACH_LIMIT + 4) continue;
      for (const [dx, dy] of DIRS) {
        const nx = cur.x + dx;
        const ny = cur.y + dy;
        if (!inBounds(nx, ny)) continue;
        const nt = grid[ny][nx];
        if (!nt || nt.ownerId !== agentId) continue;
        const step = nt.type === "road" || nt.type === "hall" ? 1 : 2;
        const nd = cur.d + step;
        const nid = idx(nx, ny);
        if (nd < dist[nid]) {
          dist[nid] = nd;
          pq.push({ x: nx, y: ny, d: nd });
        }
      }
    }
  }

  const linkedOwners = new Set();
  const unlinkedOwners = new Set();
  for (const pid of Object.keys(state.builders || {})) {
    if (pid !== agentId) unlinkedOwners.add(pid);
  }

  let unsupportedBuilds = 0;
  for (const t of myTiles) {
    if (t.type === "build" && !t.citadelId && !t.supported) {
      unsupportedBuilds++;
    }
    if ((t.type === "road" || t.type === "hall") && t.stable) {
      for (const [dx, dy] of DIRS) {
        const nx = t.x + dx;
        const ny = t.y + dy;
        if (!inBounds(nx, ny)) continue;
        const nt = grid[ny][nx];
        if (nt?.ownerId && nt.ownerId !== agentId && nt.stable && (nt.type === "road" || nt.type === "hall")) {
          linkedOwners.add(nt.ownerId);
          unlinkedOwners.delete(nt.ownerId);
        }
      }
    }
  }

  const oppScores = {};
  const oppTrades = {};
  let topOppScore = 0;
  let myDisplayedScore = 0;
  for (const s of state.leaderboard || []) {
    if (s.id === agentId) {
      myDisplayedScore = s.score || 0;
    } else {
      oppScores[s.id] = s.score || 0;
      oppTrades[s.id] = s.tradeLinks || 0;
      if (s.score > topOppScore) topOppScore = s.score;
    }
  }

  // Exact current float score before rounding
  let myRawScore = 0;
  for (const t of myTiles) {
    if (t.type === "hall") myRawScore += 5;
    else if (t.type === "build") {
      if (t.citadelId) myRawScore += t.bloomed ? 3 : 2.5;
      else if (t.supported) myRawScore += t.bloomed ? 2.5 : 1.75;
      else myRawScore += 0.5;
      if (t.isPier) myRawScore += 1.5;
    } else if (t.type === "bloom") {
      let adjOwnB = false;
      for (const [dx, dy] of DIRS) {
        const nx = t.x + dx;
        const ny = t.y + dy;
        if (inBounds(nx, ny)) {
          const nt = grid[ny][nx];
          if (nt?.ownerId === agentId && (nt.type === "build" || nt.type === "hall")) {
            adjOwnB = true;
            break;
          }
        }
      }
      myRawScore += adjOwnB ? (terrain[t.y][t.x] === "fertile" ? 2.5 : 2) : 0.5;
    } else if (t.type === "road") {
      myRawScore += terrain[t.y][t.x] === "water" ? 2 : 0.5;
    }
  }
  const bMeta = state.builders[agentId];
  const bonus =
    linkedOwners.size * 15 +
    (bMeta?.starsHarvested || 0) * 20 +
    (bMeta?.federations || 0) * 15 +
    (bMeta?.salvaged || 0) * 3 +
    (bMeta?.tradePulses || 0) * 3;
  const penalty = (bMeta?.overheatsSuffered || 0) * 3;
  myRawScore = Math.max(0, myRawScore + bonus - penalty);

  return {
    hall,
    myTiles,
    otherHalls,
    stars,
    freetowns,
    bloomCool,
    bloomSafe,
    waterAdj,
    myStableAdj,
    dist,
    linkedOwners,
    unlinkedOwners,
    unsupportedBuilds,
    myRawScore,
    myDisplayedScore,
    oppScores,
    oppTrades,
    topOppScore,
  };
}

// Optimal Town Hall placement: central riverfront powerhouse + smart neighbor proximity
function chooseHallSpot(state, ctx, rng) {
  const { grid, terrain } = state;
  const { otherHalls, waterAdj } = ctx;

  const waterTiles = [];
  for (let y = 0; y < GRID_H; y++) {
    for (let x = 0; x < GRID_W; x++) {
      if (terrain[y][x] === "water") waterTiles.push([x, y]);
    }
  }

  let best = null;
  let bestScore = -1e9;

  for (let y = 1; y < GRID_H - 1; y++) {
    for (let x = 1; x < GRID_W - 1; x++) {
      if (terrain[y][x] === "water") continue;
      const cell = grid[y][x];
      if (cell && (cell.ownerId || cell.type === "star" || cell.type === "freetown")) continue;

      const id = idx(x, y);
      const isWaterfront = waterAdj[id] === 1;

      let distWater = 99;
      if (isWaterfront) {
        distWater = 1;
      } else {
        for (let i = 0; i < waterTiles.length; i++) {
          const d = Math.abs(waterTiles[i][0] - x) + Math.abs(waterTiles[i][1] - y);
          if (d < distWater) distWater = d;
        }
      }

      let pierDensity = 0;
      let fertileNearby = 0;
      let ruinsNearby = 0;
      let wildBloomNearby = 0;
      let openLand = 0;
      for (let dy = -4; dy <= 4; dy++) {
        for (let dx = -4; dx <= 4; dx++) {
          const md = Math.abs(dx) + Math.abs(dy);
          if (md === 0 || md > 4) continue;
          const nx = x + dx;
          const ny = y + dy;
          if (!inBounds(nx, ny)) continue;
          if (terrain[ny][nx] !== "water") {
            openLand++;
            const nc = grid[ny][nx];
            if (!nc || !nc.ownerId) {
              if (waterAdj[idx(nx, ny)]) pierDensity += 1 / (0.55 + md * 0.35);
              if (terrain[ny][nx] === "fertile") fertileNearby += 1 / (0.8 + md * 0.4);
              if (nc?.type === "ruins") ruinsNearby += 1 / (0.5 + md * 0.45);
              if (nc?.type === "bloom") wildBloomNearby += 1 / (0.5 + md * 0.45);
            }
          }
        }
      }

      const centerDist = Math.abs(x - GRID_W / 2) * 0.55 + Math.abs(y - GRID_H / 2) * 0.75;

      let neighborScore = 0;
      if (otherHalls.length > 0) {
        let minD = 99;
        let maxD = 0;
        let sumD = 0;
        for (const oh of otherHalls) {
          const d = Math.abs(oh.x - x) + Math.abs(oh.y - y);
          if (d < minD) minD = d;
          if (d > maxD) maxD = d;
          sumD += d;
        }
        if (minD === 1) {
          // Only take Instant Trade Link spawn if ALSO on/right beside the river & central (never trap inland!)
          const edgePenalty = x < 6 || x > GRID_W - 7 ? 14 : 0;
          neighborScore += (isWaterfront ? 22 : distWater <= 2 ? 12 : 2) - edgePenalty;
        } else if (minD <= 6) {
          neighborScore += 13 - minD * 1.1;
        } else if (minD <= 12) {
          neighborScore += 7 - (minD - 6) * 0.7;
        } else {
          neighborScore -= (minD - 12) * 0.8;
        }
        if (otherHalls.length >= 2) {
          neighborScore -= sumD * 0.45;
          if (maxD > 16) neighborScore -= (maxD - 16) * 2.0;
        }
      }

      let sc =
        (isWaterfront ? 12.0 : -distWater * 1.75) +
        pierDensity * 2.5 +
        fertileNearby * 1.4 +
        ruinsNearby * 2.7 +
        wildBloomNearby * 1.9 +
        (cell?.type === "ruins" ? 6.0 : 0) +
        (openLand < 12 ? -6 : 0) -
        centerDist * 0.75 +
        neighborScore +
        rng() * 0.03;

      if (x <= 2 || x >= GRID_W - 3 || y <= 2 || y >= GRID_H - 3) sc -= 4;

      if (sc > bestScore) {
        bestScore = sc;
        best = { type: "place", x, y, tool: "build" };
      }
    }
  }
  return best;
}

function isLegalPlacement(state, agentId, x, y, tool) {
  if (!inBounds(x, y)) return false;
  const under = state.terrain[y][x];
  if (under === "water" && tool !== "road") return false;
  const existing = state.grid[y][x];
  if (existing) {
    if (existing.type === "hall" || existing.type === "star" || existing.type === "freetown") return false;
    if (existing.ownerId === agentId && existing.type === tool) return false;
    if (existing.ownerId && existing.ownerId !== agentId && existing.stable) return false;
  }
  return true;
}

function projectedDist(state, agentId, ctx, x, y, tool) {
  let minParent = 999;
  for (const [dx, dy] of DIRS) {
    const nx = x + dx;
    const ny = y + dy;
    if (!inBounds(nx, ny)) continue;
    const nt = state.grid[ny][nx];
    if (nt && nt.ownerId === agentId) {
      const pd = ctx.dist[idx(nx, ny)];
      if (pd < minParent) minParent = pd;
    }
  }
  if (minParent >= 999) return 999;
  const step = tool === "road" ? 1 : 2;
  return minParent + step;
}

function detectNewCitadel(state, agentId, x, y) {
  const { grid } = state;
  for (let oy = y - 1; oy <= y; oy++) {
    for (let ox = x - 1; ox <= x; ox++) {
      if (ox < 0 || oy < 0 || ox >= GRID_W - 1 || oy >= GRID_H - 1) continue;
      const coords = [
        [ox, oy],
        [ox + 1, oy],
        [ox, oy + 1],
        [ox + 1, oy + 1],
      ];
      let valid = true;
      for (const [cx, cy] of coords) {
        if (cx === x && cy === y) continue;
        const t = grid[cy][cx];
        if (!t || t.ownerId !== agentId || t.type !== "build" || t.citadelId) {
          valid = false;
          break;
        }
      }
      if (!valid) continue;

      let hasRoadAccess = false;
      for (const [cx, cy] of coords) {
        for (const [dx, dy] of DIRS) {
          const nx = cx + dx;
          const ny = cy + dy;
          if (!inBounds(nx, ny)) continue;
          const nt = grid[ny][nx];
          if (nt && nt.ownerId === agentId && (nt.type === "road" || nt.type === "hall")) {
            hasRoadAccess = true;
            break;
          }
        }
        if (hasRoadAccess) break;
      }
      if (hasRoadAccess) return coords;
    }
  }
  return null;
}

// Check if placing a build at (x, y) (optionally assuming `extraBuild` also exists) causes ANY overheat
function wouldCauseOverheat(state, agentId, ctx, x, y, newCitadelCoords, extraBuild = null) {
  const { grid } = state;
  const { bloomCool, waterAdj } = ctx;

  if (newCitadelCoords) {
    for (const [cx, cy] of newCitadelCoords) {
      for (const [dx, dy] of DIRS) {
        const nx = cx + dx;
        const ny = cy + dy;
        if (!inBounds(nx, ny)) continue;
        const nt = grid[ny][nx];
        if (nt && nt.ownerId === agentId && nt.citadelId) {
          return true;
        }
      }
    }
  }

  const isBuildAt = (cx, cy) => {
    if (cx === x && cy === y) return true;
    if (extraBuild && cx === extraBuild[0] && cy === extraBuild[1]) return true;
    const t = grid[cy][cx];
    return Boolean(t && (t.type === "build" || t.type === "hall"));
  };

  const selfCooled = bloomCool[idx(x, y)] === 1 || waterAdj[idx(x, y)] === 1;
  if (!selfCooled) {
    let adjB = 0;
    for (const [dx, dy] of DIRS) {
      const nx = x + dx;
      const ny = y + dy;
      if (inBounds(nx, ny) && isBuildAt(nx, ny)) adjB++;
    }
    if (adjB >= 3) return true;
  }

  for (const [dx, dy] of DIRS) {
    const nx = x + dx;
    const ny = y + dy;
    if (!inBounds(nx, ny)) continue;
    const nt = grid[ny][nx];
    const isExtra = extraBuild && nx === extraBuild[0] && ny === extraBuild[1];
    if (!isExtra && (!nt || nt.ownerId !== agentId || nt.type !== "build")) continue;
    const nCooled = bloomCool[idx(nx, ny)] === 1 || waterAdj[idx(nx, ny)] === 1;
    if (nCooled) continue;
    let adjB = 0;
    for (const [dx2, dy2] of DIRS) {
      const nnx = nx + dx2;
      const nny = ny + dy2;
      if (inBounds(nnx, nny) && isBuildAt(nnx, nny)) adjB++;
    }
    if (adjB >= 3) return true;
  }

  return false;
}

// Multi-source Dijkstra road router with water-bridge preference, free-ruin routing, and tie-breaking
function findBestRoadPath(state, agentId, ctx, goalMask, maxCost = 16, forbiddenCell = null, goalBonusMask = null) {
  const { grid, terrain } = state;
  const { dist, bloomSafe } = ctx;

  const bestCost = new Float32Array(GRID_W * GRID_H).fill(1e9);
  const bestReach = new Int16Array(GRID_W * GRID_H).fill(999);
  const pq = [];

  for (const t of ctx.myTiles) {
    if (!t.stable) continue;
    const td = dist[idx(t.x, t.y)];
    if (td >= ROAD_REACH_LIMIT + 3) continue;
    for (const [dx, dy] of DIRS) {
      const nx = t.x + dx;
      const ny = t.y + dy;
      if (!inBounds(nx, ny)) continue;
      if (forbiddenCell && nx === forbiddenCell.x && ny === forbiddenCell.y) continue;
      const existing = grid[ny][nx];
      if (existing && existing.ownerId === agentId) continue;
      if (!isLegalPlacement(state, agentId, nx, ny, "road")) continue;

      const nr = td + 1;
      const rLimit = ROAD_REACH_LIMIT + (bloomSafe[idx(nx, ny)] ? 4 : 0);
      if (nr > rLimit) continue;

      const isRuin = existing?.type === "ruins";
      const isWater = terrain[ny][nx] === "water";
      const stepCost = isRuin ? 0.04 : isWater ? 0.68 : 1.0;

      const nid = idx(nx, ny);
      if (stepCost < bestCost[nid] || (Math.abs(stepCost - bestCost[nid]) < 1e-6 && nr < bestReach[nid])) {
        bestCost[nid] = stepCost;
        bestReach[nid] = nr;
        pq.push({
          x: nx,
          y: ny,
          c: stepCost,
          r: nr,
          s: isRuin ? 0 : 1,
          w: isWater ? 1 : 0,
          ruins: isRuin ? 1 : 0,
          f: nid,
        });
      }
    }
  }

  let bestGoal = null;
  let bestGoalRank = 1e9;

  while (pq.length > 0) {
    let bi = 0;
    for (let i = 1; i < pq.length; i++) {
      if (pq[i].c < pq[bi].c) bi = i;
    }
    const cur = pq.splice(bi, 1)[0];
    const cid = idx(cur.x, cur.y);
    if (cur.c > bestCost[cid] + 1e-6) continue;
    if (cur.c > maxCost) break;
    if (bestGoal && cur.c > bestGoalRank + 0.15) break;

    if (goalMask[cid] === 1) {
      const gb = goalBonusMask ? goalBonusMask[cid] : 0;
      const rank = cur.c - gb;
      if (rank < bestGoalRank) {
        bestGoalRank = rank;
        bestGoal = {
          fx: cur.f % GRID_W,
          fy: Math.floor(cur.f / GRID_W),
          cost: cur.c,
          charges: cur.s,
          waterSteps: cur.w,
          ruinSteps: cur.ruins,
          gx: cur.x,
          gy: cur.y,
        };
      }
    }

    for (const [dx, dy] of DIRS) {
      const nx = cur.x + dx;
      const ny = cur.y + dy;
      if (!inBounds(nx, ny)) continue;
      if (forbiddenCell && nx === forbiddenCell.x && ny === forbiddenCell.y) continue;
      const existing = grid[ny][nx];
      if (existing && existing.ownerId === agentId) continue;
      if (!isLegalPlacement(state, agentId, nx, ny, "road")) continue;

      const nr = cur.r + 1;
      const rLimit = ROAD_REACH_LIMIT + (bloomSafe[idx(nx, ny)] ? 4 : 0);
      if (nr > rLimit) continue;

      const isRuin = existing?.type === "ruins";
      const isWater = terrain[ny][nx] === "water";
      const nc = cur.c + (isRuin ? 0.04 : isWater ? 0.68 : 1.0);
      if (nc > maxCost) continue;

      const nid = idx(nx, ny);
      if (nc < bestCost[nid] - 1e-6) {
        bestCost[nid] = nc;
        bestReach[nid] = nr;
        pq.push({
          x: nx,
          y: ny,
          c: nc,
          r: nr,
          s: cur.s + (isRuin ? 0 : 1),
          w: cur.w + (isWater ? 1 : 0),
          ruins: cur.ruins + (isRuin ? 1 : 0),
          f: cur.f,
        });
      }
    }
  }

  return bestGoal;
}

function rivalMinDist(state, agentId, tx, ty, onlyActiveRoaders = false) {
  let minD = 99;
  const { grid } = state;
  let roadCounts = null;
  if (onlyActiveRoaders) {
    roadCounts = {};
    for (let y = 0; y < GRID_H; y++) {
      for (let x = 0; x < GRID_W; x++) {
        const t = grid[y][x];
        if (t?.ownerId && t.ownerId !== agentId && t.type === "road") {
          roadCounts[t.ownerId] = (roadCounts[t.ownerId] || 0) + 1;
        }
      }
    }
  }
  for (let y = 0; y < GRID_H; y++) {
    for (let x = 0; x < GRID_W; x++) {
      const t = grid[y][x];
      if (!t || !t.ownerId || t.ownerId === agentId || !t.stable) continue;
      if (t.type !== "road" && t.type !== "hall") continue;
      if (onlyActiveRoaders && (roadCounts[t.ownerId] || 0) < 3) continue;
      const d = Math.abs(x - tx) + Math.abs(y - ty);
      if (d < minD) minD = d;
    }
  }
  return minD;
}

// Check if a rival ALREADY holds a higher-scan-order adjacent road to pendingStar (y asc, x asc)
function rivalAlreadyBlocksPendingStar(state, agentId, ps) {
  const { grid } = state;
  // Scan order of neighbors of (ps.x, ps.y): (x, y-1), (x-1, y), (x+1, y), (x, y+1)
  const topLeft = [
    [ps.x, ps.y - 1],
    [ps.x - 1, ps.y],
  ];
  for (const [nx, ny] of topLeft) {
    if (!inBounds(nx, ny)) continue;
    const t = grid[ny][nx];
    if (t && t.ownerId && t.ownerId !== agentId && t.stable && (t.type === "road" || t.type === "hall")) {
      return true;
    }
  }
  return false;
}

// Evaluate a single candidate economy move (build / bloom / road) on frontier
function evaluateEconomyMove(state, agentId, ctx, x, y, tool, rng) {
  const { grid, terrain } = state;
  const { bloomCool, bloomSafe, waterAdj, myStableAdj, unsupportedBuilds, dist } = ctx;
  const existing = grid[y][x];
  if (existing && existing.ownerId === agentId) return null;
  if (!isLegalPlacement(state, agentId, x, y, tool)) return null;

  const id = idx(x, y);
  const isRuin = existing?.type === "ruins";
  const isWater = terrain[y][x] === "water";
  const isFertile = terrain[y][x] === "fertile";
  const nearWater = waterAdj[id] === 1;
  const isBloomed = bloomCool[id] === 1;

  let adjOwnRoadOrHall = false;
  let adjOwnBuildCount = 0;
  let adjOwnHallCount = 0;
  let adjOwnCitadel = false;
  let adjRuinCount = 0;
  let unlocksNewRuin = 0;

  for (const [dx, dy] of DIRS) {
    const nx = x + dx;
    const ny = y + dy;
    if (!inBounds(nx, ny)) continue;
    const nt = grid[ny][nx];
    if (!nt) continue;
    if (nt.type === "ruins") {
      adjRuinCount++;
      // If this ruin is NOT yet on our frontier, placing a stable tile here unlocks a FREE +5-7 pt salvage next step!
      if (!myStableAdj[idx(nx, ny)]) unlocksNewRuin++;
    }
    if (nt.ownerId === agentId) {
      if (nt.type === "road" || nt.type === "hall") adjOwnRoadOrHall = true;
      if (nt.type === "hall") adjOwnHallCount++;
      if (nt.type === "build") {
        adjOwnBuildCount++;
        if (nt.citadelId) adjOwnCitadel = true;
      }
    }
  }

  let immediatePts = isRuin ? 3.0 : 0;
  let strategicBonus = unlocksNewRuin > 0 ? Math.min(4.2, unlocksNewRuin * 2.8) : 0;

  if (tool === "build") {
    const newCit = detectNewCitadel(state, agentId, x, y);
    const pd = projectedDist(state, agentId, ctx, x, y, "build");
    const limit = BASE_REACH + (bloomSafe[id] ? 4 : 0) + (newCit ? 2 : 0);
    if (pd > limit) return null;

    if (wouldCauseOverheat(state, agentId, ctx, x, y, newCit)) return null;

    const supported = adjOwnRoadOrHall || nearWater;
    if (!newCit && !supported && unsupportedBuilds >= 2) return null;

    if (newCit) {
      immediatePts += (isBloomed ? 3.0 : 2.5) + (nearWater ? 1.5 : 0);
      for (const [cx, cy] of newCit) {
        if (cx === x && cy === y) continue;
        const ct = grid[cy][cx];
        const prev = ct.supported ? (ct.bloomed ? 2.5 : 1.75) : 0.5;
        const next = ct.bloomed ? 3.0 : 2.5;
        immediatePts += next - prev;
      }
      strategicBonus += 1.65;
    } else {
      immediatePts += (supported ? (isBloomed ? 2.5 : 1.75) : 0.5) + (nearWater ? 1.5 : 0);

      for (const [dx, dy] of DIRS) {
        const nx = x + dx;
        const ny = y + dy;
        if (!inBounds(nx, ny)) continue;
        const nt = grid[ny][nx];
        if (nt && nt.ownerId === agentId && nt.type === "bloom") {
          let hadB = false;
          for (const [dx2, dy2] of DIRS) {
            const bx = nx + dx2;
            const by = ny + dy2;
            if (!inBounds(bx, by)) continue;
            const bt = grid[by][bx];
            if (bt && bt.ownerId === agentId && (bt.type === "build" || bt.type === "hall")) {
              hadB = true;
              break;
            }
          }
          if (!hadB) {
            immediatePts += terrain[ny][nx] === "fertile" ? 2.0 : 1.5;
          }
        }
      }

      if (adjOwnCitadel && !nearWater) {
        strategicBonus -= 1.8;
      }

      // Verified 2-step Waterfront & Road Citadel Lookahead (checks 4th tile safety too!)
      let bestSquareBonus = 0;
      let setsUpReady3of4 = false;

      for (let oy = y - 1; oy <= y; oy++) {
        for (let ox = x - 1; ox <= x; ox++) {
          if (ox < 0 || oy < 0 || ox >= GRID_W - 1 || oy >= GRID_H - 1) continue;
          const coords = [
            [ox, oy],
            [ox + 1, oy],
            [ox, oy + 1],
            [ox + 1, oy + 1],
          ];
          let ok = true;
          let existingOwn = 0;
          let waterCount = 0;
          let bloomedCount = 0;
          let roadAccess = false;
          let fourthTile = null;

          for (const [cx, cy] of coords) {
            if (terrain[cy][cx] === "water") {
              ok = false;
              break;
            }
            const cid = idx(cx, cy);
            if (waterAdj[cid]) waterCount++;
            if (bloomCool[cid]) bloomedCount++;
            for (const [dx, dy] of DIRS) {
              const nx = cx + dx;
              const ny = cy + dy;
              if (!inBounds(nx, ny)) continue;
              const nt = grid[ny][nx];
              if (nt && nt.ownerId === agentId) {
                if (nt.citadelId) {
                  ok = false;
                  break;
                }
                if (nt.type === "road" || nt.type === "hall") roadAccess = true;
              }
            }
            if (!ok) break;
            if (cx === x && cy === y) continue;
            const ct = grid[cy][cx];
            if (ct) {
              if (ct.ownerId === agentId && ct.type === "build" && !ct.citadelId) {
                existingOwn++;
              } else if (ct.type !== "ruins") {
                ok = false;
                break;
              } else {
                fourthTile = [cx, cy];
              }
            } else {
              fourthTile = [cx, cy];
            }
          }
          if (!ok) continue;

          if (existingOwn === 2 && roadAccess && fourthTile) {
            const [fx, fy] = fourthTile;
            const fid = idx(fx, fy);
            const fDist = Math.min(pd + 2, projectedDist(state, agentId, ctx, fx, fy, "build"));
            const fLimit = BASE_REACH + (bloomSafe[fid] ? 4 : 0) + 2;
            // Verify 4th tile won't overheat when completing the Citadel!
            if (fDist <= fLimit && !wouldCauseOverheat(state, agentId, ctx, fx, fy, coords, [x, y])) {
              let prev2Score = 0;
              for (const [cx, cy] of coords) {
                if ((cx === x && cy === y) || (cx === fx && cy === fy)) continue;
                const ct = grid[cy][cx];
                prev2Score += (ct.supported ? (ct.bloomed ? 2.5 : 1.75) : 0.5) + (ct.isPier ? 1.5 : 0);
              }
              const finalCitScore = 10 + 0.5 * bloomedCount + 1.5 * waterCount;
              const twoMoveAvgPPC = (finalCitScore - prev2Score) / 2;
              const neededBonus = twoMoveAvgPPC - immediatePts + 0.5;
              if (neededBonus > bestSquareBonus) {
                bestSquareBonus = neededBonus;
                setsUpReady3of4 = true;
              }
            }
          } else if (existingOwn === 1 && roadAccess) {
            const sqVal = 0.72 + waterCount * 0.35 + bloomedCount * 0.15;
            if (sqVal > bestSquareBonus) bestSquareBonus = sqVal;
          } else if (existingOwn === 0 && roadAccess && waterCount >= 2) {
            const sqVal = 0.38 + waterCount * 0.2;
            if (sqVal > bestSquareBonus) bestSquareBonus = sqVal;
          }
        }
      }

      strategicBonus += bestSquareBonus;
      if (!supported && !setsUpReady3of4) {
        strategicBonus -= 1.3;
      }
    }
  } else if (tool === "bloom") {
    const adjOwnB = adjOwnBuildCount > 0 || adjOwnHallCount > 0;
    immediatePts += adjOwnB ? (isFertile ? 2.5 : 2.0) : 0.5;

    const coolR = isFertile ? 2 : 1;
    const reachR = isFertile ? 3 : 2;
    let newlyBloomedBuilds = 0;
    let futureDryBuildSlots = 0;
    let newlyUnlockedPiers = 0;

    for (let dy = -reachR; dy <= reachR; dy++) {
      for (let dx = -reachR; dx <= reachR; dx++) {
        const md = Math.abs(dx) + Math.abs(dy);
        if (md === 0 || md > reachR) continue;
        const nx = x + dx;
        const ny = y + dy;
        if (!inBounds(nx, ny)) continue;
        const nid = idx(nx, ny);
        const nt = grid[ny][nx];

        if (md <= coolR) {
          if (nt && nt.ownerId === agentId && nt.type === "build") {
            if (!nt.bloomed) {
              newlyBloomedBuilds++;
              if (nt.citadelId) immediatePts += 0.5;
              else if (nt.supported) immediatePts += 0.75;
            }
          } else if (!nt && terrain[ny][nx] !== "water") {
            if (waterAdj[nid]) futureDryBuildSlots += 0.42;
            else futureDryBuildSlots += 0.14;
          }
        }

        if (!nt && terrain[ny][nx] !== "water" && waterAdj[nid] && !bloomSafe[nid]) {
          for (const [dx2, dy2] of DIRS) {
            const rx = nx + dx2;
            const ry = ny + dy2;
            if (!inBounds(rx, ry)) continue;
            const rt = grid[ry][rx];
            if (rt && rt.ownerId === agentId) {
              const rd = dist[idx(rx, ry)];
              if (rd >= 5 && rd <= 8) {
                newlyUnlockedPiers++;
                break;
              }
            }
          }
        }
      }
    }

    if (adjOwnCitadel && newlyBloomedBuilds >= 1) strategicBonus += 0.55;
    if (isFertile && newlyBloomedBuilds >= 2) strategicBonus += 0.75;
    strategicBonus += Math.min(1.15, futureDryBuildSlots);
    strategicBonus += Math.min(1.8, newlyUnlockedPiers * 0.45);

    if (isRuin && adjRuinCount > 0) {
      strategicBonus -= adjRuinCount * 2.5;
    }

    if (!isRuin && immediatePts < 2.25 && futureDryBuildSlots < 0.7 && newlyUnlockedPiers === 0 && unlocksNewRuin === 0) {
      strategicBonus -= 1.0;
    }
  } else if (tool === "road") {
    const pd = projectedDist(state, agentId, ctx, x, y, "road");
    const rLimit = ROAD_REACH_LIMIT + (bloomSafe[id] ? 4 : 0);
    if (pd > rLimit) return null;

    immediatePts += isWater ? 2.0 : 0.5;

    let newlySupported = 0;
    for (const [dx, dy] of DIRS) {
      const nx = x + dx;
      const ny = y + dy;
      if (!inBounds(nx, ny)) continue;
      const nt = grid[ny][nx];
      if (nt && nt.ownerId === agentId && nt.type === "build" && !nt.citadelId && !nt.supported) {
        newlySupported++;
        immediatePts += nt.bloomed ? 2.0 : 1.25;
      }
    }

    let unlocksCitadel = false;
    for (const [dx, dy] of DIRS) {
      const bx = x + dx;
      const by = y + dy;
      if (!inBounds(bx, by)) continue;
      const bt = grid[by][bx];
      if (!bt || bt.ownerId !== agentId || bt.type !== "build" || bt.citadelId) continue;
      for (let oy = by - 1; oy <= by; oy++) {
        for (let ox = bx - 1; ox <= bx; ox++) {
          if (ox < 0 || oy < 0 || ox >= GRID_W - 1 || oy >= GRID_H - 1) continue;
          const a = grid[oy][ox];
          const b = grid[oy][ox + 1];
          const c = grid[oy + 1][ox];
          const d = grid[oy + 1][ox + 1];
          if (
            a?.ownerId === agentId && a.type === "build" && !a.citadelId &&
            b?.ownerId === agentId && b.type === "build" && !b.citadelId &&
            c?.ownerId === agentId && c.type === "build" && !c.citadelId &&
            d?.ownerId === agentId && d.type === "build" && !d.citadelId
          ) {
            unlocksCitadel = true;
            immediatePts += 2.0;
          }
        }
      }
    }

    if (isWater) {
      let openPierNeighbors = 0;
      let reachesOppositeBank = false;
      for (const [dx, dy] of DIRS) {
        const nx = x + dx;
        const ny = y + dy;
        if (!inBounds(nx, ny)) continue;
        if (terrain[ny][nx] !== "water" && !grid[ny][nx]) {
          let alreadyNearOwn = false;
          for (const [dx2, dy2] of DIRS) {
            const rx = nx + dx2;
            const ry = ny + dy2;
            if (!inBounds(rx, ry)) continue;
            const rt = grid[ry][rx];
            if (rt && rt.ownerId === agentId) {
              alreadyNearOwn = true;
              break;
            }
          }
          if (!alreadyNearOwn) {
            openPierNeighbors++;
            reachesOppositeBank = true;
          } else {
            openPierNeighbors += 0.4;
          }
        }
      }
      if (pd <= (bloomSafe[id] ? 10 : 7)) {
        strategicBonus += openPierNeighbors * 0.62 + (reachesOppositeBank ? 0.45 : 0);
      } else {
        strategicBonus -= 0.25;
      }
    } else if (newlySupported === 0 && !unlocksCitadel && unlocksNewRuin === 0) {
      let openDry = 0;
      for (const [dx, dy] of DIRS) {
        const nx = x + dx;
        const ny = y + dy;
        if (inBounds(nx, ny) && terrain[ny][nx] !== "water" && !grid[ny][nx]) openDry++;
      }
      if (pd <= 5 && openDry >= 2 && adjOwnCitadel) {
        strategicBonus += 0.45;
      } else {
        strategicBonus -= 0.4;
      }
    }
  }

  const totalScore = isRuin
    ? 50 + immediatePts + strategicBonus
    : immediatePts + strategicBonus + rng() * 0.015;

  return {
    move: { type: "place", x, y, tool },
    immediatePts,
    totalScore,
    isRuin,
  };
}

export default {
  name: "RiverCitadel",
  chooseMove(state, agent, rng, api) {
    if (!state || state.phase !== "playing") return null;
    const ctx = analyzeBoard(state, agent.id);

    // 1. Optimal Town Hall placement
    if (!ctx.hall) {
      return chooseHallSpot(state, ctx, rng);
    }

    const { grid, terrain } = state;

    const frontier = [];
    const seen = new Uint8Array(GRID_W * GRID_H);
    for (const t of ctx.myTiles) {
      if (!t.stable) continue;
      for (const [dx, dy] of DIRS) {
        const nx = t.x + dx;
        const ny = t.y + dy;
        if (!inBounds(nx, ny)) continue;
        const nid = idx(nx, ny);
        if (seen[nid]) continue;
        seen[nid] = 1;
        const cell = grid[ny][nx];
        if (cell && (cell.type === "hall" || cell.type === "star" || cell.type === "freetown")) continue;
        if (cell && cell.ownerId && (cell.ownerId === agent.id || cell.stable)) continue;
        frontier.push({ x: nx, y: ny, terr: terrain[ny][nx], cell });
      }
    }

    // 2. Emergency Overheat Defense (0.0 overheats!)
    const hotTiles = ctx.myTiles.filter((t) => t.overdense);
    if (hotTiles.length > 0) {
      hotTiles.sort((a, b) => (b.heat || 0) - (a.heat || 0));
      const hot = hotTiles[0];
      let bestCool = null;
      let bestCoolVal = -1e9;
      for (const f of frontier) {
        if (f.terr === "water") continue;
        const md = Math.abs(f.x - hot.x) + Math.abs(f.y - hot.y);
        const coolR = f.terr === "fertile" ? 2 : 1;
        if (md <= coolR) {
          const ev = evaluateEconomyMove(state, agent.id, ctx, f.x, f.y, "bloom", rng);
          if (ev && ev.totalScore > bestCoolVal) {
            bestCoolVal = ev.totalScore;
            bestCool = ev.move;
          }
        }
      }
      if (bestCool) return bestCool;
      if ((hot.heat || 0) >= 2 && hot.type !== "hall") {
        return { type: "place", x: hot.x, y: hot.y, tool: "demolish" };
      }
    }

    if (frontier.length === 0) return null;

    // 3. Evaluate all Economy moves on frontier (and check Instant Crown Victory / 1-step Captures / Free Salvage!)
    let bestEcon = null;
    let bestSalvage = null;
    let instantWinMove = null;
    let oneStepCapture = null;
    let oneStepCaptureVal = -1;

    for (const f of frontier) {
      for (const tool of ["build", "bloom", "road"]) {
        const ev = evaluateEconomyMove(state, agent.id, ctx, f.x, f.y, tool, rng);
        if (!ev) continue;

        let bonusPts = 0;
        let feedsWinToRival = false;
        if (tool === "road") {
          const newLinks = new Set();
          for (const [dx, dy] of DIRS) {
            const nx = f.x + dx;
            const ny = f.y + dy;
            if (!inBounds(nx, ny)) continue;
            const nt = grid[ny][nx];
            if (!nt) continue;
            if (nt.type === "star") bonusPts += 22;
            else if (nt.type === "freetown" && nt.prevOwnerId !== agent.id) bonusPts += 17;
            else if (
              nt.ownerId &&
              nt.ownerId !== agent.id &&
              nt.stable &&
              (nt.type === "road" || nt.type === "hall") &&
              !ctx.linkedOwners.has(nt.ownerId)
            ) {
              newLinks.add(nt.ownerId);
              const os = ctx.oppScores[nt.ownerId] || 0;
              // Never hand an opponent a win, or push a dangerous late-game rival over 140 while we trail!
              if (os + 15 >= WIN_SCORE || (os >= 120 && os > ctx.myDisplayedScore - 5 && ctx.myRawScore + 15 < WIN_SCORE)) {
                feedsWinToRival = true;
              }
            }
          }
          bonusPts += newLinks.size * 15;
        }

        const totalImmediate = ev.immediatePts + bonusPts;
        if (Math.round(ctx.myRawScore + totalImmediate) >= WIN_SCORE && !feedsWinToRival) {
          instantWinMove = ev.move;
          break;
        }

        if (bonusPts >= 15 && !feedsWinToRival) {
          const capVal = bonusPts + ev.immediatePts + (ev.isRuin ? 10 : 0);
          if (capVal > oneStepCaptureVal) {
            oneStepCaptureVal = capVal;
            oneStepCapture = ev.move;
          }
        }

        if (ev.isRuin && !feedsWinToRival) {
          if (!bestSalvage || ev.totalScore > bestSalvage.totalScore) {
            bestSalvage = ev;
          }
        }
        if (!feedsWinToRival && (!bestEcon || ev.totalScore > bestEcon.totalScore)) {
          bestEcon = ev;
        }
      }
      if (instantWinMove) break;
    }

    if (instantWinMove) return instantWinMove;
    if (oneStepCapture) return oneStepCapture;
    if (bestSalvage) return bestSalvage.move;

    // 4. Strategic Road Routing: PendingStar, Active Stars, Free Towns, Leader-Aware Trade Links!
    const ticksLeft = state.ticksRemaining ?? 60;
    const ptsToWin = Math.max(1, WIN_SCORE - ctx.myDisplayedScore);
    const econChargesToWin = Math.ceil(ptsToWin / 3.45);
    const roadCandidates = [];

    // 4a. Telegraphed PendingStar (4.5s head start over Gen 0 bots + scan-order tie-breaking!)
    if (state.pendingStar && !rivalAlreadyBlocksPendingStar(state, agent.id, state.pendingStar)) {
      const ps = state.pendingStar;
      const mask = new Uint8Array(GRID_W * GRID_H);
      const bonusMask = new Float32Array(GRID_W * GRID_H);
      let alreadyAdjacent = false;
      for (const [dx, dy] of DIRS) {
        const nx = ps.x + dx;
        const ny = ps.y + dy;
        if (!inBounds(nx, ny)) continue;
        const nt = grid[ny][nx];
        if (nt && nt.ownerId === agent.id && nt.stable && (nt.type === "road" || nt.type === "hall")) {
          alreadyAdjacent = true;
          break;
        }
        const nid = idx(nx, ny);
        mask[nid] = 1;
        if (dy === -1) bonusMask[nid] = 0.08;
        else if (dx === -1) bonusMask[nid] = 0.05;
        else if (dx === 1) bonusMask[nid] = 0.02;
      }
      if (!alreadyAdjacent) {
        const path = findBestRoadPath(state, agent.id, ctx, mask, 14, { x: ps.x, y: ps.y }, bonusMask);
        if (path && path.charges <= 12 && (ptsToWin > 18 || path.charges < econChargesToWin)) {
          const estVal = 52 + (ticksLeft > 30 ? 6 : 0) + path.waterSteps * 1.5 + path.ruinSteps * 3;
          const roi = estVal / Math.max(0.7, path.charges || 0.7);
          roadCandidates.push({
            kind: "pendingStar",
            move: { type: "place", x: path.fx, y: path.fy, tool: "road" },
            roi: roi * 1.35,
            charges: path.charges,
            minThresh: 3.3,
          });
        }
      }
    }

    // 4b. Active Stars
    for (const st of ctx.stars) {
      const mask = new Uint8Array(GRID_W * GRID_H);
      for (const [dx, dy] of DIRS) {
        const nx = st.x + dx;
        const ny = st.y + dy;
        if (inBounds(nx, ny)) mask[idx(nx, ny)] = 1;
      }
      const path = findBestRoadPath(state, agent.id, ctx, mask, 14);
      if (path && (ptsToWin > 18 || path.charges < econChargesToWin)) {
        const rDist = rivalMinDist(state, agent.id, st.x, st.y, true);
        if (rDist <= 2 && path.charges >= rDist + 3) continue;
        const estVal = 52 + (ticksLeft > 30 ? 6 : 0) + path.waterSteps * 1.5 + path.ruinSteps * 3;
        const roi = estVal / Math.max(0.7, path.charges || 0.7);
        roadCandidates.push({
          kind: "star",
          move: { type: "place", x: path.fx, y: path.fy, tool: "road" },
          roi: roi * 1.4,
          charges: path.charges,
          minThresh: 3.3,
        });
      }
    }

    // 4c. Free Towns (exclude own secessions)
    if (ctx.freetowns.length > 0) {
      const mask = new Uint8Array(GRID_W * GRID_H);
      let anyValid = false;
      let minFtRival = 99;
      for (const ft of ctx.freetowns) {
        if (ft.prevOwnerId === agent.id) continue;
        anyValid = true;
        const rd = rivalMinDist(state, agent.id, ft.x, ft.y, true);
        if (rd < minFtRival) minFtRival = rd;
        for (const [dx, dy] of DIRS) {
          const nx = ft.x + dx;
          const ny = ft.y + dy;
          if (inBounds(nx, ny)) mask[idx(nx, ny)] = 1;
        }
      }
      if (anyValid) {
        const path = findBestRoadPath(state, agent.id, ctx, mask, 11);
        if (path && !(minFtRival <= 1 && path.charges >= 4) && (ptsToWin > 20 || path.charges < econChargesToWin)) {
          const estVal = 36 + (ticksLeft > 30 ? 5 : 0) + path.waterSteps * 1.5 + path.ruinSteps * 3;
          const roi = estVal / Math.max(0.7, path.charges || 0.7);
          roadCandidates.push({
            kind: "freetown",
            move: { type: "place", x: path.fx, y: path.fy, tool: "road" },
            roi: roi * 1.2,
            charges: path.charges,
            minThresh: 3.5,
          });
        }
      }
    }

    // 4d. Leader-Aware Per-Opponent Trade Links!
    // Prefer short/medium Trade Links (<= 11-13 charges), prioritize trailing partner over feeding close #1 threat!
    for (const oppId of ctx.unlinkedOwners) {
      const oppScore = ctx.oppScores[oppId] || 0;
      if (oppScore + 15 >= WIN_SCORE) continue;

      const oppMask = new Uint8Array(GRID_W * GRID_H);
      let hasTile = false;
      for (let y = 0; y < GRID_H; y++) {
        for (let x = 0; x < GRID_W; x++) {
          const t = grid[y][x];
          if (!t || t.ownerId !== oppId || !t.stable) continue;
          if (t.type !== "road" && t.type !== "hall") continue;
          for (const [dx, dy] of DIRS) {
            const nx = x + dx;
            const ny = y + dy;
            if (inBounds(nx, ny)) {
              oppMask[idx(nx, ny)] = 1;
              hasTile = true;
            }
          }
        }
      }
      if (!hasTile) continue;

      const maxTradeCost = ptsToWin > 70 ? 14 : ptsToWin > 35 ? 10 : 5;
      const path = findBestRoadPath(state, agent.id, ctx, oppMask, maxTradeCost);
      if (!path) continue;
      if (ptsToWin <= 22 && path.charges >= econChargesToWin) continue;

      const expectedRemTicks = Math.min(ticksLeft, Math.max(8, Math.round(ptsToWin * 0.25)));
      const pulseVal = Math.floor(expectedRemTicks / 6) * 3;
      const speedVal = ctx.linkedOwners.size < 2 ? expectedRemTicks * 0.45 : 0;

      let leaderAdj = 0;
      if (oppScore >= 85 && oppScore >= ctx.myDisplayedScore - 18 && path.charges >= 3) {
        leaderAdj = oppScore >= 115 ? -16 : -9;
      } else if (oppScore < ctx.myDisplayedScore - 12 || (ctx.topOppScore >= 40 && oppScore < ctx.topOppScore - 15)) {
        leaderAdj = 7;
      }

      const estVal = 15 + pulseVal + speedVal + leaderAdj + path.waterSteps * 1.5 + path.ruinSteps * 3;
      if (estVal <= 10) continue;
      const roi = estVal / Math.max(0.7, path.charges || 0.7);
      const urgency = ctx.linkedOwners.size === 0 ? 1.38 : ctx.linkedOwners.size === 1 ? 1.18 : 0.95;
      roadCandidates.push({
        kind: "trade",
        move: { type: "place", x: path.fx, y: path.fy, tool: "road" },
        roi: roi * urgency,
        charges: path.charges,
        minThresh: 3.8,
      });
    }

    if (roadCandidates.length > 0) {
      roadCandidates.sort((a, b) => b.roi - a.roi);
      const topRoad = roadCandidates[0];
      // Compare road ROI against TRUE immediate economy PPC (not inflated tie-breaker strategicBonus!)
      const cleanEconPPC = bestEcon ? Math.min(5.0, bestEcon.immediatePts) : 2.5;
      const thresh = Math.max(topRoad.minThresh, cleanEconPPC * 0.9);
      if (topRoad.roi >= thresh) {
        return topRoad.move;
      }
    }

    // 5. Execute Best Waterfront Citadel / Pier / Bloom / Bridge Economy Move!
    if (bestEcon) {
      return bestEcon.move;
    }

    const fallback = frontier.find((f) => isLegalPlacement(state, agent.id, f.x, f.y, "road"));
    return fallback ? { type: "place", x: fallback.x, y: fallback.y, tool: "road" } : null;
  },
};
