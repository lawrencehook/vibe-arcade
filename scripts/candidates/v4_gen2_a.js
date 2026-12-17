// Sprawl v4 Gen 2 Challenger — ApexSovereign v4
// Strategic pillars:
// 1. Substep-Exact Execution (no stale-charge blocking -> fires the exact 500ms substep a charge recharges!).
// 2. Citadel-Cluster + Dual-Hall Optimal Hall Founding (maximizes 2x2 Pier/Fertile/Ruin clusters + short links).
// 3. Asymmetric Free-Riding Dual Trade Links + River-Bridge Routing (+2pt bridges) + Rival-Hall Anchor Targeting.
// 4. Zero-Loss Pre-Starfall Charge Banking (ticks 14-15 & 30-31, cap <= 2 stale -> 3-4 true charges at Star spawn,
//    0ms lost!) + Dedicated Fast-Path Star BFS + Anti-Split Blocking + Star-Chaser Threat Calibration.
// 5. Master Packed Citadel Architect: 2x2 packing lookahead, proactive Fertile Blooms unlocking Hall-adjacent
//    and Satellite Citadels (reach 10/12), optimal 0-charge Ruin tool selection.
// 6. Exact Raw-Score 1-Move Lethal + Fast Multi-Move Close-Out + Surgical 0-Charge Anti-Crown Betrayal Cut.

const BASE_REACH = 6;
const ROAD_REACH_LIMIT = 18;
const WIN_SCORE = 160;
const MIN_HALL_DIST = 7;

const DIRS = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

class MinHeap {
  constructor() {
    this.items = [];
  }
  push(item) {
    const a = this.items;
    a.push(item);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p].p <= item.p) break;
      a[i] = a[p];
      i = p;
    }
    a[i] = item;
  }
  pop() {
    const a = this.items;
    const top = a[0];
    const last = a.pop();
    if (a.length > 0) {
      let i = 0;
      const n = a.length;
      while (true) {
        let l = (i << 1) + 1;
        let r = l + 1;
        let s = i;
        if (l < n && a[l].p < a[s].p) s = l;
        if (r < n && a[r].p < a[s].p) s = r;
        if (s === i) break;
        a[i] = a[s];
        i = s;
      }
      a[i] = last;
    }
    return top;
  }
  get length() {
    return this.items.length;
  }
}

function manhattan(x1, y1, x2, y2) {
  return Math.abs(x1 - x2) + Math.abs(y1 - y2);
}

function computeBloomZonesFlat(state, ownerId, W, H) {
  const N = W * H;
  const bloomCool = new Uint8Array(N);
  const bloomSafe = new Uint8Array(N);
  const { grid, terrain } = state;

  for (let y = 0; y < H; y++) {
    const rowG = grid[y];
    const rowT = terrain[y];
    for (let x = 0; x < W; x++) {
      const t = rowG[x];
      if (!t || t.type !== "bloom") continue;
      if (t.ownerId && t.ownerId !== ownerId) continue;
      const isF = rowT[x] === "fertile";
      const coolR = isF ? 2 : 1;
      const reachR = isF ? 3 : 2;
      const y0 = Math.max(0, y - reachR);
      const y1 = Math.min(H - 1, y + reachR);
      for (let ny = y0; ny <= y1; ny++) {
        const dy = Math.abs(ny - y);
        const rem = reachR - dy;
        const x0 = Math.max(0, x - rem);
        const x1 = Math.min(W - 1, x + rem);
        const base = ny * W;
        for (let nx = x0; nx <= x1; nx++) {
          const md = dy + Math.abs(nx - x);
          bloomSafe[base + nx] = 1;
          if (md <= coolR) bloomCool[base + nx] = 1;
        }
      }
    }
  }
  return { bloomCool, bloomSafe };
}

function computeReachDistFlat(state, ownerId, hall, myTiles, W, H, skipIdx = -1) {
  const N = W * H;
  const dist = new Int16Array(N);
  dist.fill(999);
  if (!hall) return dist;

  const { grid } = state;
  const heap = new MinHeap();
  const hi = hall.y * W + hall.x;
  dist[hi] = 0;
  heap.push({ idx: hi, p: 0 });

  for (const t of myTiles) {
    if (t.isOutpost) {
      const idx = t.y * W + t.x;
      if (idx === skipIdx) continue;
      if (dist[idx] > 2) {
        dist[idx] = 2;
        heap.push({ idx, p: 2 });
      }
    }
  }

  while (heap.length > 0) {
    const cur = heap.pop();
    const d = cur.p;
    if (d > dist[cur.idx]) continue;
    if (d >= ROAD_REACH_LIMIT + 4) continue;
    const cx = cur.idx % W;
    const cy = (cur.idx - cx) / W;

    for (let k = 0; k < 4; k++) {
      const nx = cx + DIRS[k][0];
      const ny = cy + DIRS[k][1];
      if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
      const nidx = ny * W + nx;
      if (nidx === skipIdx) continue;
      const nt = grid[ny][nx];
      if (!nt || nt.ownerId !== ownerId) continue;
      const step = nt.type === "road" || nt.type === "hall" ? 1 : 2;
      const nd = d + step;
      if (nd < dist[nidx]) {
        dist[nidx] = nd;
        heap.push({ idx: nidx, p: nd });
      }
    }
  }
  return dist;
}

function computeExactRawScore(state, ownerId, myTiles, tradeLinksCount, W, H) {
  const { grid, terrain } = state;
  let score = 0;
  for (const t of myTiles) {
    if (!t.stable) continue;
    if (t.type === "hall") {
      score += 5;
    } else if (t.type === "build") {
      if (t.citadelId) {
        score += t.bloomed ? 5 : 4;
      } else if (t.supported) {
        score += t.bloomed ? 2.75 : 2;
      } else {
        score += t.isPier ? 1 : 0.5;
      }
      if (t.isPier) score += 1;
    } else if (t.type === "bloom") {
      let adjOwn = false;
      for (let k = 0; k < 4; k++) {
        const nx = t.x + DIRS[k][0];
        const ny = t.y + DIRS[k][1];
        if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
        const nt = grid[ny][nx];
        if (nt?.ownerId === ownerId && (nt.type === "build" || nt.type === "hall")) {
          adjOwn = true;
          break;
        }
      }
      score += adjOwn ? (terrain[t.y][t.x] === "fertile" ? 3 : 2) : 0.5;
    } else if (t.type === "road") {
      score += terrain[t.y][t.x] === "water" ? 2 : 0.5;
    }
  }
  const b = state.builders[ownerId];
  const bonus =
    tradeLinksCount * 15 +
    (b?.starsHarvested || 0) * 20 +
    (b?.starSplits || 0) * 12 +
    (b?.federations || 0) * 15 +
    (b?.salvaged || 0) * 3 +
    (b?.tradePulses || 0) * 3;
  const penalty = (b?.overheatsSuffered || 0) * 3;
  return Math.max(0, score + bonus - penalty);
}

function computeRoadBFSFlat(state, ownerId, distArr, bloomSafe, W, H, avoidIdx = -1, waterCost = 0.88) {
  const N = W * H;
  const costArr = new Float32Array(N);
  costArr.fill(1e9);
  const stepsArr = new Int16Array(N);
  stepsArr.fill(999);
  const reachArr = new Int16Array(N);
  reachArr.fill(999);
  const firstIdxArr = new Int16Array(N);
  firstIdxArr.fill(-1);

  const { grid, terrain } = state;
  const heap = new MinHeap();

  for (let y = 0; y < H; y++) {
    const rowG = grid[y];
    for (let x = 0; x < W; x++) {
      const t = rowG[x];
      if (!t || t.ownerId !== ownerId || !t.stable) continue;
      const idx = y * W + x;
      const r = distArr[idx];
      if (r >= 999) continue;

      if (t.type === "road" || t.type === "hall") {
        costArr[idx] = 0;
        stepsArr[idx] = 0;
        reachArr[idx] = r;
        firstIdxArr[idx] = -1;
        heap.push({ idx, p: 0 });
      } else {
        for (let k = 0; k < 4; k++) {
          const nx = x + DIRS[k][0];
          const ny = y + DIRS[k][1];
          if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
          const nidx = ny * W + nx;
          if (nidx === avoidIdx) continue;
          const cell = grid[ny][nx];
          if (cell) {
            if (cell.type === "hall" || cell.type === "star" || cell.type === "freetown") continue;
            if (cell.ownerId === ownerId) continue;
            if (cell.ownerId && cell.stable) continue;
          }
          const nr = r + 1;
          const limit = ROAD_REACH_LIMIT + (bloomSafe[nidx] ? 4 : 0);
          if (nr > limit) continue;
          const isRuin = cell?.type === "ruins";
          const isWater = terrain[ny][nx] === "water";
          const sc = isRuin ? 0.08 : isWater ? waterCost : 1.0;
          if (sc < costArr[nidx] || (sc === costArr[nidx] && nr < reachArr[nidx])) {
            costArr[nidx] = sc;
            stepsArr[nidx] = isRuin ? 0 : 1;
            reachArr[nidx] = nr;
            firstIdxArr[nidx] = nidx;
            heap.push({ idx: nidx, p: sc + nr * 1e-4 });
          }
        }
      }
    }
  }

  while (heap.length > 0) {
    const cur = heap.pop();
    const cidx = cur.idx;
    const ccost = costArr[cidx];
    if (cur.p > ccost + reachArr[cidx] * 1e-4 + 1e-5) continue;
    if (ccost > 17) continue;

    const cx = cidx % W;
    const cy = (cidx - cx) / W;
    const creach = reachArr[cidx];
    const csteps = stepsArr[cidx];
    const cfirst = firstIdxArr[cidx];

    for (let k = 0; k < 4; k++) {
      const nx = cx + DIRS[k][0];
      const ny = cy + DIRS[k][1];
      if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
      const nidx = ny * W + nx;
      if (nidx === avoidIdx) continue;
      const cell = grid[ny][nx];
      if (cell) {
        if (cell.type === "hall" || cell.type === "star" || cell.type === "freetown") continue;
        if (cell.ownerId === ownerId) continue;
        if (cell.ownerId && cell.stable) continue;
      }
      const nr = creach + 1;
      const limit = ROAD_REACH_LIMIT + (bloomSafe[nidx] ? 4 : 0);
      if (nr > limit) continue;

      const isRuin = cell?.type === "ruins";
      const isWater = terrain[ny][nx] === "water";
      const nc = ccost + (isRuin ? 0.08 : isWater ? waterCost : 1.0);
      const ns = csteps + (isRuin ? 0 : 1);
      const nf = cfirst === -1 ? nidx : cfirst;

      if (nc < costArr[nidx] - 1e-5 || (Math.abs(nc - costArr[nidx]) <= 1e-5 && nr < reachArr[nidx])) {
        costArr[nidx] = nc;
        stepsArr[nidx] = ns;
        reachArr[nidx] = nr;
        firstIdxArr[nidx] = nf;
        heap.push({ idx: nidx, p: nc + nr * 1e-4 });
      }
    }
  }

  return { costArr, stepsArr, reachArr, firstIdxArr };
}

