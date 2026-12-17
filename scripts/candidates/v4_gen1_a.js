// Sprawl v4 Red-Team Gen 1 — Candidate A v3: "V4_GrandArch"
// Upgrades in v3:
//  1. Exact pendingStar arrival-feasibility check when enemy already touches landing zone (zero wasted dead races!)
//  2. PendingStar crush protection (never invest in a 2x2 Citadel overlapping pendingStar!)
//  3. Smarter Anti-Crown Trade Sever (handles 1-2 non-critical contact tiles, triggers at rival >= 142!)
//  4. Exact 1-move lethal check + endgame high-immediate-delta closer
//  5. Dynamic Trade Link #2 ROI gating + rival-feed prevention
//  6. Cumulative water-hugging + 0-charge ruin-detour Dijkstra + stability-verified 2x2 Pier/Bloomed Citadels

import {
  GRID_W,
  GRID_H,
  MAX_CHARGES,
  MIN_HALL_DIST,
  BASE_REACH,
  ROAD_REACH_LIMIT,
  STARFALL_INTERVAL_TICKS,
  WIN_SCORE,
  inBounds,
  neighbors,
  key,
} from "../../server/games/sprawl.js";

function computeBloomZones(state, ownerId) {
  const { grid, terrain } = state;
  const bloomCool = new Set();
  const bloomSafe = new Set();
  for (let y = 0; y < GRID_H; y++) {
    for (let x = 0; x < GRID_W; x++) {
      const t = grid[y][x];
      if (!t || t.type !== "bloom") continue;
      if (t.ownerId && t.ownerId !== ownerId) continue;
      const coolR = terrain[y][x] === "fertile" ? 2 : 1;
      const reachR = terrain[y][x] === "fertile" ? 3 : 2;
      for (let dy = -reachR; dy <= reachR; dy++) {
        for (let dx = -reachR; dx <= reachR; dx++) {
          const md = Math.abs(dx) + Math.abs(dy);
          if (md <= reachR && inBounds(x + dx, y + dy)) {
            const k = key(x + dx, y + dy);
            bloomSafe.add(k);
            if (md <= coolR) bloomCool.add(k);
          }
        }
      }
    }
  }
  return { bloomCool, bloomSafe };
}

