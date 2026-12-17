// Sprawl v4 Candidate — GrandArchitect v4 (Master City Architect + Objective Racer)
// Core pillars:
// 1. Optimal central/river/fertile Hall placement (MIN_HALL_DIST >= 7, short Trade Links, 4-5 Citadel room).
// 2. Fast Dual Trade-Link opening (targets both links before tick 12 -> +30 pts, +6/6t pulses, 1190ms speed,
//    and a trans-continental road spine ready for Starfalls & Free Towns).
// 3. Exact flat-array MinHeap Road-BFS (0-cost ruins, bridge preference) + Exact Enemy Road-BFS to win
//    Star/pendingStar & FreeTown races and block enemy Star splits.
// 4. Master Citadel Architect: weaves spaced, road-backed, bloomed & riverfront 2x2 Citadels (18-23 pts each)
//    with proactive Bloom-unlocked satellite Citadels (reach 10/12) & Hall-adjacent cooled Citadels (0 overheat, 0 gridlock).
// 5. Exact 1-move Crown Win lethal + Endgame Citadel Close-Out + Emergency Anti-Crown Trade Link sever.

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

function computeReachDistFlat(state, ownerId, hall, myTiles, W, H) {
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
      const nt = grid[ny][nx];
      if (!nt || nt.ownerId !== ownerId) continue;
      const step = nt.type === "road" || nt.type === "hall" ? 1 : 2;
      const nd = d + step;
      const nidx = ny * W + nx;
      if (nd < dist[nidx]) {
        dist[nidx] = nd;
        heap.push({ idx: nidx, p: nd });
      }
    }
  }
  return dist;
}

function computeRoadBFSFlat(state, ownerId, distArr, bloomSafe, W, H, avoidIdx = -1) {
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
          const sc = isRuin ? 0.12 : isWater ? 0.92 : 1.0;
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
      const nc = ccost + (isRuin ? 0.12 : isWater ? 0.92 : 1.0);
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

function pickOptimalHall(state, rng, api) {
  const { GRID_W: W, GRID_H: H, inBounds } = api;
  const { grid, terrain } = state;
  const otherHalls = [];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (grid[y][x]?.type === "hall") otherHalls.push([x, y]);
    }
  }

  let best = null;
  let bestScore = -1e9;
  const cx = (W - 1) / 2;
  const cy = (H - 1) / 2;

  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      if (terrain[y][x] === "water") continue;
      const cell = grid[y][x];
      if (cell && (cell.ownerId || cell.type === "star" || cell.type === "freetown")) continue;

      let tooClose = false;
      let minOtherD = 12;
      let sumOtherD = 0;
      for (const [hx, hy] of otherHalls) {
        const d = manhattan(x, y, hx, hy);
        if (d < MIN_HALL_DIST) {
          tooClose = true;
          break;
        }
        if (d < minOtherD) minOtherD = d;
        sumOtherD += d;
      }
      if (tooClose) continue;

      let drySpace = 0;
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
            if (!c || !c.ownerId) drySpace++;
            if (terr === "fertile" && md <= 3) fertileNear += md <= 2 ? 1.9 : 0.9;
            if (c?.type === "bloom" && !c.ownerId) wildBloomNear += md <= 3 ? 2.8 : 1.1;
            if (c?.type === "ruins" && md >= 1 && md <= 3) ruinsNear += md === 1 ? 4.2 : 1.5;
          }
        }
      }

      const centerDist = Math.abs(x - cx) + Math.abs(y - cy);
      const edgePenalty = x <= 2 || x >= W - 3 || y <= 2 || y >= H - 3 ? -6.5 : 0;

      let sc = 0;
      sc -= centerDist * 1.1;
      sc += Math.min(drySpace, 30) * 0.48;
      if (minWaterDist === 1) sc += waterAdj === 1 ? 4.8 : 2.5;
      else if (minWaterDist === 2) sc += 5.8;
      else if (minWaterDist === 3) sc += 3.0;
      else sc -= (minWaterDist - 3) * 0.65;

      if (cell?.type === "ruins") sc += 7.0;
      sc += fertileNear * 1.25;
      sc += wildBloomNear * 1.3;
      sc += ruinsNear * 0.9;
      sc += edgePenalty;

      if (otherHalls.length === 1) {
        if (minOtherD <= 9) sc += (11 - minOtherD) * 2.5;
        else sc -= (minOtherD - 9) * 0.8;
      } else if (otherHalls.length >= 2) {
        const avgD = sumOtherD / otherHalls.length;
        sc -= avgD * 1.2;
        if (minOtherD <= 9) sc += 4.5;
      }

      sc += rng() * 0.04;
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

  let bestPlan = null;
  let bestPlanScore = -1e9;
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
          if (terrain[ny][nx] === "fertile" && !nt) fertileAdjScore += 0.45;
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
          coolBlockedSites.push({ coords, hotCoords });
        }
        continue;
      }

      // Compute exact fusedDist for each of the 4 cells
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
          reachBlockedSites.push({ coords, pierCount, roadTouchingTiles });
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

      let planScore =
        ptsPerCharge * 3.2 +
        (alreadyBuilt === 3 ? 32 : alreadyBuilt === 2 ? 14 : alreadyBuilt === 1 ? 6 : 0) +
        bloomedCount * 1.7 +
        pierCount * 2.0 +
        roadTouchingTiles * 1.2 +
        Math.min(fertileAdjScore, 3.0) +
        ruinCount * 2.5 -
        minTileReach * 0.25 +
        rng() * 0.04;

      if (planScore > bestPlanScore) {
        bestPlanScore = planScore;
        bestPlan = {
          move: { type: "place", x: nextTile.x, y: nextTile.y, tool: "build" },
          alreadyBuilt,
          movesLeft: 4 - alreadyBuilt,
          totalPts,
          netGainToFinish,
          ptsPerCharge,
          planScore,
          willFuseNow: alreadyBuilt === 3,
          immediateDelta:
            alreadyBuilt === 3
              ? exactFuseJump
              : (nextTile.touchesRoad ? (nextTile.isBloomed ? 2.75 : 2) : 0.5) +
                (nextTile.isPier ? 1 : 0) +
                (nextTile.isRuin ? 3 : 0),
        };
      }
    }
  }

  return { bestPlan, reachBlockedSites, coolBlockedSites };
}