function computeEnemyRoadStepsFlat(state, enemyId, W, H, maxDepth = 12) {
  const N = W * H;
  const dist = new Int16Array(N);
  dist.fill(999);
  const q = new Int16Array(N);
  let head = 0;
  let tail = 0;
  const { grid } = state;

  for (let y = 0; y < H; y++) {
    const row = grid[y];
    for (let x = 0; x < W; x++) {
      const t = row[x];
      if (!t || t.ownerId !== enemyId || !t.stable) continue;
      if (t.type === "road" || t.type === "hall") {
        const idx = y * W + x;
        dist[idx] = 0;
        q[tail++] = idx;
      }
    }
  }

  while (head < tail) {
    const cidx = q[head++];
    const cd = dist[cidx];
    if (cd >= maxDepth) continue;
    const cx = cidx % W;
    const cy = (cidx - cx) / W;
    for (let k = 0; k < 4; k++) {
      const nx = cx + DIRS[k][0];
      const ny = cy + DIRS[k][1];
      if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
      const nidx = ny * W + nx;
      if (dist[nidx] <= cd + 1) continue;
      const cell = grid[ny][nx];
      if (cell) {
        if (cell.type === "hall" || cell.type === "star" || cell.type === "freetown") continue;
        if (cell.ownerId === enemyId) continue;
        if (cell.ownerId && cell.stable) continue;
      }
      dist[nidx] = cd + 1;
      q[tail++] = nidx;
    }
  }
  return dist;
}

function getMinAdjFromArr(arr, tx, ty, W, H) {
  let best = 999;
  for (let k = 0; k < 4; k++) {
    const nx = tx + DIRS[k][0];
    const ny = ty + DIRS[k][1];
    if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
    const v = arr[ny * W + nx];
    if (v < best) best = v;
  }
  return best;
}

function getBestApproachFlat(bfs, tx, ty, W, H) {
  const { costArr, stepsArr, reachArr, firstIdxArr } = bfs;
  let bestCost = 1e9;
  let bestReach = 999;
  let bestIdx = -1;

  for (let k = 0; k < 4; k++) {
    const nx = tx + DIRS[k][0];
    const ny = ty + DIRS[k][1];
    if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
    const idx = ny * W + nx;
    const c = costArr[idx];
    if (c >= 1e8) continue;
    const r = reachArr[idx];
    if (c < bestCost - 1e-5 || (Math.abs(c - bestCost) <= 1e-5 && r < bestReach)) {
      bestCost = c;
      bestReach = r;
      bestIdx = idx;
    }
  }
  if (bestIdx === -1) return null;
  const fidx = firstIdxArr[bestIdx];
  return {
    cost: bestCost,
    steps: stepsArr[bestIdx],
    reach: bestReach,
    firstStep: fidx === -1 ? null : { x: fidx % W, y: (fidx - (fidx % W)) / W },
    adj: { x: bestIdx % W, y: (bestIdx - (bestIdx % W)) / W },
  };
}

function enemyHasReadyCitadel(state, enemyId, W, H) {
  const { grid, terrain } = state;
  for (let y = 0; y < H - 1; y++) {
    for (let x = 0; x < W - 1; x++) {
      let ownUnfused = 0;
      let openDry = 0;
      let hasRoad = false;
      for (let dy = 0; dy <= 1; dy++) {
        for (let dx = 0; dx <= 1; dx++) {
          const cx = x + dx;
          const cy = y + dy;
          if (terrain[cy][cx] === "water") continue;
          const c = grid[cy][cx];
          if (c?.ownerId === enemyId && c.type === "build" && !c.citadelId) {
            ownUnfused++;
          } else if (!c || c.type === "ruins") {
            openDry++;
          }
          if (!hasRoad) {
            for (let k = 0; k < 4; k++) {
              const nx = cx + DIRS[k][0];
              const ny = cy + DIRS[k][1];
              if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
              const nt = grid[ny][nx];
              if (nt?.ownerId === enemyId && (nt.type === "road" || nt.type === "hall")) {
                hasRoad = true;
                break;
              }
            }
          }
        }
      }
      if (ownUnfused === 3 && openDry === 1 && hasRoad) return true;
    }
  }
  return false;
}

function pickOptimalHall(state, rng, api) {
  const { GRID_W: W, GRID_H: H, inBounds } = api;
  const { grid, terrain } = state;
  const otherHalls = [];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (grid[y][x]?.type === "hall") otherHalls.push([x, y]);
    }
  }

  const siteVal = new Float32Array((W - 1) * (H - 1));
  for (let y = 0; y < H - 1; y++) {
    for (let x = 0; x < W - 1; x++) {
      let ok = true;
      let piers = 0;
      let fertileAdj = 0;
      let wildB = 0;
      let ruins = 0;
      for (let dy = 0; dy <= 1 && ok; dy++) {
        for (let dx = 0; dx <= 1 && ok; dx++) {
          const cx = x + dx;
          const cy = y + dy;
          if (terrain[cy][cx] === "water") {
            ok = false;
            break;
          }
          const c = grid[cy][cx];
          if (c && c.type !== "ruins") {
            ok = false;
            break;
          }
          if (c?.type === "ruins") ruins++;
          for (let k = 0; k < 4; k++) {
            const nx = cx + DIRS[k][0];
            const ny = cy + DIRS[k][1];
            if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
            if (terrain[ny][nx] === "water") {
              piers++;
              break;
            }
          }
          for (let k = 0; k < 4; k++) {
            const nx = cx + DIRS[k][0];
            const ny = cy + DIRS[k][1];
            if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
            if (terrain[ny][nx] === "fertile") fertileAdj++;
            if (grid[ny][nx]?.type === "bloom" && !grid[ny][nx].ownerId) wildB++;
          }
        }
      }
      if (ok) {
        siteVal[y * (W - 1) + x] = 1.0 + piers * 0.5 + Math.min(fertileAdj, 4) * 0.16 + wildB * 0.55 + ruins * 0.75;
      }
    }
  }

  let best = null;
  let bestScore = -1e9;
  const cx = (W - 1) / 2;
  const cy = (H - 1) / 2;

  for (let y = 2; y < H - 2; y++) {
    for (let x = 2; x < W - 2; x++) {
      if (terrain[y][x] === "water") continue;
      const cell = grid[y][x];
      if (cell && (cell.ownerId || cell.type === "star" || cell.type === "freetown")) continue;

      let tooClose = false;
      let minOtherD = 12;
      let sumOtherD = 0;
      let nearHallsCount = 0;
      for (const [hx, hy] of otherHalls) {
        const d = manhattan(x, y, hx, hy);
        if (d < MIN_HALL_DIST) {
          tooClose = true;
          break;
        }
        if (d < minOtherD) minOtherD = d;
        if (d <= 9) nearHallsCount++;
        sumOtherD += d;
      }
      if (tooClose) continue;

      const quadOffsets = [
        [-2, -2],
        [1, -2],
        [-2, 1],
        [1, 1],
      ];
      let quadQuality = 0;
      for (let qi = 0; qi < 4; qi++) {
        const sx = x + quadOffsets[qi][0];
        const sy = y + quadOffsets[qi][1];
        if (sx >= 0 && sx < W - 1 && sy >= 0 && sy < H - 1) {
          quadQuality += siteVal[sy * (W - 1) + sx];
        }
      }

      let localCitPool = 0;
      for (let sy = Math.max(0, y - 3); sy <= Math.min(H - 2, y + 2); sy++) {
        for (let sx = Math.max(0, x - 3); sx <= Math.min(W - 2, x + 2); sx++) {
          if (sx <= x && x <= sx + 1 && sy <= y && y <= sy + 1) continue;
          localCitPool += siteVal[sy * (W - 1) + sx];
        }
      }

      let fertileNear = 0;
      let wildBloomNear = 0;
      let ruinsNear = 0;
      let minWaterDist = 99;
      let waterAdj = 0;

      for (let dy = -4; dy <= 4; dy++) {
        for (let dx = -4; dx <= 4; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (!inBounds(nx, ny)) continue;
          const md = Math.abs(dx) + Math.abs(dy);
          if (md > 4) continue;
          const terr = terrain[ny][nx];
          const c = grid[ny][nx];
          if (terr === "water") {
            if (md < minWaterDist) minWaterDist = md;
            if (md === 1) waterAdj++;
          } else {
            if (terr === "fertile" && md <= 3) fertileNear += md <= 2 ? 2.2 : 0.9;
            if (c?.type === "bloom" && !c.ownerId) wildBloomNear += md <= 3 ? 3.2 : 1.2;
            if (c?.type === "ruins" && md >= 1 && md <= 3) ruinsNear += md === 1 ? 5.2 : md === 2 ? 2.2 : 0.9;
          }
        }
      }

      const centerDist = Math.abs(x - cx) + Math.abs(y - cy);
      const edgePenalty = x <= 2 || x >= W - 3 || y <= 2 || y >= H - 3 ? -7.0 : 0;

      let sc = 0;
      sc -= centerDist * 1.25;
      sc += quadQuality * 2.9;
      sc += Math.min(localCitPool, 24) * 0.45;
      if (minWaterDist === 1) sc += waterAdj === 1 ? 5.2 : 2.3;
      else if (minWaterDist === 2) sc += 6.4;
      else if (minWaterDist === 3) sc += 3.5;
      else sc -= (minWaterDist - 3) * 0.65;

      if (cell?.type === "ruins") sc += 9.0;
      sc += fertileNear * 1.3;
      sc += wildBloomNear * 1.35;
      sc += ruinsNear * 0.95;
      sc += edgePenalty;

      if (otherHalls.length === 1) {
        if (minOtherD <= 9) sc += (11 - minOtherD) * 2.8;
        else sc -= (minOtherD - 9) * 0.9;
      } else if (otherHalls.length >= 2) {
        const avgD = sumOtherD / otherHalls.length;
        sc -= avgD * 1.5;
        sc += nearHallsCount * 3.8;
      }

      sc += rng() * 0.03;
      if (sc > bestScore) {
        bestScore = sc;
        best = { type: "place", x, y, tool: "build" };
      }
    }
  }
  return best;
}