function computeOwnDist(state, ownerId, hall, myTiles) {
  const dist = new Map();
  if (!hall) return dist;
  const { grid } = state;
  const queue = [{ x: hall.x, y: hall.y, d: 0 }];
  dist.set(key(hall.x, hall.y), 0);
  for (const t of myTiles) {
    if (t.isOutpost) {
      const k = key(t.x, t.y);
      if ((dist.get(k) ?? Infinity) > 2) {
        dist.set(k, 2);
        queue.push({ x: t.x, y: t.y, d: 2 });
      }
    }
  }
  while (queue.length > 0) {
    queue.sort((a, b) => a.d - b.d);
    const cur = queue.shift();
    const ck = key(cur.x, cur.y);
    if (cur.d > (dist.get(ck) ?? Infinity)) continue;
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
  return dist;
}

// Cumulative water-hugging + 0-charge ruin-detour Dijkstra for road goals
function bfsRoadToGoals(state, ownerId, myTiles, myDist, bloomSafe, goalKeys, avoidKeys = null) {
  const { grid, terrain } = state;
  const bestPrioMap = new Map();
  const firstMove = new Map();
  const pq = [];

  for (const t of myTiles) {
    if (!t.stable) continue;
    const td = myDist.get(key(t.x, t.y));
    if (td === undefined) continue;
    for (const [nx, ny] of neighbors(t.x, t.y)) {
      const nk = key(nx, ny);
      const cell = grid[ny][nx];
      if (cell) {
        if (cell.type === "hall" || cell.type === "star" || cell.type === "freetown") continue;
        if (cell.ownerId === ownerId) continue;
        if (cell.ownerId && cell.ownerId !== ownerId && cell.stable) continue;
      }
      if (avoidKeys && avoidKeys.has(nk)) continue;
      const rd = td + 1;
      const limit = ROAD_REACH_LIMIT + (bloomSafe.has(nk) ? 4 : 0);
      if (rd > limit) continue;

      const isRuin = cell?.type === "ruins";
      const ch = isRuin ? 0 : 1;
      const w = terrain[ny][nx] === "water" ? 1 : 0;
      const r = isRuin ? 1 : 0;
      const prio = ch + 0.04 - w * 0.015 - r * 0.025 + rd * 0.0005;

      if (prio < (bestPrioMap.get(nk) ?? Infinity)) {
        bestPrioMap.set(nk, prio);
        firstMove.set(nk, { x: nx, y: ny });
        pq.push({ x: nx, y: ny, ch, st: 1, rd, w, r, prio });
      }
    }
  }

  while (pq.length > 0) {
    let minIdx = 0;
    for (let i = 1; i < pq.length; i++) {
      if (pq[i].prio < pq[minIdx].prio) minIdx = i;
    }
    const cur = pq.splice(minIdx, 1)[0];
    const ck = key(cur.x, cur.y);
    if (cur.prio > (bestPrioMap.get(ck) ?? Infinity) + 1e-9) continue;

    if (goalKeys.has(ck)) {
      return {
        firstStep: firstMove.get(ck),
        charges: cur.ch,
        steps: cur.st,
        waterCount: cur.w,
        ruinCount: cur.r,
        goalCell: { x: cur.x, y: cur.y },
      };
    }

    if (cur.st >= 18) continue;

    for (const [nx, ny] of neighbors(cur.x, cur.y)) {
      const nk = key(nx, ny);
      const cell = grid[ny][nx];
      if (cell) {
        if (cell.type === "hall" || cell.type === "star" || cell.type === "freetown") continue;
        if (cell.ownerId === ownerId) continue;
        if (cell.ownerId && cell.ownerId !== ownerId && cell.stable) continue;
      }
      if (avoidKeys && avoidKeys.has(nk)) continue;

      const rd = cur.rd + 1;
      const limit = ROAD_REACH_LIMIT + (bloomSafe.has(nk) ? 4 : 0);
      if (rd > limit) continue;

      const isRuin = cell?.type === "ruins";
      const nch = cur.ch + (isRuin ? 0 : 1);
      const nst = cur.st + 1;
      const nw = cur.w + (terrain[ny][nx] === "water" ? 1 : 0);
      const nr = cur.r + (isRuin ? 1 : 0);
      const prio = nch + nst * 0.04 - nw * 0.015 - nr * 0.025 + rd * 0.0005;

      if (prio < (bestPrioMap.get(nk) ?? Infinity)) {
        bestPrioMap.set(nk, prio);
        firstMove.set(nk, firstMove.get(ck));
        pq.push({ x: nx, y: ny, ch: nch, st: nst, rd, w: nw, r: nr, prio });
      }
    }
  }

  return null;
}

function enemyDistToTarget(state, ownerId, tx, ty) {
  const { grid } = state;
  let best = Infinity;
  for (let y = 0; y < GRID_H; y++) {
    for (let x = 0; x < GRID_W; x++) {
      const t = grid[y][x];
      if (!t || !t.ownerId || t.ownerId === ownerId || !t.stable) continue;
      if (t.type !== "road" && t.type !== "hall") continue;
      const d = Math.abs(x - tx) + Math.abs(y - ty) - 1;
      if (d < best) best = d;
    }
  }
  return Math.max(0, best);
}

function pickOptimalHall(state, rng) {
  const { grid, terrain } = state;
  const others = [];
  const ruins = [];
  for (let y = 0; y < GRID_H; y++) {
    for (let x = 0; x < GRID_W; x++) {
      const c = grid[y][x];
      if (c?.type === "hall") others.push([x, y]);
      else if (c?.type === "ruins") ruins.push([x, y]);
    }
  }

  let best = null;
  let bestScore = -1e9;
  const cx = (GRID_W - 1) / 2;
  const cy = (GRID_H - 1) / 2;

  for (let y = 2; y < GRID_H - 2; y++) {
    for (let x = 2; x < GRID_W - 2; x++) {
      if (terrain[y][x] === "water") continue;
      const cell = grid[y][x];
      if (cell && (cell.ownerId || cell.type === "star" || cell.type === "freetown")) continue;

      const dists = others.map(([hx, hy]) => Math.abs(hx - x) + Math.abs(hy - y));
      const minD = dists.length ? Math.min(...dists) : 12;
      if (minD < MIN_HALL_DIST) continue;

      let sc = 0;

      if (dists.length === 1) {
        sc += Math.max(0, 20 - (dists[0] - MIN_HALL_DIST) * 2.5);
      } else if (dists.length >= 2) {
        dists.sort((a, b) => a - b);
        sc += Math.max(0, 20 - (dists[0] - MIN_HALL_DIST) * 2.5);
        sc += Math.max(0, 14 - (dists[1] - MIN_HALL_DIST) * 1.4);
      } else {
        const centerDist = Math.abs(x - cx) + Math.abs(y - cy);
        sc += Math.max(0, 18 - centerDist * 1.5);
      }

      const centerDist = Math.abs(x - cx) + Math.abs(y - cy);
      sc -= centerDist * 0.45;

      if (cell?.type === "ruins") sc += 10;
      for (const [rx, ry] of ruins) {
        const rd = Math.abs(rx - x) + Math.abs(ry - y);
        if (rd >= 1 && rd <= 3) sc += (4 - rd) * 1.3;
      }

      let cleanBoxes = 0;
      let pierBoxes = 0;
      for (let by = Math.max(0, y - 3); by <= Math.min(GRID_H - 2, y + 2); by++) {
        for (let bx = Math.max(0, x - 3); bx <= Math.min(GRID_W - 2, x + 2); bx++) {
          const pts = [
            [bx, by],
            [bx + 1, by],
            [bx, by + 1],
            [bx + 1, by + 1],
          ];
          if (pts.some(([px, py]) => px === x && py === y)) continue;
          let ok = true;
          let touchesWater = false;
          for (const [px, py] of pts) {
            if (terrain[py][px] === "water" || grid[py][px]?.ownerId) {
              ok = false;
              break;
            }
            if (neighbors(px, py).some(([nx, ny]) => terrain[ny][nx] === "water")) touchesWater = true;
          }
          if (ok) {
            cleanBoxes++;
            if (touchesWater) pierBoxes++;
          }
        }
      }
      sc += Math.min(cleanBoxes, 14) * 0.45 + Math.min(pierBoxes, 6) * 0.6;
      if (cleanBoxes < 6) sc -= (6 - cleanBoxes) * 2.5;

      let fertileNear = 0;
      let wildBloomNear = 0;
      for (let dy = -3; dy <= 3; dy++) {
        for (let dx = -3; dx <= 3; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (!inBounds(nx, ny) || Math.abs(dx) + Math.abs(dy) > 3) continue;
          if (terrain[ny][nx] === "fertile") fertileNear++;
          if (grid[ny][nx]?.type === "bloom" && !grid[ny][nx]?.ownerId) wildBloomNear++;
        }
      }
      sc += Math.min(fertileNear, 8) * 0.75 + wildBloomNear * 2.5;
      sc += rng() * 0.04;

      if (sc > bestScore) {
        bestScore = sc;
        best = { type: "place", x, y, tool: "build" };
      }
    }
  }
  return best;
}

function exactCitadelCompletionDelta(state, agentId, cells, bloomCool) {
  const { grid, terrain } = state;
  let before = 0;
  let after = 0;
  for (const [cx, cy] of cells) {
    const t = grid[cy][cx];
    const isPier = neighbors(cx, cy).some(([nx, ny]) => terrain[ny][nx] === "water");
    const isBloomed = bloomCool.has(key(cx, cy));
    if (t && t.ownerId === agentId && t.type === "build" && t.stable) {
      if (t.supported) before += t.bloomed ? 2.75 : 2;
      else before += t.isPier ? 1 : 0.5;
      if (t.isPier) before += 1;
    }
    after += (isBloomed ? 5 : 4) + (isPier ? 1 : 0);
    if (t?.type === "ruins") after += 3;
  }
  return after - before;
}

function findBestCitadelMove(state, agentId, myDist, bloomCool, bloomSafe, frontierSet, myUnsupportedCount) {
  const { grid, terrain, pendingStar } = state;
  let bestMove = null;
  let bestPlanScore = -1e9;
  let bestInstantWin = null;

  for (let by = 0; by < GRID_H - 1; by++) {
    for (let bx = 0; bx < GRID_W - 1; bx++) {
      const cells = [
        [bx, by],
        [bx + 1, by],
        [bx, by + 1],
        [bx + 1, by + 1],
      ];

      let valid = true;
      let alreadyBuilt = 0;
      let ruinCount = 0;
      let pierCount = 0;
      let bloomedCount = 0;
      let fertileAdj = 0;
      let hasRoadAccess = false;
      const boxSet = new Set(cells.map(([cx, cy]) => key(cx, cy)));

      for (const [cx, cy] of cells) {
        if (terrain[cy][cx] === "water") {
          valid = false;
          break;
        }
        // Never build a Citadel on a tile about to be crushed by pendingStar!
        if (pendingStar && cx === pendingStar.x && cy === pendingStar.y) {
          valid = false;
          break;
        }
        const cell = grid[cy][cx];
        if (cell) {
          if (cell.ownerId === agentId) {
            if (cell.type === "build" && !cell.citadelId) {
              alreadyBuilt++;
            } else {
              valid = false;
              break;
            }
          } else if (cell.type === "ruins") {
            ruinCount++;
          } else if (cell.ownerId && !cell.stable) {
            // Unstable enemy tile can be overwritten
          } else {
            valid = false;
            break;
          }
        }

        const adj = neighbors(cx, cy);
        let touchesWater = false;
        let touchesHall = false;
        for (const [nx, ny] of adj) {
          if (terrain[ny][nx] === "water") touchesWater = true;
          if (terrain[ny][nx] === "fertile" && !boxSet.has(key(nx, ny)) && !grid[ny][nx]) {
            fertileAdj++;
          }
          const nt = grid[ny][nx];
          if (!nt || nt.ownerId !== agentId) continue;
          if (nt.type === "road" || nt.type === "hall") {
            if (nt.stable) hasRoadAccess = true;
            if (nt.type === "hall") touchesHall = true;
          }
          if (!boxSet.has(key(nx, ny))) {
            if (nt.citadelId || nt.type === "build") {
              valid = false;
              break;
            }
          }
        }
        if (!valid) break;

        const isBloomed = bloomCool.has(key(cx, cy));
        if (touchesWater) pierCount++;
        if (isBloomed) bloomedCount++;
        if (touchesHall && !touchesWater && !isBloomed) {
          valid = false;
          break;
        }
      }

      if (!valid || !hasRoadAccess || alreadyBuilt === 4) continue;

      const boxDist = new Map();
      for (const [cx, cy] of cells) {
        let minEntry = Infinity;
        for (const [nx, ny] of neighbors(cx, cy)) {
          if (boxSet.has(key(nx, ny))) continue;
          const nt = grid[ny][nx];
          if (nt && nt.ownerId === agentId) {
            const nd = myDist.get(key(nx, ny));
            if (nd !== undefined && nd + 2 < minEntry) minEntry = nd + 2;
          }
        }
        if (minEntry < Infinity) boxDist.set(key(cx, cy), minEntry);
      }
      for (let iter = 0; iter < 3; iter++) {
        for (const [cx, cy] of cells) {
          const cd = boxDist.get(key(cx, cy)) ?? Infinity;
          for (const [nx, ny] of neighbors(cx, cy)) {
            const nk = key(nx, ny);
            if (!boxSet.has(nk)) continue;
            const nd = boxDist.get(nk) ?? Infinity;
            if (nd + 2 < cd) boxDist.set(key(cx, cy), nd + 2);
          }
        }
      }

      let allStable = true;
      for (const [cx, cy] of cells) {
        const d = boxDist.get(key(cx, cy)) ?? Infinity;
        const lim = BASE_REACH + 2 + (bloomSafe.has(key(cx, cy)) ? 4 : 0);
        if (d > lim) {
          allStable = false;
          break;
        }
      }
      if (!allStable) continue;

      const candidates = [];
      for (const [cx, cy] of cells) {
        const ck = key(cx, cy);
        const cell = grid[cy][cx];
        if (cell && cell.ownerId === agentId) continue;
        if (!frontierSet.has(ck)) continue;

        const adj = neighbors(cx, cy);
        const touchesRoad = adj.some(
          ([nx, ny]) =>
            grid[ny][nx]?.ownerId === agentId &&
            (grid[ny][nx]?.type === "road" || grid[ny][nx]?.type === "hall") &&
            grid[ny][nx]?.stable
        );
        const touchesWater = adj.some(([nx, ny]) => terrain[ny][nx] === "water");
        const isRuin = cell?.type === "ruins";
        const isBloomed = bloomCool.has(ck);
        const d = boxDist.get(ck) ?? Infinity;
        const preLim = BASE_REACH + (bloomSafe.has(ck) ? 4 : 0);
        const preStable = alreadyBuilt === 3 || d <= preLim;

        if (alreadyBuilt < 3 && !touchesRoad && myUnsupportedCount >= 3) continue;

        const cellPrio =
          (isRuin ? 12 : 0) +
          (preStable ? 6 : -5) +
          (touchesRoad ? 4 : 0) +
          (touchesWater ? 1.5 : 0) +
          (isBloomed ? 1.0 : 0);
        candidates.push({ x: cx, y: cy, cellPrio, isRuin });
      }

      if (candidates.length === 0) continue;
      candidates.sort((a, b) => b.cellPrio - a.cellPrio);
      const chosen = candidates[0];

      const remCharges = Math.max(0.5, 4 - alreadyBuilt - ruinCount);
      const totalPts = 16 + pierCount + bloomedCount + ruinCount * 3;
      const ppc = totalPts / remCharges;
      const exactDelta =
        alreadyBuilt === 3 ? exactCitadelCompletionDelta(state, agentId, cells, bloomCool) : 0;

      if (alreadyBuilt === 3 && (!bestInstantWin || exactDelta > bestInstantWin.exactDelta)) {
        bestInstantWin = {
          move: { type: "place", x: chosen.x, y: chosen.y, tool: "build" },
          exactDelta,
        };
      }

      let planScore = ppc;
      if (alreadyBuilt === 3) planScore += 7.0;
      else if (alreadyBuilt === 2) planScore += 2.5;
      else if (alreadyBuilt === 1) planScore += 1.0;
      planScore += fertileAdj * 0.14;
      if (chosen.isRuin) planScore += 2.5;

      if (planScore > bestPlanScore) {
        bestPlanScore = planScore;
        bestMove = {
          move: { type: "place", x: chosen.x, y: chosen.y, tool: "build" },
          planScore,
          ppc,
          alreadyBuilt,
          totalPts,
          isRuin: chosen.isRuin,
          exactDelta,
        };
      }
    }
  }

  return { bestMove, bestInstantWin };
}

function findBestBloomMove(state, agentId, bloomCool, frontier) {
  const { grid, terrain, pendingStar } = state;
  let best = null;
  let bestPts = -1e9;

  for (const f of frontier) {
    if (f.terr === "water") continue;
    const { x, y, terr, cell } = f;
    if (pendingStar && x === pendingStar.x && y === pendingStar.y) continue;

    const coolR = terr === "fertile" ? 2 : 1;
    const adj = neighbors(x, y);
    const adjOwnBuildOrHall = adj.some(
      ([nx, ny]) =>
        grid[ny][nx]?.ownerId === agentId &&
        (grid[ny][nx]?.type === "build" || grid[ny][nx]?.type === "hall")
    );

    let pts = adjOwnBuildOrHall ? (terr === "fertile" ? 3 : 2) : 0.5;
    let coolsOverdense = false;

    for (let dy = -coolR; dy <= coolR; dy++) {
      for (let dx = -coolR; dx <= coolR; dx++) {
        const md = Math.abs(dx) + Math.abs(dy);
        if (md === 0 || md > coolR) continue;
        const nx = x + dx;
        const ny = y + dy;
        if (!inBounds(nx, ny)) continue;
        const nt = grid[ny][nx];
        if (!nt || nt.ownerId !== agentId || nt.type !== "build") continue;
        if (nt.overdense) coolsOverdense = true;
        if (!bloomCool.has(key(nx, ny))) {
          if (nt.citadelId) pts += 1.0;
          else if (nt.supported) pts += 0.75;
        }
      }
    }

    const isRuin = cell?.type === "ruins";
    if (isRuin) {
      pts += 3.0;
      for (const [nx, ny] of adj) {
        if (grid[ny][nx]?.type === "ruins") pts += 2.0;
      }
    }

    const totalScore = pts + (coolsOverdense ? 12.0 : 0);
    if (totalScore > bestPts) {
      bestPts = totalScore;
      best = {
        move: { type: "place", x, y, tool: "bloom" },
        pts,
        coolsOverdense,
        isRuin,
      };
    }
  }
  return best;
}

function findBestImmediateMove(state, agentId, myDist, bloomCool, bloomSafe, frontier, bestCitWin, bestBloom, myUnsupportedCount) {
  const { grid, terrain, pendingStar } = state;
  let best = null;
  let bestDelta = -1e9;

  if (bestCitWin && bestCitWin.exactDelta > bestDelta) {
    bestDelta = bestCitWin.exactDelta;
    best = { move: bestCitWin.move, delta: bestCitWin.exactDelta };
  }
  if (bestBloom && bestBloom.pts > bestDelta) {
    bestDelta = bestBloom.pts;
    best = { move: bestBloom.move, delta: bestBloom.pts };
  }

  for (const f of frontier) {
    const { x, y, terr, cell } = f;
    if (pendingStar && x === pendingStar.x && y === pendingStar.y) continue;
    const isRuin = cell?.type === "ruins";
    const ruinBonus = isRuin ? 3 : 0;

    if (terr === "water") {
      let minD = Infinity;
      for (const [nx, ny] of neighbors(x, y)) {
        const nt = grid[ny][nx];
        if (nt && nt.ownerId === agentId && nt.stable) {
          const d = myDist.get(key(nx, ny));
          if (d !== undefined && d + 1 < minD) minD = d + 1;
        }
      }
      if (minD <= ROAD_REACH_LIMIT + (bloomSafe.has(key(x, y)) ? 4 : 0)) {
        const delta = 2.0 + ruinBonus;
        if (delta > bestDelta) {
          bestDelta = delta;
          best = { move: { type: "place", x, y, tool: "road" }, delta };
        }
      }
      continue;
    }

    const adj = neighbors(x, y);
    const touchesCit = adj.some(([nx, ny]) => grid[ny][nx]?.ownerId === agentId && grid[ny][nx]?.citadelId);
    if (touchesCit) continue;
    const nearRoad = adj.some(
      ([nx, ny]) =>
        grid[ny][nx]?.ownerId === agentId &&
        grid[ny][nx]?.stable &&
        (grid[ny][nx]?.type === "road" || grid[ny][nx]?.type === "hall")
    );
    if (!nearRoad && myUnsupportedCount >= 3) continue;

    let minD = Infinity;
    for (const [nx, ny] of adj) {
      const nt = grid[ny][nx];
      if (nt && nt.ownerId === agentId && nt.stable) {
        const d = myDist.get(key(nx, ny));
        if (d !== undefined && d + 2 < minD) minD = d + 2;
      }
    }
    if (minD > BASE_REACH + (bloomSafe.has(key(x, y)) ? 4 : 0)) continue;

    const isPier = adj.some(([nx, ny]) => terrain[ny][nx] === "water");
    const isBloomed = bloomCool.has(key(x, y));
    const ownBuilds = adj.filter(
      ([nx, ny]) =>
        grid[ny][nx]?.ownerId === agentId &&
        (grid[ny][nx]?.type === "build" || grid[ny][nx]?.type === "hall")
    ).length;
    if (ownBuilds >= 3 && !isPier && !isBloomed) continue;

    const delta =
      (nearRoad ? (isBloomed ? 2.75 : 2) : isPier ? 1 : 0.5) +
      (isPier ? 1 : 0) +
      ruinBonus;
    if (delta > bestDelta) {
      bestDelta = delta;
      best = { move: { type: "place", x, y, tool: "build" }, delta };
    }
  }

  return best;
}

function findBestExpansionRoad(state, agentId, myDist, bloomSafe, frontier) {
  const { grid, terrain, pendingStar } = state;
  let best = null;
  let bestScore = -1e9;

  for (const f of frontier) {
    const { x, y, terr, cell } = f;
    if (pendingStar && x === pendingStar.x && y === pendingStar.y) continue;
    let minD = Infinity;
    for (const [nx, ny] of neighbors(x, y)) {
      const nt = grid[ny][nx];
      if (nt && nt.ownerId === agentId && nt.stable) {
        const d = myDist.get(key(nx, ny));
        if (d !== undefined && d + 1 < minD) minD = d + 1;
      }
    }
    const lim = ROAD_REACH_LIMIT + (bloomSafe.has(key(x, y)) ? 4 : 0);
    if (minD > lim) continue;

    let sc = terr === "water" ? 3.5 : 0;
    if (cell?.type === "ruins") sc += 6.0;

    let unlockedBoxes = 0;
    if (minD <= 6) {
      for (let by = Math.max(0, y - 2); by <= Math.min(GRID_H - 2, y + 1); by++) {
        for (let bx = Math.max(0, x - 2); bx <= Math.min(GRID_W - 2, x + 1); bx++) {
          const cells = [
            [bx, by],
            [bx + 1, by],
            [bx, by + 1],
            [bx + 1, by + 1],
          ];
          if (cells.some(([cx, cy]) => cx === x && cy === y)) continue;
          const touchesThis = cells.some(([cx, cy]) => Math.abs(cx - x) + Math.abs(cy - y) === 1);
          if (!touchesThis) continue;
          let ok = true;
          let pierBonus = 0;
          for (const [cx, cy] of cells) {
            if (terrain[cy][cx] === "water") {
              ok = false;
              break;
            }
            const c = grid[cy][cx];
            if (c && c.type !== "ruins" && !(c.ownerId === agentId && c.type === "build" && !c.citadelId)) {
              ok = false;
              break;
            }
            if (minD > 4 && !bloomSafe.has(key(cx, cy))) {
              ok = false;
              break;
            }
            for (const [nx, ny] of neighbors(cx, cy)) {
              if (terrain[ny][nx] === "water") pierBonus += 0.25;
              const nt = grid[ny][nx];
              if (nt && nt.ownerId === agentId && (nt.citadelId || nt.type === "hall")) {
                ok = false;
                break;
              }
            }
            if (!ok) break;
          }
          if (ok) unlockedBoxes += 1 + pierBonus;
        }
      }
    }

    sc += unlockedBoxes * 2.2;
    const adjRoads = neighbors(x, y).filter(
      ([nx, ny]) =>
        grid[ny][nx]?.ownerId === agentId &&
        (grid[ny][nx]?.type === "road" || grid[ny][nx]?.type === "hall")
    ).length;
    if (adjRoads === 1) sc += 1.2;
    else if (adjRoads >= 2) sc -= 1.8;

    if (sc > bestScore) {
      bestScore = sc;
      best = { type: "place", x, y, tool: "road" };
    }
  }
  return best;
}

export default {
  name: "V4_GrandArch",

  chooseMove(state, agent, rng, api) {
    if (state.phase !== "playing") return null;
    const { grid, terrain } = state;
    const me = state.builders[agent.id];
    if (!me) return null;

    const { hall, myTiles } = api.getMyHallAndTiles(state, agent.id);
    if (!hall) return pickOptimalHall(state, rng);

    const { bloomCool, bloomSafe } = computeBloomZones(state, agent.id);
    const myDist = computeOwnDist(state, agent.id, hall, myTiles);

    const frontier = api.getFrontier(state, agent.id, myTiles);
    const frontierSet = new Set(frontier.map((f) => key(f.x, f.y)));

    const lb = state.leaderboard || [];
    const myStat = lb.find((s) => s.id === agent.id);
    const myScore = myStat?.score || 0;
    const myUnsupportedCount = myStat?.unsupportedBuilds || 0;

    const linkedOwners = new Set();
    const tradeContactTiles = new Map();
    for (const t of myTiles) {
      if (!t.stable || (t.type !== "road" && t.type !== "hall")) continue;
      for (const [nx, ny] of neighbors(t.x, t.y)) {
        const nt = grid[ny][nx];
        if (nt?.ownerId && nt.ownerId !== agent.id && nt.stable && (nt.type === "road" || nt.type === "hall")) {
          linkedOwners.add(nt.ownerId);
          if (t.type === "road") {
            if (!tradeContactTiles.has(nt.ownerId)) tradeContactTiles.set(nt.ownerId, []);
            const arr = tradeContactTiles.get(nt.ownerId);
            if (!arr.includes(t)) arr.push(t);
          }
        }
      }
    }

    // ---------------------------------------------------------
    // 0. ZERO-COST TACTICAL DEMOLISH
    // ---------------------------------------------------------
    // 0a. Anti-Crown Trade Sever: drop a threatening rival (>= 142) by -15 pts immediately!
    if (myScore < WIN_SCORE - 12) {
      for (const s of lb) {
        if (s.id === agent.id) continue;
        if (s.score >= WIN_SCORE - 18 && s.score >= myScore - 5 && linkedOwners.has(s.id)) {
          const contacts = (tradeContactTiles.get(s.id) || []).filter((ct) => {
            // Never demolish a critical hub road adjacent to Hall or supporting a Citadel!
            const d = myDist.get(key(ct.x, ct.y)) ?? 0;
            if (d <= 2) return false;
            const supportsCit = neighbors(ct.x, ct.y).some(
              ([nx, ny]) => grid[ny][nx]?.ownerId === agent.id && grid[ny][nx]?.citadelId
            );
            return !supportsCit;
          });
          if (contacts.length >= 1 && contacts.length <= 2) {
            return { type: "place", x: contacts[0].x, y: contacts[0].y, tool: "demolish" };
          }
        }
      }
    }

    // 0b. Prevent giving an enemy a Free Town from decaying unstable builds
    for (const t of myTiles) {
      if (t.type === "build" && !t.stable && (t.decay || 0) >= 3) {
        const adjUnstable = neighbors(t.x, t.y).some(([nx, ny]) => {
          const nt = grid[ny][nx];
          return nt && nt.ownerId === agent.id && nt.type === "build" && !nt.stable;
        });
        if (adjUnstable) return { type: "place", x: t.x, y: t.y, tool: "demolish" };
      }
    }

    // 0c. Prevent imminent overheat (-3 pts)
    for (const t of myTiles) {
      if (t.type === "build" && t.overdense && (t.heat || 0) >= 2) {
        const touchingCit =
          Boolean(t.citadelId) &&
          neighbors(t.x, t.y).some(([nx, ny]) => {
            const nt = grid[ny][nx];
            return nt?.citadelId && nt.citadelId !== t.citadelId && nt.ownerId === agent.id;
          });
        if (!touchingCit) {
          const coolSpot = frontier.find(
            (f) => f.terr !== "water" && Math.abs(f.x - t.x) + Math.abs(f.y - t.y) === 1
          );
          if (coolSpot) return { type: "place", x: coolSpot.x, y: coolSpot.y, tool: "bloom" };
        }
        return { type: "place", x: t.x, y: t.y, tool: "demolish" };
      }
    }

    if (frontier.length === 0) return null;

    // Scan board targets
    const liveStars = [];
    const freeTowns = [];
    const enemyRoadsByOwner = new Map();

    for (let y = 0; y < GRID_H; y++) {
      for (let x = 0; x < GRID_W; x++) {
        const t = grid[y][x];
        if (!t) continue;
        if (t.type === "star") liveStars.push(t);
        else if (t.type === "freetown" && t.prevOwnerId !== agent.id) freeTowns.push(t);
        else if (t.ownerId && t.ownerId !== agent.id && t.stable && (t.type === "road" || t.type === "hall")) {
          if (!enemyRoadsByOwner.has(t.ownerId)) enemyRoadsByOwner.set(t.ownerId, []);
          enemyRoadsByOwner.get(t.ownerId).push(t);
        }
      }
    }

    let touchingPendingStar = false;
    let pendingAvoid = null;
    if (state.pendingStar) {
      const { x: px, y: py } = state.pendingStar;
      pendingAvoid = new Set([key(px, py)]);
      touchingPendingStar = neighbors(px, py).some(([nx, ny]) => {
        const nt = grid[ny][nx];
        return nt && nt.ownerId === agent.id && nt.stable && (nt.type === "road" || nt.type === "hall");
      });
    }

    const { bestMove: bestCit, bestInstantWin: bestCitWin } = findBestCitadelMove(
      state,
      agent.id,
      myDist,
      bloomCool,
      bloomSafe,
      frontierSet,
      myUnsupportedCount
    );
    const bestBloom = findBestBloomMove(state, agent.id, bloomCool, frontier);
    const bestImm = findBestImmediateMove(
      state,
      agent.id,
      myDist,
      bloomCool,
      bloomSafe,
      frontier,
      bestCitWin,
      bestBloom,
      myUnsupportedCount
    );

    // ---------------------------------------------------------
    // 1. EXACT 1-MOVE LETHAL WIN CHECK (>= 160 POINTS!)
    // ---------------------------------------------------------
    if (bestImm && myScore + bestImm.delta >= WIN_SCORE) {
      return bestImm.move;
    }

    // ---------------------------------------------------------
    // 2. LIVE STAR CAPTURE (+20 pts + FULL 5-CHARGE REFILL!)
    // ---------------------------------------------------------
    if (liveStars.length > 0) {
      let bestStarPlan = null;
      for (const st of liveStars) {
        const goalKeys = new Set(neighbors(st.x, st.y).map(([nx, ny]) => key(nx, ny)));
        const path = bfsRoadToGoals(state, agent.id, myTiles, myDist, bloomSafe, goalKeys);
        if (!path) continue;
        const eDist = enemyDistToTarget(state, agent.id, st.x, st.y);
        if (path.steps <= 12 && path.steps <= eDist + 3) {
          if (!bestStarPlan || path.charges < bestStarPlan.charges) {
            bestStarPlan = { ...path, eDist };
          }
        }
      }
      if (bestStarPlan) {
        if (bestStarPlan.steps === 1 && myScore + 20 >= WIN_SCORE) {
          return { type: "place", x: bestStarPlan.firstStep.x, y: bestStarPlan.firstStep.y, tool: "road" };
        }
        if (bestStarPlan.steps === 1 && me.charges >= 3 && bestStarPlan.eDist >= 5) {
          if (bestCit && bestCit.ppc >= 4.0) return bestCit.move;
          if (bestBloom && bestBloom.pts >= 4.0) return bestBloom.move;
        }
        return { type: "place", x: bestStarPlan.firstStep.x, y: bestStarPlan.firstStep.y, tool: "road" };
      }
    }

    // ---------------------------------------------------------
    // 3. TELEGRAPHED PENDING STARFALL RACING & ANTI-SPLIT BLOCKING!
    // ---------------------------------------------------------
    if (state.pendingStar) {
      const { x: px, y: py, ticksLeft } = state.pendingStar;
      if (!touchingPendingStar) {
        const goalKeys = new Set(neighbors(px, py).map(([nx, ny]) => key(nx, ny)));
        const path = bfsRoadToGoals(state, agent.id, myTiles, myDist, bloomSafe, goalKeys, pendingAvoid);
        if (path) {
          const eDist = enemyDistToTarget(state, agent.id, px, py);
          const maxStepsBeforeLanding = ticksLeft * 3;
          const maxChargesBeforeLanding =
            me.charges + Math.floor((ticksLeft * 1500) / (me.rechargeMs || 1550)) + 1;
          const canArriveBeforeLanding =
            path.steps <= maxStepsBeforeLanding && path.charges <= maxChargesBeforeLanding;

          // If an enemy ALREADY touches pendingStar (eDist === 0), it vanishes on landing!
          // Only race for a Split if we can ACTUALLY arrive before landing AND it's cheap (<= 6 charges)!
          const worthRacing =
            eDist === 0
              ? canArriveBeforeLanding && path.charges <= 6
              : path.steps <= 11 && path.steps <= eDist + 3;

          if (worthRacing) {
            return { type: "place", x: path.firstStep.x, y: path.firstStep.y, tool: "road" };
          }
        }
      } else {
        // Already adjacent to pendingStar! Block enemy split if open neighbor is in frontier & adjacent to enemy!
        for (const [nx, ny] of neighbors(px, py)) {
          const nk = key(nx, ny);
          if (!frontierSet.has(nk)) continue;
          const enemyNear = neighbors(nx, ny).some(([ex, ey]) => {
            const et = grid[ey][ex];
            return et && et.ownerId && et.ownerId !== agent.id && et.stable && (et.type === "road" || et.type === "hall");
          });
          if (enemyNear) {
            return { type: "place", x: nx, y: ny, tool: terrain[ny][nx] === "water" ? "road" : "bloom" };
          }
        }
      }
    }

    // ---------------------------------------------------------
    // 4. FREE TOWN FEDERATION (+15 pts + 2 charges + 100ms + Outpost!)
    // ---------------------------------------------------------
    if (freeTowns.length > 0) {
      let bestFt = null;
      for (const ft of freeTowns) {
        const goalKeys = new Set(neighbors(ft.x, ft.y).map(([nx, ny]) => key(nx, ny)));
        const path = bfsRoadToGoals(state, agent.id, myTiles, myDist, bloomSafe, goalKeys);
        if (!path) continue;
        const eDist = enemyDistToTarget(state, agent.id, ft.x, ft.y);
        if (path.steps <= 9 && path.steps <= eDist + 2) {
          if (!bestFt || path.charges < bestFt.charges) bestFt = path;
        }
      }
      if (bestFt) {
        return { type: "place", x: bestFt.firstStep.x, y: bestFt.firstStep.y, tool: "road" };
      }
    }

    // ---------------------------------------------------------
    // 5. DYNAMIC ROI DOUBLE TRADE LINKS (with Rival-Feed Protection!)
    // ---------------------------------------------------------
    let bestTradePlan = null;
    for (const [eid, eTiles] of enemyRoadsByOwner.entries()) {
      if (linkedOwners.has(eid)) continue;
      const eStat = lb.find((s) => s.id === eid);
      const eScore = eStat?.score || 0;

      const canWinWithLink = myScore + 15 >= WIN_SCORE && myScore > eScore;
      if (eScore >= WIN_SCORE - 27 && !canWinWithLink) continue;

      const goalKeys = new Set();
      for (const et of eTiles) {
        for (const [nx, ny] of neighbors(et.x, et.y)) {
          goalKeys.add(key(nx, ny));
        }
      }
      const path = bfsRoadToGoals(state, agent.id, myTiles, myDist, bloomSafe, goalKeys, pendingAvoid);
      if (!path || path.steps > 14) continue;

      const remTicks = Math.max(6, Math.min(36, Math.ceil((WIN_SCORE - myScore) / 4.5)));
      const pulses = Math.floor(remTicks / 6);
      const oldR = me.rechargeMs || 1550;
      const newR = Math.max(950, oldR - 180);
      const extraCharges = remTicks * (1500 / newR - 1500 / oldR);
      const roadPts = path.waterCount * 2.0 + (path.steps - path.waterCount) * 0.5 + path.ruinCount * 3.0;
      const totalVal = 15 + pulses * 3 + extraCharges * 4.0 + roadPts;
      const roi = totalVal / Math.max(0.5, path.charges);

      const isInstantWin = path.steps === 1 && canWinWithLink;
      const rivalPenalty = eScore > myScore - 10 && linkedOwners.size >= 1 ? 1.2 : 0;
      const effRoi = roi - rivalPenalty;

      if (!bestTradePlan || (isInstantWin && !bestTradePlan.isInstantWin) || effRoi > bestTradePlan.effRoi) {
        bestTradePlan = { ...path, eid, eScore, roi, effRoi, isInstantWin };
      }
    }

    if (bestTradePlan) {
      const shouldTrade =
        bestTradePlan.isInstantWin ||
        bestTradePlan.charges <= 2 ||
        (linkedOwners.size === 0 && bestTradePlan.charges <= 13) ||
        (linkedOwners.size === 1 && bestTradePlan.effRoi >= 4.2 && bestTradePlan.charges <= 9);
      if (shouldTrade) {
        return { type: "place", x: bestTradePlan.firstStep.x, y: bestTradePlan.firstStep.y, tool: "road" };
      }
    }

    // ---------------------------------------------------------
    // 6. EMERGENCY COOLING & FREE RUIN SALVAGE
    // ---------------------------------------------------------
    if (bestBloom && bestBloom.coolsOverdense) return bestBloom.move;

    if (me.charges >= 1) {
      if (bestCit && bestCit.isRuin) return bestCit.move;
      if (bestBloom && bestBloom.isRuin && bestBloom.pts >= 5.0) return bestBloom.move;
      const dryRuin = frontier.find((f) => f.terr !== "water" && f.cell?.type === "ruins");
      if (dryRuin) return { type: "place", x: dryRuin.x, y: dryRuin.y, tool: "bloom" };
    }

    // ---------------------------------------------------------
    // 7. PRE-STARFALL CHARGE BANKING (ZERO WASTED RECHARGE!)
    // ---------------------------------------------------------
    const ticksIntoCycle = state.tick % STARFALL_INTERVAL_TICKS;
    const isPreStarWindow =
      !state.pendingStar &&
      liveStars.length < 2 &&
      state.tick >= 12 &&
      ticksIntoCycle >= STARFALL_INTERVAL_TICKS - 3;

    const isDumpingBeforeLanding = Boolean(
      state.pendingStar && touchingPendingStar && state.pendingStar.ticksLeft <= 2
    );

    if (isPreStarWindow && !isDumpingBeforeLanding && me.charges < 3 && myScore < WIN_SCORE - 18) {
      return null;
    }

    // ---------------------------------------------------------
    // 8. ENDGAME BURST CLOSER (when <= 14 pts from 160!)
    // ---------------------------------------------------------
    if (myScore >= WIN_SCORE - 14) {
      if (bestCit && bestCit.alreadyBuilt === 3) return bestCit.move;
      if (bestImm && bestImm.delta >= 3.0) return bestImm.move;
    }

    // ---------------------------------------------------------
    // 9. SURGICAL 2x2 CITADEL vs HIGH-VALUE BLOOM vs CITADEL-UNLOCKING ROAD
    // ---------------------------------------------------------
    if (bestCit && bestCit.alreadyBuilt === 3) return bestCit.move;

    if (
      bestBloom &&
      bestBloom.pts >= 4.0 &&
      (!bestCit || (bestCit.alreadyBuilt < 2 && bestBloom.pts >= bestCit.ppc - 0.1))
    ) {
      return bestBloom.move;
    }

    if (bestCit) return bestCit.move;

    if (bestBloom && bestBloom.pts >= 3.5) return bestBloom.move;

    const expRoad = findBestExpansionRoad(state, agent.id, myDist, bloomSafe, frontier);
    if (expRoad) return expRoad;

    if (bestImm) return bestImm.move;

    const waterF = frontier.find((f) => f.terr === "water");
    if (waterF) return { type: "place", x: waterF.x, y: waterF.y, tool: "road" };
    return { type: "place", x: frontier[0].x, y: frontier[0].y, tool: "road" };
  },
};