function findBestBloom(state, ownerId, frontier, bloomCool, bloomSafe, reachBlockedSites, coolBlockedSites, W, H, rng) {
  const { grid, terrain } = state;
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

    let unlockedCitadelSites = 0;
    let unlockedCoolBonus = 0;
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
      }
    }

    const totalImmediate = directPts + newlyBloomedPts;
    const unlockBonus = Math.min(unlockedCitadelSites, 3) * 2.7 + Math.min(unlockedCoolBonus, 6) * 0.4;
    const fertileProactive = isFertile && (adjOwnBuildOrHall || adjRoadCount > 0) ? 1.15 : 0;
    const strategicScore = totalImmediate + unlockBonus + fertileProactive;
    const totalScore = strategicScore + coolsOverdense * 15 + rng() * 0.02;

    if (totalScore > bestVal) {
      bestVal = totalScore;
      best = {
        move: { type: "place", x: f.x, y: f.y, tool: "bloom" },
        immediatePts: totalImmediate,
        strategicScore,
        unlockedCitadelSites,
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
      unlockedCitadels * 5.0 +
      (isWater ? 2.5 : 0) +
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

export default {
  name: "GrandArchitect",
  chooseMove(state, agent, rng, api) {
    const W = api.GRID_W;
    const H = api.GRID_H;
    const { grid, terrain } = state;
    const myId = agent.id;
    const { hall, myTiles } = api.getMyHallAndTiles(state, myId);

    // 0. Optimal Town Hall Founding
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
      unsupportedBuilds: 0,
    };
    const myScore = myStats.score || 0;
    const unsupportedCount = myStats.unsupportedBuilds || 0;
    const myCharges = state.builders[myId]?.charges ?? 1;
    const tick = state.tick || 0;

    // Analyze opponents + exact enemy road-BFS
    const enemyStats = new Map();
    for (const lb of state.leaderboard) {
      if (lb.id !== myId) {
        enemyStats.set(lb.id, {
          id: lb.id,
          score: lb.score || 0,
          roads: 0,
          builds: 0,
          hall: null,
          minRoadDistToMyHall: 999,
          hallDistToMyHall: 999,
          walkingTowardUs: false,
          isRoadRacer: false,
          roadBFS: null,
        });
      }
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
      es.walkingTowardUs =
        es.roads >= 3 &&
        es.roads >= es.builds &&
        es.minRoadDistToMyHall <= es.hallDistToMyHall - 2;
      es.roadBFS = computeEnemyRoadStepsFlat(state, es.id, W, H, 12);
    }

    const getEnemyRaceSteps = (tx, ty) => {
      let racerMin = 999;
      let anyMin = 999;
      for (const es of enemyStats.values()) {
        const d = getMinAdjFromArr(es.roadBFS, tx, ty, W, H);
        if (d < anyMin) anyMin = d;
        if ((es.isRoadRacer || d <= 1) && d < racerMin) racerMin = d;
      }
      return { activeThreatSteps: racerMin, anyRoadSteps: anyMin };
    };

    const linkedOwners = new Set();
    const linkRoadsByOwner = new Map();
    for (const t of myTiles) {
      if (!t.stable || (t.type !== "road" && t.type !== "hall")) continue;
      for (let k = 0; k < 4; k++) {
        const nx = t.x + DIRS[k][0];
        const ny = t.y + DIRS[k][1];
        if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
        const nt = grid[ny][nx];
        if (nt?.ownerId && nt.ownerId !== myId && nt.stable && (nt.type === "road" || nt.type === "hall")) {
          linkedOwners.add(nt.ownerId);
          if (t.type === "road") {
            if (!linkRoadsByOwner.has(nt.ownerId)) linkRoadsByOwner.set(nt.ownerId, []);
            linkRoadsByOwner.get(nt.ownerId).push(t);
          }
        }
      }
    }

    const pendingIdx = state.pendingStar ? state.pendingStar.y * W + state.pendingStar.x : -1;
    const roadBFS = computeRoadBFSFlat(state, myId, distArr, bloomSafe, W, H, pendingIdx);

    const starGoals = [];
    const freeTownGoals = [];
    const tradeTargetsByOwner = new Map();

    for (let y = 0; y < H; y++) {
      const row = grid[y];
      for (let x = 0; x < W; x++) {
        const t = row[x];
        if (!t) continue;
        if (t.type === "star") {
          const app = getBestApproachFlat(roadBFS, x, y, W, H);
          if (app) {
            const threat = getEnemyRaceSteps(x, y);
            starGoals.push({ x, y, pending: false, ...app, ...threat });
          }
        } else if (t.type === "freetown") {
          const isOwnSecession = t.prevOwnerId === myId;
          const app = getBestApproachFlat(roadBFS, x, y, W, H);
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
          const app = getBestApproachFlat(roadBFS, x, y, W, H);
          if (app && app.firstStep) {
            const prev = tradeTargetsByOwner.get(t.ownerId);
            if (!prev || app.cost < prev.cost) {
              const es = enemyStats.get(t.ownerId);
              tradeTargetsByOwner.set(t.ownerId, {
                ownerId: t.ownerId,
                x,
                y,
                enemyScore: es?.score || 0,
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
      const app = getBestApproachFlat(roadBFS, x, y, W, H);
      if (app) {
        const threat = getEnemyRaceSteps(x, y);
        starGoals.push({ x, y, pending: true, ticksLeft, ...app, ...threat });
      }
    }

    const { bestPlan: bestCitadel, reachBlockedSites, coolBlockedSites } = analyzeCitadelSites(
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
      reachBlockedSites,
      coolBlockedSites,
      W,
      H,
      rng
    );

    // =========================================================================
    // PRIORITY 0: EXACT INSTANT CROWN WIN (score >= 160 in 1 move!)
    // =========================================================================
    if (myScore >= 136) {
      for (const s of starGoals) {
        if (!s.pending && s.steps <= 1 && s.firstStep && myScore + 20 >= WIN_SCORE) {
          return { type: "place", x: s.firstStep.x, y: s.firstStep.y, tool: "road" };
        }
      }
      for (const f of freeTownGoals) {
        if (!f.isOwnSecession && f.steps <= 1 && f.firstStep && myScore + 15 >= WIN_SCORE) {
          return { type: "place", x: f.firstStep.x, y: f.firstStep.y, tool: "road" };
        }
      }
      for (const tr of tradeTargetsByOwner.values()) {
        if (tr.steps <= 1 && tr.firstStep && myScore + 15 >= WIN_SCORE) {
          return { type: "place", x: tr.firstStep.x, y: tr.firstStep.y, tool: "road" };
        }
      }
      if (bestCitadel && bestCitadel.willFuseNow && myScore + bestCitadel.immediateDelta >= WIN_SCORE) {
        return bestCitadel.move;
      }
      if (bestBloom && myScore + bestBloom.immediatePts >= WIN_SCORE) {
        return bestBloom.move;
      }
      if (myScore >= 154) {
        for (const f of frontier) {
          const ruinB = f.cell?.type === "ruins" ? 3 : 0;
          if (f.terr === "water" && myScore + 2 + ruinB >= WIN_SCORE) {
            return { type: "place", x: f.x, y: f.y, tool: "road" };
          }
          if (f.terr !== "water" && myScore + 2 + ruinB >= WIN_SCORE) {
            let touchesRoad = false;
            let isPier = false;
            for (let k = 0; k < 4; k++) {
              const nx = f.x + DIRS[k][0];
              const ny = f.y + DIRS[k][1];
              if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
              if (terrain[ny][nx] === "water") isPier = true;
              const nt = grid[ny][nx];
              if (nt?.ownerId === myId && nt.stable && (nt.type === "road" || nt.type === "hall")) touchesRoad = true;
            }
            const isB = bloomCool[f.y * W + f.x] === 1;
            const gain = (touchesRoad ? (isB ? 2.75 : 2) : isPier ? 1 : 0.5) + (isPier ? 1 : 0) + ruinB;
            if (myScore + gain >= WIN_SCORE) {
              return { type: "place", x: f.x, y: f.y, tool: "build" };
            }
          }
        }
      }
    }

    // =========================================================================
    // PRIORITY 0.5: EMERGENCY ANTI-CROWN TRADE LINK SEVER (0 charges!)
    // =========================================================================
    const enemiesArr = [...enemyStats.values()].sort((a, b) => b.score - a.score);
    if (enemiesArr.length > 0) {
      const topE = enemiesArr[0];
      const secondE = enemiesArr[1]?.score || 0;
      if (
        topE.score >= 149 &&
        topE.score > myScore &&
        topE.score >= secondE + 8 &&
        linkedOwners.has(topE.id)
      ) {
        const lroads = linkRoadsByOwner.get(topE.id);
        if (lroads && lroads.length >= 1 && lroads.length <= 2) {
          for (const lr of lroads) {
            let touchesCit = false;
            for (let k = 0; k < 4; k++) {
              const nx = lr.x + DIRS[k][0];
              const ny = lr.y + DIRS[k][1];
              if (nx >= 0 && nx < W && ny >= 0 && ny < H && grid[ny][nx]?.ownerId === myId && grid[ny][nx]?.citadelId) {
                touchesCit = true;
                break;
              }
            }
            if (!touchesCit) {
              return { type: "place", x: lr.x, y: lr.y, tool: "demolish" };
            }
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
    // PRIORITY 3: FREE ADJACENT RUINS SALVAGE (0 charges, +3 permanent pts!)
    // =========================================================================
    const adjRuins = frontier.filter((f) => f.cell?.type === "ruins");
    if (adjRuins.length > 0) {
      if (bestCitadel && grid[bestCitadel.move.y][bestCitadel.move.x]?.type === "ruins") {
        return bestCitadel.move;
      }
      if (bestBloom && bestBloom.isRuin && bestBloom.immediatePts >= 4.5) {
        return bestBloom.move;
      }
      const r = adjRuins[0];
      if (r.terr === "water") return { type: "place", x: r.x, y: r.y, tool: "road" };
      return { type: "place", x: r.x, y: r.y, tool: "bloom" };
    }

    // =========================================================================
    // PRIORITY 3.5: ENDGAME CITADEL CLOSE-OUT (Don't chase far objectives if 1 Citadel wins!)
    // =========================================================================
    if (
      bestCitadel &&
      bestCitadel.movesLeft <= 3 &&
      myScore + bestCitadel.netGainToFinish >= WIN_SCORE
    ) {
      return bestCitadel.move;
    }

    // =========================================================================
    // PRIORITY 4: ROI-CALIBRATED STAR / PENDING STAR RACING + ANTI-SPLIT BLOCKING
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
            if (roadBFS.stepsArr[nidx] > 1) continue;
            const e = getEnemyRaceSteps(nx, ny);
            if (e.activeThreatSteps <= s.ticksLeft * 2 + 1) {
              const sc = 10 - e.activeThreatSteps;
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
      // Fuse a 1-move Citadel first if we still have plenty of time on pendingStar
      if (
        bestCitadel &&
        bestCitadel.willFuseNow &&
        s.pending &&
        s.steps < s.ticksLeft * 2 &&
        s.steps < s.activeThreatSteps
      ) {
        return bestCitadel.move;
      }
      const canWinSolo = s.steps <= s.activeThreatSteps;
      const canTieSplit = s.pending && s.steps <= 6 && s.steps <= s.ticksLeft * 2 + myCharges;
      const closeContest = !s.pending && s.steps <= 8 && s.steps <= s.activeThreatSteps + 1;
      if ((canWinSolo && s.steps <= 11) || canTieSplit || closeContest) {
        return { type: "place", x: s.firstStep.x, y: s.firstStep.y, tool: "road" };
      }
    }

    // =========================================================================
    // PRIORITY 5: ROI-CALIBRATED FREE TOWN RACING
    // =========================================================================
    freeTownGoals.sort((a, b) => a.cost - b.cost);
    for (const f of freeTownGoals) {
      if (f.isOwnSecession || !f.firstStep) continue;
      if (f.steps <= 8 && f.steps <= f.activeThreatSteps + 1) {
        return { type: "place", x: f.firstStep.x, y: f.firstStep.y, tool: "road" };
      }
      if (f.steps <= 9 && f.activeThreatSteps >= 12) {
        return { type: "place", x: f.firstStep.x, y: f.firstStep.y, tool: "road" };
      }
    }

    // =========================================================================
    // PRIORITY 6: FINISH 1-MOVE-AWAY CITADEL (+10 to +16 pts immediate!)
    // =========================================================================
    if (bestCitadel && bestCitadel.willFuseNow) {
      return bestCitadel.move;
    }

    // =========================================================================
    // PRIORITY 7: FAST DUAL TRADE LINKS (Lock BOTH links early for 1190ms speed + pulses!)
    // =========================================================================
    const tradeCandidates = [...tradeTargetsByOwner.values()].filter((tr) => tr.enemyScore < 140);

    if (tradeCandidates.length > 0) {
      tradeCandidates.sort((a, b) => {
        const walkPenA = a.walkingTowardUs && a.steps > 3 ? 2.2 : 0;
        const walkPenB = b.walkingTowardUs && b.steps > 3 ? 2.2 : 0;
        const sa = a.cost + walkPenA + a.enemyScore * 0.02;
        const sb = b.cost + walkPenB + b.enemyScore * 0.02;
        return sa - sb;
      });
      const bestTr = tradeCandidates[0];
      const ticksLeft = state.ticksRemaining ?? 60;

      let maxTradeSteps = 0;
      if (linkedOwners.size === 0) {
        maxTradeSteps = ticksLeft >= 35 ? 13 : ticksLeft >= 15 ? 7 : 4;
      } else if (linkedOwners.size === 1) {
        maxTradeSteps = ticksLeft >= 35 ? 13 : ticksLeft >= 15 ? 7 : 4;
      }
      if (tick % 6 === 5 && bestTr.steps <= 2) maxTradeSteps = Math.max(maxTradeSteps, 2);

      // Only let them come after tick 12 if they are actively walking toward us & still far & we have a Citadel
      const letThemCome =
        tick >= 12 &&
        bestTr.walkingTowardUs &&
        bestTr.steps >= 5 &&
        linkedOwners.size >= 1 &&
        Boolean(bestCitadel);

      if (!letThemCome && bestTr.steps <= Math.max(3, maxTradeSteps)) {
        const shouldFinishCitFirst =
          bestCitadel && bestCitadel.alreadyBuilt >= 2 && bestTr.steps > 3 && linkedOwners.size >= 1;
        if (!shouldFinishCitFirst) {
          return { type: "place", x: bestTr.firstStep.x, y: bestTr.firstStep.y, tool: "road" };
        }
      }
    }

    // =========================================================================
    // PRIORITY 8: HIGH-VALUE BLOOMS (>= 4.5 immediate pts)
    // =========================================================================
    if (bestBloom && bestBloom.immediatePts >= 4.5) {
      return bestBloom.move;
    }

    // =========================================================================
    // PRIORITY 9: MASTER CITADEL ARCHITECT (4-5 Bloomed 20-22pt Citadels!)
    // =========================================================================
    if (bestCitadel) {
      if (
        bestBloom &&
        bestCitadel.alreadyBuilt === 0 &&
        (bestBloom.immediatePts >= 3.75 || (bestBloom.isFertile && bestBloom.strategicScore >= 4.2))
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