function wouldBuildOverheatFlat(state, ownerId, bx, by, bloomCool, W, H, blockIdxSet = null) {
  const { grid, terrain } = state;

  const isBuildOrHall = (x, y) => {
    const idx = y * W + x;
    if (blockIdxSet && blockIdxSet.has(idx)) return true;
    const t = grid[y][x];
    return t && t.ownerId === ownerId && (t.type === "build" || t.type === "hall");
  };

  const isCooled = (x, y) => {
    if (bloomCool[y * W + x]) return true;
    for (let k = 0; k < 4; k++) {
      const nx = x + DIRS[k][0];
      const ny = y + DIRS[k][1];
      if (nx >= 0 && nx < W && ny >= 0 && ny < H && terrain[ny][nx] === "water") return true;
    }
    return false;
  };

  let ownAdj = 0;
  for (let k = 0; k < 4; k++) {
    const nx = bx + DIRS[k][0];
    const ny = by + DIRS[k][1];
    if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
    const nt = grid[ny][nx];
    if (nt?.ownerId === ownerId && nt.citadelId) return true;
    if (isBuildOrHall(nx, ny)) ownAdj++;
  }
  if (ownAdj >= 3 && !isCooled(bx, by)) return true;

  for (let k = 0; k < 4; k++) {
    const nx = bx + DIRS[k][0];
    const ny = by + DIRS[k][1];
    if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
    const nt = grid[ny][nx];
    if (!nt || nt.ownerId !== ownerId || nt.type !== "build") continue;
    if (blockIdxSet && blockIdxSet.has(ny * W + nx)) continue;
    let nadj = 0;
    for (let j = 0; j < 4; j++) {
      const nnx = nx + DIRS[j][0];
      const nny = ny + DIRS[j][1];
      if (nnx < 0 || nnx >= W || nny < 0 || nny >= H) continue;
      if ((nnx === bx && nny === by) || isBuildOrHall(nnx, nny)) nadj++;
    }
    if (nadj >= 3 && !isCooled(nx, ny)) return true;
  }

  return false;
}

function analyzeCitadelSites(state, ownerId, distArr, bloomCool, bloomSafe, frontierFlags, unsupportedCount, W, H, rng) {
  const { grid, terrain } = state;

  const validSites = [];
  const reachBlockedSites = [];
  const coolBlockedSites = [];

  for (let y = 0; y < H - 1; y++) {
    for (let x = 0; x < W - 1; x++) {
      const coords = [
        [x, y],
        [x + 1, y],
        [x, y + 1],
        [x + 1, y + 1],
      ];
      const i0 = y * W + x;
      const i1 = i0 + 1;
      const i2 = i0 + W;
      const i3 = i2 + 1;

      let valid = true;
      let alreadyBuilt = 0;
      let ruinCount = 0;
      let pierCount = 0;
      let bloomedCount = 0;
      let fertileAdjScore = 0;
      let roadTouchingTiles = 0;
      let hasRoadAccess = false;
      let currentScoreOfBuilt = 0;

      for (let ci = 0; ci < 4; ci++) {
        const cx = coords[ci][0];
        const cy = coords[ci][1];
        if (terrain[cy][cx] === "water") {
          valid = false;
          break;
        }
        const cell = grid[cy][cx];
        if (cell) {
          if (cell.ownerId === ownerId) {
            if (cell.type === "build" && !cell.citadelId) {
              alreadyBuilt++;
              if (cell.stable) {
                currentScoreOfBuilt += cell.supported ? (cell.bloomed ? 2.75 : 2) : cell.isPier ? 1 : 0.5;
                if (cell.isPier) currentScoreOfBuilt += 1;
              }
            } else {
              valid = false;
              break;
            }
          } else if (cell.type === "ruins") {
            ruinCount++;
          } else if (cell.ownerId && cell.stable) {
            valid = false;
            break;
          } else if (cell.type === "hall" || cell.type === "star" || cell.type === "freetown" || cell.type === "bloom") {
            valid = false;
            break;
          }
        }

        let touchesRoad = false;
        let touchesWater = false;
        for (let k = 0; k < 4; k++) {
          const nx = cx + DIRS[k][0];
          const ny = cy + DIRS[k][1];
          if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
          const nidx = ny * W + nx;
          if (nidx === i0 || nidx === i1 || nidx === i2 || nidx === i3) continue;
          const nt = grid[ny][nx];
          if (terrain[ny][nx] === "water") touchesWater = true;
          if (nt?.ownerId === ownerId) {
            if (nt.citadelId) {
              valid = false;
              break;
            }
            if (nt.type === "road" || nt.type === "hall") {
              touchesRoad = true;
            }
          }
          if (terrain[ny][nx] === "fertile" && !nt) fertileAdjScore += 0.55;
        }
        if (!valid) break;
        if (touchesRoad) {
          hasRoadAccess = true;
          roadTouchingTiles++;
        }
        if (touchesWater) pierCount++;
        if (bloomCool[cy * W + cx]) bloomedCount++;
      }

      if (!valid || !hasRoadAccess || alreadyBuilt === 4) continue;

      const blockIdxSet = new Set([i0, i1, i2, i3]);
      const hotCoords = [];
      for (let ci = 0; ci < 4; ci++) {
        if (wouldBuildOverheatFlat(state, ownerId, coords[ci][0], coords[ci][1], bloomCool, W, H, blockIdxSet)) {
          hotCoords.push(coords[ci]);
        }
      }
      if (hotCoords.length > 0) {
        if (hotCoords.length <= 2) {
          coolBlockedSites.push({ coords, hotCoords, pierCount, alreadyBuilt });
        }
        continue;
      }

      const fusedDist = [999, 999, 999, 999];
      for (let ci = 0; ci < 4; ci++) {
        const cx = coords[ci][0];
        const cy = coords[ci][1];
        for (let k = 0; k < 4; k++) {
          const nx = cx + DIRS[k][0];
          const ny = cy + DIRS[k][1];
          if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
          const nidx = ny * W + nx;
          if (blockIdxSet.has(nidx)) continue;
          const nt = grid[ny][nx];
          if (nt?.ownerId === ownerId && nt.stable) {
            const pd = distArr[nidx];
            if (pd + 2 < fusedDist[ci]) fusedDist[ci] = pd + 2;
          }
        }
      }
      for (let iter = 0; iter < 2; iter++) {
        for (let ci = 0; ci < 4; ci++) {
          for (let cj = 0; cj < 4; cj++) {
            if (manhattan(coords[ci][0], coords[ci][1], coords[cj][0], coords[cj][1]) === 1) {
              if (fusedDist[cj] + 2 < fusedDist[ci]) fusedDist[ci] = fusedDist[cj] + 2;
            }
          }
        }
      }

      let allStableWhenFused = true;
      let allWithinBloomBoost = true;
      for (let ci = 0; ci < 4; ci++) {
        const cidx = coords[ci][1] * W + coords[ci][0];
        const flimit = BASE_REACH + (bloomSafe[cidx] ? 4 : 0) + 2;
        if (fusedDist[ci] > flimit) allStableWhenFused = false;
        if (fusedDist[ci] > BASE_REACH + 4 + 2) allWithinBloomBoost = false;
      }

      if (!allStableWhenFused) {
        if (allWithinBloomBoost) {
          reachBlockedSites.push({ coords, pierCount, roadTouchingTiles, ruinCount });
        }
        continue;
      }

      const buildableNow = [];
      let minTileReach = 999;
      for (let ci = 0; ci < 4; ci++) {
        const cx = coords[ci][0];
        const cy = coords[ci][1];
        const cidx = cy * W + cx;
        const cell = grid[cy][cx];
        if (cell?.ownerId === ownerId && cell.type === "build") continue;
        if (!frontierFlags[cidx]) continue;

        let minParentDist = 999;
        let touchesRoad = false;
        for (let k = 0; k < 4; k++) {
          const nx = cx + DIRS[k][0];
          const ny = cy + DIRS[k][1];
          if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
          const nt = grid[ny][nx];
          if (nt?.ownerId === ownerId && nt.stable) {
            const pd = distArr[ny * W + nx];
            if (pd < minParentDist) minParentDist = pd;
            if (nt.type === "road" || nt.type === "hall") touchesRoad = true;
          }
        }
        const newDist = minParentDist + 2;
        const willFuseNow = alreadyBuilt === 3;
        const baseLim = BASE_REACH + (bloomSafe[cidx] ? 4 : 0);
        let allowTempUnstable = false;
        if (alreadyBuilt === 2 && newDist <= baseLim + 2) {
          for (let cj = 0; cj < 4; cj++) {
            if (cj === ci) continue;
            const ox = coords[cj][0];
            const oy = coords[cj][1];
            if (grid[oy][ox]?.ownerId === ownerId) continue;
            if (frontierFlags[oy * W + ox]) allowTempUnstable = true;
          }
        }
        const effLim = willFuseNow || allowTempUnstable ? baseLim + 2 : baseLim;
        if (newDist > effLim) continue;
        if (!willFuseNow && !touchesRoad && unsupportedCount >= 3) continue;

        if (newDist < minTileReach) minTileReach = newDist;
        let isPier = false;
        for (let k = 0; k < 4; k++) {
          const nx = cx + DIRS[k][0];
          const ny = cy + DIRS[k][1];
          if (nx >= 0 && nx < W && ny >= 0 && ny < H && terrain[ny][nx] === "water") {
            isPier = true;
            break;
          }
        }
        buildableNow.push({
          x: cx,
          y: cy,
          touchesRoad,
          isRuin: cell?.type === "ruins",
          newDist,
          isPier,
          isBloomed: bloomCool[cidx] === 1,
          isTempUnstable: !willFuseNow && newDist > baseLim,
        });
      }

      if (buildableNow.length === 0) continue;

      buildableNow.sort((a, b) => {
        const sa =
          (a.isRuin ? 20 : 0) +
          (a.touchesRoad ? 12 : 0) +
          (a.isTempUnstable ? -8 : 0) +
          (a.isPier ? 2 : 0) +
          (a.isBloomed ? 1 : 0) -
          a.newDist * 0.5;
        const sb =
          (b.isRuin ? 20 : 0) +
          (b.touchesRoad ? 12 : 0) +
          (b.isTempUnstable ? -8 : 0) +
          (b.isPier ? 2 : 0) +
          (b.isBloomed ? 1 : 0) -
          b.newDist * 0.5;
        return sb - sa;
      });
      const nextTile = buildableNow[0];

      const chargesLeft = Math.max(0.5, 4 - alreadyBuilt - ruinCount);
      const totalPts = 16 + bloomedCount + pierCount + ruinCount * 3;
      const ptsPerCharge = totalPts / chargesLeft;
      const exactFuseJump = 16 + bloomedCount + pierCount - currentScoreOfBuilt + (nextTile.isRuin ? 3 : 0);
      const netGainToFinish = totalPts - currentScoreOfBuilt;

      validSites.push({
        x,
        y,
        coords,
        alreadyBuilt,
        movesLeft: 4 - alreadyBuilt,
        chargesLeft,
        totalPts,
        netGainToFinish,
        ptsPerCharge,
        bloomedCount,
        pierCount,
        roadTouchingTiles,
        fertileAdjScore,
        ruinCount,
        minTileReach,
        nextTile,
        willFuseNow: alreadyBuilt === 3,
        immediateDelta:
          alreadyBuilt === 3
            ? exactFuseJump
            : (nextTile.touchesRoad ? (nextTile.isBloomed ? 2.75 : 2) : 0.5) +
              (nextTile.isPier ? 1 : 0) +
              (nextTile.isRuin ? 3 : 0),
      });
    }
  }

  let bestPlan = null;
  let bestPlanScore = -1e9;
  for (let i = 0; i < validSites.length; i++) {
    const s = validSites[i];
    let compatBonus = 0;
    if (s.alreadyBuilt === 0 && validSites.length > 1) {
      let compatCount = 0;
      for (let j = 0; j < validSites.length; j++) {
        if (i === j) continue;
        const o = validSites[j];
        const dx = Math.abs(s.x - o.x);
        const dy = Math.abs(s.y - o.y);
        if (dx >= 3 || dy >= 3 || (dx === 2 && dy === 2)) {
          compatCount++;
        }
      }
      compatBonus = Math.min(compatCount, 6) * 0.5;
    }

    const planScore =
      s.ptsPerCharge * 3.4 +
      (s.alreadyBuilt === 3 ? 34 : s.alreadyBuilt === 2 ? 15 : s.alreadyBuilt === 1 ? 7 : 0) +
      s.bloomedCount * 1.8 +
      s.pierCount * 2.2 +
      s.roadTouchingTiles * 1.3 +
      Math.min(s.fertileAdjScore, 3.2) +
      s.ruinCount * 2.6 +
      compatBonus -
      s.minTileReach * 0.25 +
      rng() * 0.03;

    if (planScore > bestPlanScore) {
      bestPlanScore = planScore;
      bestPlan = {
        ...s,
        move: { type: "place", x: s.nextTile.x, y: s.nextTile.y, tool: "build" },
        planScore,
      };
    }
  }

  return { bestPlan, validSites, reachBlockedSites, coolBlockedSites };
}

function findBestBloom(state, ownerId, frontier, bloomCool, bloomSafe, validSites, reachBlockedSites, coolBlockedSites, W, H, rng) {
  const { grid } = state;
  let best = null;
  let bestVal = -1e9;

  for (const f of frontier) {
    if (f.terr === "water") continue;
    const isFertile = f.terr === "fertile";
    const coolR = isFertile ? 2 : 1;
    const reachR = isFertile ? 3 : 2;

    let adjOwnBuildOrHall = false;
    let adjRoadCount = 0;
    for (let k = 0; k < 4; k++) {
      const nx = f.x + DIRS[k][0];
      const ny = f.y + DIRS[k][1];
      if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
      const nt = grid[ny][nx];
      if (nt?.ownerId === ownerId) {
        if (nt.type === "build" || nt.type === "hall") adjOwnBuildOrHall = true;
        else if (nt.type === "road") adjRoadCount++;
      }
    }

    let directPts = adjOwnBuildOrHall ? (isFertile ? 3 : 2) : 0.5;
    if (f.cell?.type === "ruins") directPts += 3;

    let newlyBloomedPts = 0;
    let coolsOverdense = 0;

    const y0 = Math.max(0, f.y - reachR);
    const y1 = Math.min(H - 1, f.y + reachR);
    for (let ny = y0; ny <= y1; ny++) {
      const dy = Math.abs(ny - f.y);
      const rem = reachR - dy;
      const x0 = Math.max(0, f.x - rem);
      const x1 = Math.min(W - 1, f.x + rem);
      const base = ny * W;
      for (let nx = x0; nx <= x1; nx++) {
        if (nx === f.x && ny === f.y) continue;
        const md = dy + Math.abs(nx - f.x);
        const nidx = base + nx;
        const nt = grid[ny][nx];

        if (md <= coolR && !bloomCool[nidx]) {
          if (nt?.ownerId === ownerId && nt.type === "build") {
            if (nt.citadelId) newlyBloomedPts += 1.0;
            else if (nt.supported) newlyBloomedPts += 0.75;
            if (nt.overdense) coolsOverdense += 1;
          }
        }
      }
    }

    let futureCitCoolPts = 0;
    let blocksBestSite = false;
    for (let si = 0; si < Math.min(validSites.length, 6); si++) {
      const site = validSites[si];
      let overlaps = false;
      let newlyCovered = 0;
      for (const [cx, cy] of site.coords) {
        if (cx === f.x && cy === f.y) {
          overlaps = true;
          break;
        }
        if (!bloomCool[cy * W + cx] && manhattan(cx, cy, f.x, f.y) <= coolR) {
          const existing = grid[cy][cx];
          if (!(existing?.ownerId === ownerId && existing.type === "build")) {
            newlyCovered++;
          }
        }
      }
      if (overlaps) {
        if (site.alreadyBuilt >= 1) blocksBestSite = true;
      } else if (newlyCovered > 0) {
        futureCitCoolPts = Math.max(futureCitCoolPts, newlyCovered * (site.alreadyBuilt >= 1 ? 0.75 : 0.45));
      }
    }

    let unlockedCitadelSites = 0;
    let unlockedCoolBonus = 0;
    let unlockedHighValue = 0;
    for (const site of reachBlockedSites) {
      let overlaps = false;
      let allCovered = true;
      let cooledInSite = 0;
      for (const [cx, cy] of site.coords) {
        if (cx === f.x && cy === f.y) {
          overlaps = true;
          break;
        }
        const md = manhattan(cx, cy, f.x, f.y);
        if (!bloomSafe[cy * W + cx] && md > reachR) {
          allCovered = false;
          break;
        }
        if (md <= coolR) cooledInSite++;
      }
      if (!overlaps && allCovered) {
        unlockedCitadelSites++;
        unlockedCoolBonus += cooledInSite;
        if (site.pierCount > 0 || site.ruinCount > 0) unlockedHighValue++;
      }
    }

    for (const site of coolBlockedSites) {
      let overlaps = false;
      for (const [cx, cy] of site.coords) {
        if (cx === f.x && cy === f.y) {
          overlaps = true;
          break;
        }
      }
      if (overlaps) continue;
      let coolsAllHot = true;
      for (const [hx, hy] of site.hotCoords) {
        if (manhattan(hx, hy, f.x, f.y) > coolR) {
          coolsAllHot = false;
          break;
        }
      }
      if (coolsAllHot) {
        unlockedCitadelSites++;
        unlockedCoolBonus += 2;
        if (site.pierCount > 0) unlockedHighValue++;
      }
    }

    const totalImmediate = directPts + newlyBloomedPts;
    const unlockBonus =
      Math.min(unlockedCitadelSites, 3) * 3.0 +
      Math.min(unlockedHighValue, 2) * 1.4 +
      Math.min(unlockedCoolBonus, 6) * 0.45;
    const fertileProactive = isFertile && (adjOwnBuildOrHall || adjRoadCount > 0) ? 1.2 : 0;
    const strategicScore = totalImmediate + unlockBonus + futureCitCoolPts + fertileProactive - (blocksBestSite ? 2.5 : 0);
    const totalScore = strategicScore + coolsOverdense * 15 + rng() * 0.02;

    if (totalScore > bestVal) {
      bestVal = totalScore;
      best = {
        move: { type: "place", x: f.x, y: f.y, tool: "bloom" },
        immediatePts: totalImmediate,
        strategicScore,
        unlockedCitadelSites,
        unlockedHighValue,
        coolsOverdense,
        isRuin: f.cell?.type === "ruins",
        isFertile,
        score: totalScore,
      };
    }
  }
  return best;
}

function findBestAvenueRoad(state, ownerId, frontier, distArr, bloomSafe, W, H, rng) {
  const { grid, terrain } = state;
  let best = null;
  let bestScore = -1e9;

  for (const f of frontier) {
    let minParentDist = 999;
    let adjRoads = 0;
    let adjCits = 0;
    for (let k = 0; k < 4; k++) {
      const nx = f.x + DIRS[k][0];
      const ny = f.y + DIRS[k][1];
      if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
      const nt = grid[ny][nx];
      if (nt?.ownerId === ownerId && nt.stable) {
        const pd = distArr[ny * W + nx];
        if (pd < minParentDist) minParentDist = pd;
        if (nt.type === "road" || nt.type === "hall") adjRoads++;
        if (nt.citadelId) adjCits++;
      }
    }
    const newDist = minParentDist + 1;
    const fidx = f.y * W + f.x;
    const limit = ROAD_REACH_LIMIT + (bloomSafe[fidx] ? 4 : 0);
    if (newDist > limit) continue;

    let unlockedCitadels = 0;
    if (newDist <= 5 || (bloomSafe[fidx] && newDist <= 8)) {
      const by0 = Math.max(0, f.y - 2);
      const by1 = Math.min(H - 2, f.y + 1);
      const bx0 = Math.max(0, f.x - 2);
      const bx1 = Math.min(W - 2, f.x + 1);
      for (let by = by0; by <= by1; by++) {
        for (let bx = bx0; bx <= bx1; bx++) {
          let containsF = false;
          let adjToF = false;
          let clean = true;
          let alreadyHasRoad = false;
          for (let dy = 0; dy <= 1 && clean; dy++) {
            for (let dx = 0; dx <= 1 && clean; dx++) {
              const cx = bx + dx;
              const cy = by + dy;
              if (cx === f.x && cy === f.y) {
                containsF = true;
                clean = false;
                break;
              }
              if (manhattan(cx, cy, f.x, f.y) === 1) adjToF = true;
              if (terrain[cy][cx] === "water") {
                clean = false;
                break;
              }
              const c = grid[cy][cx];
              if (c && !(c.type === "ruins" || (c.ownerId === ownerId && c.type === "build" && !c.citadelId))) {
                clean = false;
                break;
              }
              for (let k = 0; k < 4; k++) {
                const nnx = cx + DIRS[k][0];
                const nny = cy + DIRS[k][1];
                if (nnx < 0 || nnx >= W || nny < 0 || nny >= H) continue;
                const nt = grid[nny][nnx];
                if (nt?.ownerId === ownerId && nt.citadelId) {
                  clean = false;
                  break;
                }
                if (nt?.ownerId === ownerId && (nt.type === "road" || nt.type === "hall")) alreadyHasRoad = true;
              }
            }
          }
          if (!containsF && adjToF && clean && !alreadyHasRoad) unlockedCitadels++;
        }
      }
    }

    const isWater = f.terr === "water";
    const isRuin = f.cell?.type === "ruins";
    const centerDist = Math.abs(f.x - W / 2) + Math.abs(f.y - H / 2);

    const sc =
      unlockedCitadels * 5.2 +
      (isWater ? 2.8 : 0) +
      (isRuin ? 8.0 : 0) +
      (adjRoads === 1 ? 1.5 : adjRoads >= 3 ? -2.0 : 0) +
      (adjCits > 0 ? 1.0 : 0) -
      newDist * 0.45 -
      centerDist * 0.15 +
      rng() * 0.04;

    if (sc > bestScore) {
      bestScore = sc;
      best = {
        move: { type: "place", x: f.x, y: f.y, tool: "road" },
        unlockedCitadels,
        isWater,
        score: sc,
      };
    }
  }
  return best;
}

function evaluateSeverSafety(state, ownerId, hall, myTiles, bloomSafe, rt, W, H) {
  const { grid } = state;
  const skipIdx = rt.y * W + rt.x;

  const checkedCits = new Set();
  for (let k = 0; k < 4; k++) {
    const nx = rt.x + DIRS[k][0];
    const ny = rt.y + DIRS[k][1];
    if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
    const nt = grid[ny][nx];
    if (nt?.ownerId === ownerId && nt.citadelId && !checkedCits.has(nt.citadelId)) {
      checkedCits.add(nt.citadelId);
      let hasOtherRoad = false;
      for (const ct of myTiles) {
        if (ct.citadelId !== nt.citadelId) continue;
        for (let j = 0; j < 4; j++) {
          const rx = ct.x + DIRS[j][0];
          const ry = ct.y + DIRS[j][1];
          if (rx < 0 || rx >= W || ry < 0 || ry >= H) continue;
          if (rx === rt.x && ry === rt.y) continue;
          const adj = grid[ry][rx];
          if (adj?.ownerId === ownerId && (adj.type === "road" || adj.type === "hall")) {
            hasOtherRoad = true;
            break;
          }
        }
        if (hasOtherRoad) break;
      }
      if (!hasOtherRoad) return { safe: false, lostPts: 99 };
    }
  }

  const newDist = computeReachDistFlat(state, ownerId, hall, myTiles, W, H, skipIdx);
  let lostPts = state.terrain[rt.y][rt.x] === "water" ? 2 : 0.5;
  for (const t of myTiles) {
    if (t === rt || !t.stable || t.type === "hall" || t.type === "bloom") continue;
    const tidx = t.y * W + t.x;
    const d = newDist[tidx];
    const lim = (t.type === "road" ? ROAD_REACH_LIMIT : BASE_REACH) + (bloomSafe[tidx] ? 4 : 0) + (t.citadelId ? 2 : 0);
    if (d > lim) {
      lostPts += t.citadelId ? 5 : t.type === "build" ? 2.5 : 0.5;
    }
  }
  return { safe: lostPts <= 4.0, lostPts };
}

export default {
  name: "ApexSovereign",
  chooseMove(state, agent, rng, api) {
    const W = api.GRID_W;
    const H = api.GRID_H;
    const { grid, terrain } = state;
    const myId = agent.id;
    const { hall, myTiles } = api.getMyHallAndTiles(state, myId);

    if (!hall) {
      return pickOptimalHall(state, rng, api);
    }

    const frontier = api.getFrontier(state, myId, myTiles);
    if (frontier.length === 0) return null;
    const frontierFlags = new Uint8Array(W * H);
    for (const f of frontier) frontierFlags[f.y * W + f.x] = 1;

    const { bloomCool, bloomSafe } = computeBloomZonesFlat(state, myId, W, H);
    const distArr = computeReachDistFlat(state, myId, hall, myTiles, W, H);
    const myStats = state.leaderboard.find((b) => b.id === myId) || {
      score: 0,
      tradeLinks: 0,
      citadels: 0,
      tiles: 0,
      unsupportedBuilds: 0,
    };
    const myScore = myStats.score || 0;
    const myBuilder = state.builders[myId];
    // NOTE: state.builders[myId].charges may be 1 behind real charges mid-tick until applyPlaceAction runs syncCharges!
    // NEVER return null just because stale myCharges === 0!
    const myCharges = myBuilder?.charges ?? 1;
    const myRechargeMs = myBuilder?.rechargeMs ?? 1550;
    const unsupportedCount = myStats.unsupportedBuilds || 0;
    const tick = state.tick || 0;

    // Identify linked owners & our border roads touching each enemy
    const linkedOwners = new Set();
    const linkRoadsByOwner = new Map();
    const hallLinkedOwners = new Set();
    for (const t of myTiles) {
      if (!t.stable || (t.type !== "road" && t.type !== "hall")) continue;
      for (let k = 0; k < 4; k++) {
        const nx = t.x + DIRS[k][0];
        const ny = t.y + DIRS[k][1];
        if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
        const nt = grid[ny][nx];
        if (nt?.ownerId && nt.ownerId !== myId && nt.stable && (nt.type === "road" || nt.type === "hall")) {
          linkedOwners.add(nt.ownerId);
          if (t.type === "hall") {
            hallLinkedOwners.add(nt.ownerId);
          } else {
            if (!linkRoadsByOwner.has(nt.ownerId)) linkRoadsByOwner.set(nt.ownerId, []);
            const arr = linkRoadsByOwner.get(nt.ownerId);
            if (!arr.includes(t)) arr.push(t);
          }
        }
      }
    }

    const exactMyRawScore = computeExactRawScore(state, myId, myTiles, linkedOwners.size, W, H);

    // Analyze opponents + exact enemy road-BFS + burst threat
    const enemyStats = new Map();
    for (const lb of state.leaderboard) {
      if (lb.id !== myId) {
        const eb = state.builders[lb.id];
        enemyStats.set(lb.id, {
          id: lb.id,
          score: lb.score || 0,
          citadels: lb.citadels || 0,
          tiles: lb.tiles || 0,
          tradeLinks: lb.tradeLinks || 0,
          charges: eb?.charges ?? 2,
          rechargeMs: eb?.rechargeMs ?? 1550,
          roads: 0,
          builds: 0,
          hall: null,
          minRoadDistToMyHall: 999,
          minRoadDistToMyRoad: 999,
          hallDistToMyHall: 999,
          walkingTowardUs: false,
          isStarChaser: false,
          isRoadRacer: false,
          hasReadyCitadel: false,
          roadBFS: null,
        });
      }
    }
    const myRoadCoords = [];
    for (const t of myTiles) {
      if (t.stable && (t.type === "road" || t.type === "hall")) myRoadCoords.push([t.x, t.y]);
    }
    for (let y = 0; y < H; y++) {
      const row = grid[y];
      for (let x = 0; x < W; x++) {
        const t = row[x];
        if (!t || !t.ownerId || t.ownerId === myId) continue;
        const es = enemyStats.get(t.ownerId);
        if (!es) continue;
        if (t.type === "road") {
          es.roads++;
          const d = manhattan(x, y, hall.x, hall.y);
          if (d < es.minRoadDistToMyHall) es.minRoadDistToMyHall = d;
          for (let ri = 0; ri < myRoadCoords.length; ri++) {
            const dr = manhattan(x, y, myRoadCoords[ri][0], myRoadCoords[ri][1]);
            if (dr < es.minRoadDistToMyRoad) es.minRoadDistToMyRoad = dr;
          }
        } else if (t.type === "build") {
          es.builds++;
        } else if (t.type === "hall") {
          es.hall = { x, y };
          es.hallDistToMyHall = manhattan(x, y, hall.x, hall.y);
        }
      }
    }
    for (const es of enemyStats.values()) {
      es.isRoadRacer = es.roads >= 3 && es.roads >= es.builds * 0.65;
      es.isStarChaser = es.roads >= 2 && es.roads >= es.builds * 0.36;
      // Strict march detection: only true when opponent is actively spending most charges on roads toward us!
      es.walkingTowardUs =
        es.roads >= 3 &&
        es.roads >= es.builds * 0.85 &&
        es.minRoadDistToMyHall <= es.hallDistToMyHall - 2;
      es.roadBFS = computeEnemyRoadStepsFlat(state, es.id, W, H, 12);
      if (es.score >= 138) {
        es.hasReadyCitadel = enemyHasReadyCitadel(state, es.id, W, H);
      }
    }

    const enemiesArr = [...enemyStats.values()].sort((a, b) => b.score - a.score);
    const topEnemy = enemiesArr[0] || null;
    const secondEnemy = enemiesArr[1] || null;

    const getEnemyRaceSteps = (tx, ty) => {
      let chaserMin = 999;
      let anyMin = 999;
      let topRivalSteps = 999;
      for (const es of enemyStats.values()) {
        const d = getMinAdjFromArr(es.roadBFS, tx, ty, W, H);
        if (d < anyMin) anyMin = d;
        if (topEnemy && es.id === topEnemy.id) topRivalSteps = d;
        if ((es.isStarChaser || d <= 1) && d < chaserMin) chaserMin = d;
      }
      return { activeThreatSteps: chaserMin, anyRoadSteps: anyMin, topRivalSteps };
    };

    const pendingIdx = state.pendingStar ? state.pendingStar.y * W + state.pendingStar.x : -1;
    const raceBFS = computeRoadBFSFlat(state, myId, distArr, bloomSafe, W, H, pendingIdx, 0.94);
    const tradeBFS =
      linkedOwners.size < enemyStats.size
        ? computeRoadBFSFlat(state, myId, distArr, bloomSafe, W, H, pendingIdx, 0.82)
        : raceBFS;

    const starGoals = [];
    const freeTownGoals = [];
    const tradeTargetsByOwner = new Map();
    let activeStarsCount = 0;

    for (let y = 0; y < H; y++) {
      const row = grid[y];
      for (let x = 0; x < W; x++) {
        const t = row[x];
        if (!t) continue;
        if (t.type === "star") {
          activeStarsCount++;
          const app = getBestApproachFlat(raceBFS, x, y, W, H);
          if (app) {
            const threat = getEnemyRaceSteps(x, y);
            starGoals.push({ x, y, pending: false, ...app, ...threat });
          }
        } else if (t.type === "freetown") {
          const isOwnSecession = t.prevOwnerId === myId;
          const app = getBestApproachFlat(raceBFS, x, y, W, H);
          if (app) {
            const threat = getEnemyRaceSteps(x, y);
            freeTownGoals.push({ x, y, isOwnSecession, ...app, ...threat });
          }
        } else if (
          t.ownerId &&
          t.ownerId !== myId &&
          t.stable &&
          (t.type === "road" || t.type === "hall") &&
          !linkedOwners.has(t.ownerId)
        ) {
          const app = getBestApproachFlat(tradeBFS, x, y, W, H);
          if (app && app.firstStep) {
            // Strongly prefer touching rival Hall or Citadel-adjacent road so rival CANNOT sever our link!
            let anchorBonus = t.type === "hall" ? 0.75 : 0;
            if (anchorBonus === 0) {
              for (let k = 0; k < 4; k++) {
                const nx = x + DIRS[k][0];
                const ny = y + DIRS[k][1];
                if (nx >= 0 && nx < W && ny >= 0 && ny < H && grid[ny][nx]?.ownerId === t.ownerId && grid[ny][nx]?.citadelId) {
                  anchorBonus = 0.45;
                  break;
                }
              }
            }
            const effCost = app.cost - anchorBonus;
            const prev = tradeTargetsByOwner.get(t.ownerId);
            if (!prev || effCost < prev.effCost) {
              const es = enemyStats.get(t.ownerId);
              tradeTargetsByOwner.set(t.ownerId, {
                ownerId: t.ownerId,
                x,
                y,
                effCost,
                enemyScore: es?.score || 0,
                enemyCitadels: es?.citadels || 0,
                walkingTowardUs: Boolean(es?.walkingTowardUs),
                isRoadRacer: Boolean(es?.isRoadRacer),
                ...app,
              });
            }
          }
        }
      }
    }

    if (state.pendingStar) {
      const { x, y, ticksLeft } = state.pendingStar;
      const app = getBestApproachFlat(raceBFS, x, y, W, H);
      if (app) {
        const threat = getEnemyRaceSteps(x, y);
        starGoals.push({ x, y, pending: true, ticksLeft, ...app, ...threat });
      }
    }

    const { bestPlan: bestCitadel, validSites, reachBlockedSites, coolBlockedSites } = analyzeCitadelSites(
      state,
      myId,
      distArr,
      bloomCool,
      bloomSafe,
      frontierFlags,
      unsupportedCount,
      W,
      H,
      rng
    );
    const bestBloom = findBestBloom(
      state,
      myId,
      frontier,
      bloomCool,
      bloomSafe,
      validSites,
      reachBlockedSites,
      coolBlockedSites,
      W,
      H,
      rng
    );

    // =========================================================================
    // PRIORITY 0: EXACT INSTANT CROWN WIN (NEVER gated on stale myCharges!)
    // =========================================================================
    if (exactMyRawScore >= 134) {
      for (const s of starGoals) {
        if (!s.pending && s.steps <= 1 && s.firstStep) {
          const isRuin = grid[s.firstStep.y][s.firstStep.x]?.type === "ruins";
          const roadPts = terrain[s.firstStep.y][s.firstStep.x] === "water" ? 2 : 0.5;
          if (Math.round(exactMyRawScore + 20 + roadPts + (isRuin ? 3 : 0)) >= WIN_SCORE) {
            return { type: "place", x: s.firstStep.x, y: s.firstStep.y, tool: "road" };
          }
        }
      }
      for (const f of freeTownGoals) {
        if (!f.isOwnSecession && f.steps <= 1 && f.firstStep) {
          const isRuin = grid[f.firstStep.y][f.firstStep.x]?.type === "ruins";
          const roadPts = terrain[f.firstStep.y][f.firstStep.x] === "water" ? 2 : 0.5;
          if (Math.round(exactMyRawScore + 15 + roadPts + (isRuin ? 3 : 0)) >= WIN_SCORE) {
            return { type: "place", x: f.firstStep.x, y: f.firstStep.y, tool: "road" };
          }
        }
      }
      for (const tr of tradeTargetsByOwner.values()) {
        if (tr.steps <= 1 && tr.firstStep) {
          const isRuin = grid[tr.firstStep.y][tr.firstStep.x]?.type === "ruins";
          const roadPts = terrain[tr.firstStep.y][tr.firstStep.x] === "water" ? 2 : 0.5;
          const myNew = Math.round(exactMyRawScore + 15 + roadPts + (isRuin ? 3 : 0));
          const enemyNew = tr.enemyScore + 15;
          const beatsEnemy = myNew > enemyNew || (myNew === enemyNew && myStats.citadels > tr.enemyCitadels);
          if (myNew >= WIN_SCORE && beatsEnemy) {
            return { type: "place", x: tr.firstStep.x, y: tr.firstStep.y, tool: "road" };
          }
        }
      }
      if (bestCitadel && bestCitadel.willFuseNow && Math.round(exactMyRawScore + bestCitadel.immediateDelta) >= WIN_SCORE) {
        return bestCitadel.move;
      }
      if (bestBloom && Math.round(exactMyRawScore + bestBloom.immediatePts) >= WIN_SCORE) {
        return bestBloom.move;
      }
      if (exactMyRawScore >= 153) {
        for (const f of frontier) {
          const fidx = f.y * W + f.x;
          const ruinB = f.cell?.type === "ruins" ? 3 : 0;
          let minParentDist = 999;
          let touchesRoad = false;
          let isPier = false;
          for (let k = 0; k < 4; k++) {
            const nx = f.x + DIRS[k][0];
            const ny = f.y + DIRS[k][1];
            if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
            if (terrain[ny][nx] === "water") isPier = true;
            const nt = grid[ny][nx];
            if (nt?.ownerId === myId && nt.stable) {
              const pd = distArr[ny * W + nx];
              if (pd < minParentDist) minParentDist = pd;
              if (nt.type === "road" || nt.type === "hall") touchesRoad = true;
            }
          }
          if (f.terr === "water") {
            const rLim = ROAD_REACH_LIMIT + (bloomSafe[fidx] ? 4 : 0);
            if (minParentDist + 1 <= rLim && Math.round(exactMyRawScore + 2 + ruinB) >= WIN_SCORE) {
              return { type: "place", x: f.x, y: f.y, tool: "road" };
            }
          } else {
            const bLim = BASE_REACH + (bloomSafe[fidx] ? 4 : 0);
            if (minParentDist + 2 <= bLim) {
              const isB = bloomCool[fidx] === 1;
              const gain = (touchesRoad ? (isB ? 2.75 : 2) : isPier ? 1 : 0.5) + (isPier ? 1 : 0) + ruinB;
              if (Math.round(exactMyRawScore + gain) >= WIN_SCORE) {
                return { type: "place", x: f.x, y: f.y, tool: "build" };
              }
            }
            const rLim = ROAD_REACH_LIMIT + (bloomSafe[fidx] ? 4 : 0);
            if (minParentDist + 1 <= rLim && Math.round(exactMyRawScore + 0.5 + ruinB) >= WIN_SCORE) {
              return { type: "place", x: f.x, y: f.y, tool: "road" };
            }
          }
        }
      }
    }

    // =========================================================================
    // PRIORITY 0.5: SURGICAL 0-CHARGE ANTI-CROWN TRADE-LINK BETRAYAL CUT
    // Triggers ONLY when linked rival is literally 1 move/tick from winning!
    // =========================================================================
    if (topEnemy && linkedOwners.has(topEnemy.id) && !hallLinkedOwners.has(topEnemy.id)) {
      const pulseLethal = tick % 6 === 5 && topEnemy.score + 3 * topEnemy.tradeLinks >= WIN_SCORE;
      let objectiveLethal = false;
      if (state.pendingStar && state.pendingStar.ticksLeft <= 1 && topEnemy.score + 20 >= WIN_SCORE) {
        const sd = getMinAdjFromArr(topEnemy.roadBFS, state.pendingStar.x, state.pendingStar.y, W, H);
        const mySd = getMinAdjFromArr(raceBFS.stepsArr, state.pendingStar.x, state.pendingStar.y, W, H);
        if (sd <= 1 && mySd > 0) objectiveLethal = true;
      }
      if (!objectiveLethal && topEnemy.score >= 140) {
        for (const s of starGoals) {
          if (!s.pending && getMinAdjFromArr(topEnemy.roadBFS, s.x, s.y, W, H) <= 1 && s.steps > 1) {
            objectiveLethal = true;
            break;
          }
        }
      }
      if (!objectiveLethal && topEnemy.score >= 145) {
        for (const f of freeTownGoals) {
          if (getMinAdjFromArr(topEnemy.roadBFS, f.x, f.y, W, H) <= 1 && f.steps > 1) {
            objectiveLethal = true;
            break;
          }
        }
      }
      const readyCitLethal = topEnemy.hasReadyCitadel && topEnemy.score >= 145 && topEnemy.score > myScore;
      const safeVsSecond = !secondEnemy || secondEnemy.score < 138 || topEnemy.score >= secondEnemy.score + 8;
      const crownImminent =
        (safeVsSecond && topEnemy.score >= 149 && topEnemy.score > myScore) ||
        (topEnemy.score >= 155 && topEnemy.score >= myScore);

      if (pulseLethal || objectiveLethal || readyCitLethal || crownImminent) {
        const lroads = linkRoadsByOwner.get(topEnemy.id);
        if (lroads && lroads.length >= 1 && lroads.length <= 3) {
          let bestCut = null;
          let bestCutLoss = 99;
          for (const lr of lroads) {
            const { safe, lostPts } = evaluateSeverSafety(state, myId, hall, myTiles, bloomSafe, lr, W, H);
            if (safe && lostPts < bestCutLoss) {
              bestCutLoss = lostPts;
              bestCut = lr;
            }
          }
          if (bestCut) {
            return { type: "place", x: bestCut.x, y: bestCut.y, tool: "demolish" };
          }
        }
      }
    }

    // =========================================================================
    // PRIORITY 1: INSTANT 1-STEP STAR OR FREE TOWN CAPTURE
    // =========================================================================
    for (const s of starGoals) {
      if (!s.pending && s.steps <= 1 && s.firstStep) {
        return { type: "place", x: s.firstStep.x, y: s.firstStep.y, tool: "road" };
      }
    }
    for (const f of freeTownGoals) {
      if (!f.isOwnSecession && f.steps <= 1 && f.firstStep) {
        return { type: "place", x: f.firstStep.x, y: f.firstStep.y, tool: "road" };
      }
    }

    // =========================================================================
    // PRIORITY 2: EMERGENCY OVERHEAT COOLING
    // =========================================================================
    const hotTile = myTiles.find((t) => t.overdense);
    if (hotTile) {
      if (bestBloom && bestBloom.coolsOverdense > 0) {
        return bestBloom.move;
      }
      if (hotTile.heat >= 2 && !hotTile.citadelId) {
        return { type: "place", x: hotTile.x, y: hotTile.y, tool: "demolish" };
      }
    }

    // =========================================================================
    // PRIORITY 3: OPTIMAL 0-CHARGE ADJACENT RUINS SALVAGE
    // =========================================================================
    const adjRuins = frontier.filter((f) => f.cell?.type === "ruins");
    if (adjRuins.length > 0) {
      if (bestCitadel && grid[bestCitadel.move.y][bestCitadel.move.x]?.type === "ruins") {
        return bestCitadel.move;
      }
      let bestRuinMove = null;
      let bestRuinVal = -1e9;
      for (const r of adjRuins) {
        if (r.terr === "water") {
          if (5.5 > bestRuinVal) {
            bestRuinVal = 5.5;
            bestRuinMove = { type: "place", x: r.x, y: r.y, tool: "road" };
          }
          continue;
        }
        let adjBuild = false;
        let adjRoad = false;
        let adjRuin = false;
        for (let k = 0; k < 4; k++) {
          const nx = r.x + DIRS[k][0];
          const ny = r.y + DIRS[k][1];
          if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
          const nt = grid[ny][nx];
          if (nt?.ownerId === myId) {
            if (nt.type === "build" || nt.type === "hall") adjBuild = true;
            if (nt.type === "road" || nt.type === "hall") adjRoad = true;
          } else if (nt?.type === "ruins") {
            adjRuin = true;
          }
        }
        const bloomVal = 3 + (adjBuild ? (r.terr === "fertile" ? 3 : 2) : 0.5) + (adjRuin ? 1.5 : 0);
        if (bloomVal > bestRuinVal) {
          bestRuinVal = bloomVal;
          bestRuinMove = { type: "place", x: r.x, y: r.y, tool: "bloom" };
        }
        const ridx = r.y * W + r.x;
        if (adjRoad && !wouldBuildOverheatFlat(state, myId, r.x, r.y, bloomCool, W, H)) {
          let minP = 999;
          for (let k = 0; k < 4; k++) {
            const nx = r.x + DIRS[k][0];
            const ny = r.y + DIRS[k][1];
            if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
            if (grid[ny][nx]?.ownerId === myId && grid[ny][nx].stable) {
              const pd = distArr[ny * W + nx];
              if (pd < minP) minP = pd;
            }
          }
          if (minP + 2 <= BASE_REACH + (bloomSafe[ridx] ? 4 : 0)) {
            const bVal = 3 + (bloomCool[ridx] ? 2.75 : 2.0);
            if (bVal > bestRuinVal) {
              bestRuinVal = bVal;
              bestRuinMove = { type: "place", x: r.x, y: r.y, tool: "build" };
            }
          }
        }
      }
      if (bestBloom && bestBloom.isRuin && bestBloom.immediatePts >= bestRuinVal) {
        return bestBloom.move;
      }
      if (bestRuinMove) return bestRuinMove;
    }

    // =========================================================================
    // PRIORITY 3.5: FAST ENDGAME CROWN CLOSE-OUT
    // =========================================================================
    const ptsNeeded = WIN_SCORE - exactMyRawScore;
    if (bestCitadel && bestCitadel.movesLeft <= 3 && bestCitadel.netGainToFinish >= ptsNeeded) {
      return bestCitadel.move;
    }
    if (ptsNeeded <= 13) {
      for (const s of starGoals) {
        if (!s.pending && s.steps <= 2 && s.firstStep && s.steps <= s.activeThreatSteps) {
          return { type: "place", x: s.firstStep.x, y: s.firstStep.y, tool: "road" };
        }
      }
      for (const f of freeTownGoals) {
        if (!f.isOwnSecession && f.steps <= 2 && f.firstStep && f.steps <= f.activeThreatSteps) {
          return { type: "place", x: f.firstStep.x, y: f.firstStep.y, tool: "road" };
        }
      }
      for (const tr of tradeTargetsByOwner.values()) {
        if (tr.steps <= 2 && tr.firstStep && exactMyRawScore > tr.enemyScore) {
          return { type: "place", x: tr.firstStep.x, y: tr.firstStep.y, tool: "road" };
        }
      }
      if (bestCitadel && bestCitadel.willFuseNow) {
        return bestCitadel.move;
      }
      if (bestBloom && bestBloom.immediatePts >= 4.0 && (!bestCitadel || bestCitadel.alreadyBuilt === 0)) {
        return bestBloom.move;
      }
      if (bestBloom && bestBloom.immediatePts >= 3.0 && ptsNeeded <= 6) {
        return bestBloom.move;
      }
    }

    // =========================================================================
    // PRIORITY 4: CHARGE/TICK-EXACT STAR & PENDING STAR RACING + ANTI-SPLIT BLOCKING
    // =========================================================================
    starGoals.sort((a, b) => a.cost - b.cost);
    for (const s of starGoals) {
      if (s.pending && s.steps === 0) {
        if (s.activeThreatSteps <= s.ticksLeft * 2 + 2) {
          let bestBlock = null;
          let bestBlockScore = -1e9;
          for (let k = 0; k < 4; k++) {
            const nx = s.x + DIRS[k][0];
            const ny = s.y + DIRS[k][1];
            if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
            const nidx = ny * W + nx;
            if (!frontierFlags[nidx]) continue;
            if (raceBFS.stepsArr[nidx] > 1) continue;
            const e = getEnemyRaceSteps(nx, ny);
            if (e.activeThreatSteps <= s.ticksLeft * 2 + 2) {
              const sc = 12 - e.activeThreatSteps + (terrain[ny][nx] === "water" ? 1 : 0);
              if (sc > bestBlockScore) {
                bestBlockScore = sc;
                bestBlock = { type: "place", x: nx, y: ny, tool: "road" };
              }
            }
          }
          if (bestBlock) return bestBlock;
        }
        continue;
      }
      if (!s.firstStep) continue;

      if (s.pending) {
        const estCharges = Math.min(5, myCharges + 1);
        const maxMovesBeforeLand = Math.min(
          s.ticksLeft * 3,
          estCharges + Math.floor((s.ticksLeft * 1500) / myRechargeMs)
        );
        if (
          bestCitadel &&
          bestCitadel.willFuseNow &&
          s.steps + 1 <= maxMovesBeforeLand &&
          s.steps + 1 < s.activeThreatSteps
        ) {
          return bestCitadel.move;
        }
        const canReachBeforeLand = s.steps <= maxMovesBeforeLand;
        let enemyCanBeatUs = false;
        for (const es of enemyStats.values()) {
          if (!es.isStarChaser) continue;
          const ed = getMinAdjFromArr(es.roadBFS, s.x, s.y, W, H);
          const enemyCap = Math.min(s.ticksLeft * 3, es.charges + Math.floor((s.ticksLeft * 1500) / es.rechargeMs));
          if (ed <= enemyCap && ed < s.steps) {
            enemyCanBeatUs = true;
            break;
          }
        }
        const canWinSolo = canReachBeforeLand && !enemyCanBeatUs;
        const worthForcingSplit =
          canReachBeforeLand &&
          s.steps <= 7 &&
          (s.topRivalSteps <= maxMovesBeforeLand + 2 || s.activeThreatSteps <= 7);

        if ((canWinSolo && s.steps <= 11) || worthForcingSplit || (s.steps <= s.activeThreatSteps && s.steps <= 10)) {
          return { type: "place", x: s.firstStep.x, y: s.firstStep.y, tool: "road" };
        }
      } else {
        const canWinSolo = s.steps <= s.activeThreatSteps;
        if ((canWinSolo && s.steps <= 11) || (s.steps <= 7 && s.steps <= s.activeThreatSteps + 1)) {
          return { type: "place", x: s.firstStep.x, y: s.firstStep.y, tool: "road" };
        }
      }
    }

    // =========================================================================
    // PRIORITY 5: ROI-CALIBRATED FREE TOWN RACING (Never skip Free Towns while banking!)
    // =========================================================================
    freeTownGoals.sort((a, b) => a.cost - b.cost);
    for (const f of freeTownGoals) {
      if (f.isOwnSecession || !f.firstStep) continue;
      if (f.steps <= 8 && f.steps <= f.activeThreatSteps + 1) {
        return { type: "place", x: f.firstStep.x, y: f.firstStep.y, tool: "road" };
      }
      if (f.steps <= 9 && f.activeThreatSteps >= 11) {
        return { type: "place", x: f.firstStep.x, y: f.firstStep.y, tool: "road" };
      }
    }

    // =========================================================================
    // PRIORITY 5.5: ZERO-LOSS SURGICAL PRE-STARFALL CHARGE BANKING
    // Strictly ticks 14-15 (and 30-31), holding ONLY while stale myCharges <= 2!
    // Guaranteed 0.000ms recharge loss (never hits 5!), enters tick 16 with 3-4 FULL CHARGES!
    // =========================================================================
    const nearStarSpawn =
      !state.pendingStar &&
      activeStarsCount < 2 &&
      exactMyRawScore < 134 &&
      (!topEnemy || topEnemy.score < 142) &&
      linkedOwners.size >= 1 &&
      (tick === 14 || tick === 15 || tick === 30 || tick === 31);

    if (nearStarSpawn && myCharges <= 2) {
      const urgentPulseLink =
        tick % 6 === 5 &&
        [...tradeTargetsByOwner.values()].some((tr) => tr.steps <= 2 && tr.enemyScore < 140);
      if (!urgentPulseLink) {
        return null;
      }
    }

    // =========================================================================
    // PRIORITY 6: FINISH 1-MOVE-AWAY CITADEL (+10 to +16 pts immediate!)
    // =========================================================================
    if (bestCitadel && bestCitadel.willFuseNow) {
      return bestCitadel.move;
    }

    // =========================================================================
    // PRIORITY 7: SMART FREE-RIDING DUAL TRADE LINKS + ANTI-DEMOLISH-LOOP GUARD!
    // =========================================================================
    const tradeCandidates = [...tradeTargetsByOwner.values()].filter((tr) => {
      if (tr.enemyScore >= 140) return false;
      // ANTI-DEMOLISH-LOOP CHECKMATE GUARD:
      // If we are at 134..144 (just below 1-move Re-Link lethal!) and rival is strong (>= 124),
      // DO NOT re-link just to get 0-charge demolished again! Wait 1-2 moves until exactMyRawScore >= 145,
      // then Priority 0 snaps the Re-Link for an INSTANT unstoppable Crown Win!
      if (exactMyRawScore >= 134 && exactMyRawScore < 144.5 && tr.enemyScore >= 124 && tr.steps <= 2) {
        return false;
      }
      return true;
    });

    if (tradeCandidates.length > 0) {
      tradeCandidates.sort((a, b) => {
        const walkPenA = a.walkingTowardUs && a.steps >= 5 ? 3.0 : 0;
        const walkPenB = b.walkingTowardUs && b.steps >= 5 ? 3.0 : 0;
        const sa = a.effCost + walkPenA + a.enemyScore * 0.02;
        const sb = b.effCost + walkPenB + b.enemyScore * 0.02;
        return sa - sb;
      });
      const bestTr = tradeCandidates[0];
      const ticksLeft = state.ticksRemaining ?? 60;

      if (bestTr.steps <= 2) {
        return { type: "place", x: bestTr.firstStep.x, y: bestTr.firstStep.y, tool: "road" };
      }
      if (tick % 6 === 5 && bestTr.steps <= 3) {
        return { type: "place", x: bestTr.firstStep.x, y: bestTr.firstStep.y, tool: "road" };
      }

      // Free-ride ONLY true road-marchers during early game (< tick 10) while we build a Citadel!
      // By tick 10, ALWAYS finish Link #2 yourself so we never get stuck at 1370ms!
      const freeRide =
        tick < 10 &&
        bestTr.walkingTowardUs &&
        bestTr.steps >= 5 &&
        linkedOwners.size >= 1 &&
        Boolean(bestCitadel);

      let maxTradeSteps = 0;
      if (linkedOwners.size === 0) {
        maxTradeSteps = ticksLeft >= 35 ? 15 : ticksLeft >= 15 ? 8 : 4;
      } else if (linkedOwners.size === 1) {
        maxTradeSteps = ticksLeft >= 35 ? 15 : ticksLeft >= 15 ? 7 : 4;
      }

      if (!freeRide && bestTr.steps <= maxTradeSteps) {
        const shouldFinishCitFirst =
          bestCitadel &&
          bestCitadel.alreadyBuilt >= 2 &&
          bestTr.steps > 3 &&
          linkedOwners.size >= 1;
        if (!shouldFinishCitFirst) {
          return { type: "place", x: bestTr.firstStep.x, y: bestTr.firstStep.y, tool: "road" };
        }
      }
    }

    // =========================================================================
    // PRIORITY 8: HIGH-VALUE BLOOMS (>= 4.25 immediate pts OR unlocks High-Value/Hall Citadel!)
    // =========================================================================
    if (bestBloom && bestBloom.immediatePts >= 4.25) {
      return bestBloom.move;
    }
    if (
      bestBloom &&
      (bestBloom.unlockedHighValue > 0 || (bestBloom.unlockedCitadelSites > 0 && bestBloom.isFertile)) &&
      bestBloom.strategicScore >= 5.0 &&
      (!bestCitadel || bestCitadel.alreadyBuilt === 0)
    ) {
      return bestBloom.move;
    }

    // =========================================================================
    // PRIORITY 9: MASTER PACKED CITADEL ARCHITECT (4-5 Bloomed/Pier 20-22pt Citadels!)
    // =========================================================================
    if (bestCitadel) {
      if (
        bestBloom &&
        bestCitadel.alreadyBuilt === 0 &&
        (bestBloom.immediatePts >= 3.75 ||
          (bestBloom.isFertile && bestBloom.strategicScore >= 4.0) ||
          (bestCitadel.totalPts <= 16 && bestBloom.unlockedCitadelSites >= 1 && bestBloom.strategicScore >= 4.5) ||
          (bestBloom.unlockedCitadelSites >= 2 && bestBloom.strategicScore >= 5.0))
      ) {
        return bestBloom.move;
      }
      return bestCitadel.move;
    }

    // =========================================================================
    // PRIORITY 10: BLOOM-UNLOCKED SATELLITE / HALL CITADELS + ROAD AVENUES
    // =========================================================================
    if (bestBloom && (bestBloom.unlockedCitadelSites > 0 || bestBloom.strategicScore >= 3.2)) {
      return bestBloom.move;
    }

    const avenueRoad = findBestAvenueRoad(state, myId, frontier, distArr, bloomSafe, W, H, rng);
    if (avenueRoad && avenueRoad.unlockedCitadels > 0) {
      return avenueRoad.move;
    }

    // =========================================================================
    // PRIORITY 11: CLEAN SUPPORTED PIER / BLOOMED BUILD / BLOOM / BRIDGE FALLBACK
    // =========================================================================
    let bestSingle = null;
    let bestSingleScore = -1e9;
    for (const f of frontier) {
      if (f.terr === "water") continue;
      if (wouldBuildOverheatFlat(state, myId, f.x, f.y, bloomCool, W, H)) continue;

      let minParentDist = 999;
      let touchesRoad = false;
      let isPier = false;
      for (let k = 0; k < 4; k++) {
        const nx = f.x + DIRS[k][0];
        const ny = f.y + DIRS[k][1];
        if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
        if (terrain[ny][nx] === "water") isPier = true;
        const nt = grid[ny][nx];
        if (nt?.ownerId === myId && nt.stable) {
          const pd = distArr[ny * W + nx];
          if (pd < minParentDist) minParentDist = pd;
          if (nt.type === "road" || nt.type === "hall") touchesRoad = true;
        }
      }
      const fidx = f.y * W + f.x;
      const newDist = minParentDist + 2;
      const limit = BASE_REACH + (bloomSafe[fidx] ? 4 : 0);
      if (newDist > limit) continue;
      if (!touchesRoad && unsupportedCount >= 3) continue;

      const isBloomed = bloomCool[fidx] === 1;
      const pts = (touchesRoad ? (isBloomed ? 2.75 : 2) : isPier ? 1 : 0.5) + (isPier ? 1 : 0);
      const sc = pts + (touchesRoad ? 1.5 : -2) + rng() * 0.04;
      if (sc > bestSingleScore) {
        bestSingleScore = sc;
        bestSingle = { move: { type: "place", x: f.x, y: f.y, tool: "build" }, pts };
      }
    }

    if (bestSingle && bestSingle.pts >= 2.75 && (!bestBloom || bestSingle.pts >= bestBloom.immediatePts)) {
      return bestSingle.move;
    }
    if (bestBloom && bestBloom.immediatePts >= 2.0) {
      return bestBloom.move;
    }
    if (avenueRoad && avenueRoad.isWater) {
      return avenueRoad.move;
    }
    if (bestSingle && bestSingle.pts >= 2.0) {
      return bestSingle.move;
    }
    if (avenueRoad) {
      return avenueRoad.move;
    }
    if (bestSingle) {
      return bestSingle.move;
    }
    return { type: "place", x: frontier[0].x, y: frontier[0].y, tool: "road" };
  },
};
