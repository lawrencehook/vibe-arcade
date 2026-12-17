// Gen 1 Candidate A: StarVampire v5 (Trade-Vampire & Star/FreeTown Sniper + Legal Remote Salvage & Star Denial)
// Strategic thesis:
// 1) Trade-Vampire Hall Snuggling: Instant 0-charge Trade Link #1 + exact reach to Link #2 + riverfront Piers
// 2) 0-Charge Ancient Ruins Bloom Salvage: Claims all ancient ruins with permanent Blooms at 0 charge cost (+3.5 pts each)
// 3) 3-Tick Early pendingStar Sniping + Unreachable Starfall Denial (Bloom-cancel when opponent would steal +20/+5chg)
// 4) Exact-Reach Multi-Source Dijkstra (water-bridge highway routing) + FreeTown Sniper
// 5) Exact Marginal-PPC Economy: Waterfront Bloomed Piers (+4.0), Fertile Blooms (+4.5..5.5), Citadels (+4.5..6.25), Water Bridges (+2.0), 0 Overheat

const BASE_REACH = 6;
const ROAD_REACH_LIMIT = 18;

function computeBloomZones(state, api) {
  const { grid, terrain } = state;
  const bloomCool = new Set();
  const bloomSafe = new Set();
  for (let y = 0; y < api.GRID_H; y++) {
    for (let x = 0; x < api.GRID_W; x++) {
      if (grid[y][x]?.type !== "bloom") continue;
      const coolR = terrain[y][x] === "fertile" ? 2 : 1;
      const reachR = terrain[y][x] === "fertile" ? 3 : 2;
      for (let dy = -reachR; dy <= reachR; dy++) {
        for (let dx = -reachR; dx <= reachR; dx++) {
          const md = Math.abs(dx) + Math.abs(dy);
          if (md <= reachR && api.inBounds(x + dx, y + dy)) {
            const k = api.key(x + dx, y + dy);
            bloomSafe.add(k);
            if (md <= coolR) bloomCool.add(k);
          }
        }
      }
    }
  }
  return { bloomCool, bloomSafe };
}

function computeReach(state, agentId, hall, myTiles, api) {
  const dist = new Map();
  if (!hall) return dist;
  const queue = [{ x: hall.x, y: hall.y, d: 0 }];
  dist.set(api.key(hall.x, hall.y), 0);
  for (const t of myTiles) {
    if (t.isOutpost) {
      const k = api.key(t.x, t.y);
      if (2 < (dist.get(k) ?? Infinity)) {
        dist.set(k, 2);
        queue.push({ x: t.x, y: t.y, d: 2 });
      }
    }
  }
  while (queue.length > 0) {
    let bestIdx = 0;
    for (let i = 1; i < queue.length; i++) {
      if (queue[i].d < queue[bestIdx].d) bestIdx = i;
    }
    const cur = queue.splice(bestIdx, 1)[0];
    if (cur.d > (dist.get(api.key(cur.x, cur.y)) ?? Infinity)) continue;
    if (cur.d >= ROAD_REACH_LIMIT + 4) continue;
    for (const [nx, ny] of api.neighbors(cur.x, cur.y)) {
      const nt = state.grid[ny][nx];
      if (!nt || nt.ownerId !== agentId) continue;
      const step = nt.type === "road" || nt.type === "hall" ? 1 : 2;
      const nd = cur.d + step;
      const nk = api.key(nx, ny);
      if (nd < (dist.get(nk) ?? Infinity)) {
        dist.set(nk, nd);
        queue.push({ x: nx, y: ny, d: nd });
      }
    }
  }
  return dist;
}

function isPassableForRoad(state, agentId, x, y, avoidPending) {
  if (avoidPending && state.pendingStar && state.pendingStar.x === x && state.pendingStar.y === y) {
    return false;
  }
  const cell = state.grid[y][x];
  if (!cell) return true;
  if (cell.type === "hall" || cell.type === "star" || cell.type === "freetown") return false;
  if (cell.ownerId === agentId) return true;
  if (cell.ownerId && cell.stable) return false;
  return true;
}

function findBestRoadStep(state, agentId, myTiles, distMap, bloomSafe, goalCells, api, avoidPending = true) {
  if (goalCells.size === 0) return null;

  const bestCost = new Map();
  const parent = new Map();
  const pq = [];

  for (const t of myTiles) {
    if (!t.stable) continue;
    const k = api.key(t.x, t.y);
    const d = distMap.get(k);
    if (d === undefined) continue;
    bestCost.set(k, 0);
    parent.set(k, null);
    pq.push({ x: t.x, y: t.y, cost: 0, reach: d, charges: 0, steps: 0 });
  }

  let bestGoal = null;
  let bestGoalScore = Infinity;

  while (pq.length > 0) {
    let bi = 0;
    for (let i = 1; i < pq.length; i++) {
      if (pq[i].cost < pq[bi].cost) bi = i;
    }
    const cur = pq.splice(bi, 1)[0];
    const ck = api.key(cur.x, cur.y);
    if (cur.cost > (bestCost.get(ck) ?? Infinity)) continue;
    if (cur.cost > bestGoalScore) break;

    if (goalCells.has(ck) && cur.steps > 0) {
      if (cur.cost < bestGoalScore) {
        bestGoalScore = cur.cost;
        bestGoal = cur;
      }
      continue;
    }

    if (cur.reach >= ROAD_REACH_LIMIT + 4) continue;

    for (const [nx, ny] of api.neighbors(cur.x, cur.y)) {
      if (!isPassableForRoad(state, agentId, nx, ny, avoidPending)) continue;
      const cell = state.grid[ny][nx];
      if (cell && cell.ownerId === agentId) continue;

      const nk = api.key(nx, ny);
      const nextReach = cur.reach + 1;
      const limit = ROAD_REACH_LIMIT + (bloomSafe.has(nk) ? 4 : 0);
      if (nextReach > limit) continue;

      const isRuin = cell?.type === "ruins";
      const isWater = state.terrain[ny][nx] === "water";
      const chargeInc = isRuin ? 0 : 1;
      let stepWeight = isRuin ? 50 : isWater ? 820 : 1000;
      if (!isWater) {
        const adjOwnBuild = api
          .neighbors(nx, ny)
          .some(([ax, ay]) => state.grid[ay][ax]?.ownerId === agentId && state.grid[ay][ax]?.type === "build");
        if (adjOwnBuild) stepWeight -= 40;
      }

      const nextCost = cur.cost + stepWeight;
      if (nextCost < (bestCost.get(nk) ?? Infinity)) {
        bestCost.set(nk, nextCost);
        parent.set(nk, { x: cur.x, y: cur.y, k: ck });
        pq.push({
          x: nx,
          y: ny,
          cost: nextCost,
          reach: nextReach,
          charges: cur.charges + chargeInc,
          steps: cur.steps + 1,
        });
      }
    }
  }

  if (!bestGoal) return null;

  let currX = bestGoal.x;
  let currY = bestGoal.y;
  while (true) {
    const p = parent.get(api.key(currX, currY));
    if (!p) break;
    const pCell = state.grid[p.y][p.x];
    if (pCell && pCell.ownerId === agentId) {
      return {
        x: currX,
        y: currY,
        charges: bestGoal.charges,
        steps: bestGoal.steps,
        cost: bestGoal.cost,
      };
    }
    currX = p.x;
    currY = p.y;
  }
  return null;
}

function chooseHallSpot(state, agentId, api) {
  const otherHalls = [];
  for (let y = 0; y < api.GRID_H; y++) {
    for (let x = 0; x < api.GRID_W; x++) {
      const t = state.grid[y][x];
      if (t?.type === "hall" && t.ownerId !== agentId) {
        otherHalls.push({ x, y, ownerId: t.ownerId });
      }
    }
  }

  const totalBuilders = Object.keys(state.builders).length;
  if (otherHalls.length < totalBuilders - 1 && state.tick <= 1) {
    return null;
  }

  const legalSpot = (x, y) => {
    if (!api.inBounds(x, y)) return false;
    if (state.terrain[y][x] === "water") return false;
    const cell = state.grid[y][x];
    if (cell && (cell.ownerId || cell.type === "star" || cell.type === "freetown")) return false;
    return true;
  };

  let bestSnuggle = null;
  let bestSnuggleScore = -1e9;

  for (const h of otherHalls) {
    const others = otherHalls.filter((o) => o.ownerId !== h.ownerId);
    for (const [nx, ny] of api.neighbors(h.x, h.y)) {
      if (!legalSpot(nx, ny)) continue;
      const distToOther = others.length
        ? Math.min(...others.map((o) => Math.abs(o.x - nx) + Math.abs(o.y - ny)))
        : 10;

      const canReachOther = distToOther <= ROAD_REACH_LIMIT - 2;
      const adj = api.neighbors(nx, ny);
      const nearWater = adj.filter(([ax, ay]) => state.terrain[ay][ax] === "water").length;
      const nearFertile = adj.filter(([ax, ay]) => state.terrain[ay][ax] === "fertile").length;
      const isRuin = state.grid[ny][nx]?.type === "ruins" ? 1 : 0;
      const nearDry = adj.filter(([ax, ay]) => state.terrain[ay][ax] !== "water" && !state.grid[ay][ax]?.ownerId).length;
      const distCenter = Math.abs(nx - 13.5) + Math.abs(ny - 8.5);

      let nearbyWater = 0;
      for (let dy = -3; dy <= 3; dy++) {
        for (let dx = -3; dx <= 3; dx++) {
          if (api.inBounds(nx + dx, ny + dy) && state.terrain[ny + dy][nx + dx] === "water") {
            nearbyWater++;
          }
        }
      }

      const sc =
        (canReachOther ? 42 : 0) -
        distToOther * 2.2 -
        distCenter * 0.6 +
        nearWater * 4.5 +
        Math.min(nearbyWater, 10) * 0.5 +
        nearFertile * 1.2 +
        isRuin * 8 +
        nearDry * 1.5;

      if (sc > bestSnuggleScore) {
        bestSnuggleScore = sc;
        bestSnuggle = { x: nx, y: ny, distToOther, canReachOther };
      }
    }
  }

  if (bestSnuggle && (bestSnuggle.canReachOther || otherHalls.length < 2)) {
    return { type: "place", x: bestSnuggle.x, y: bestSnuggle.y, tool: "build" };
  }

  let bestMid = null;
  let bestMidScore = -1e9;
  for (let y = 2; y < api.GRID_H - 2; y++) {
    for (let x = 2; x < api.GRID_W - 2; x++) {
      if (!legalSpot(x, y)) continue;
      const dists = otherHalls.map((o) => Math.abs(o.x - x) + Math.abs(o.y - y));
      const maxD = dists.length ? Math.max(...dists) : 0;
      const sumD = dists.reduce((a, b) => a + b, 0);
      const nearWater = api.neighbors(x, y).some(([ax, ay]) => state.terrain[ay][ax] === "water") ? 1 : 0;
      const isRuin = state.grid[y][x]?.type === "ruins" ? 1 : 0;
      const sc =
        (maxD <= ROAD_REACH_LIMIT - 1 ? 50 : -maxD * 3) -
        sumD * 1.0 +
        nearWater * 6 +
        isRuin * 5;
      if (sc > bestMidScore) {
        bestMidScore = sc;
        bestMid = { x, y };
      }
    }
  }
  if (bestMid) return { type: "place", x: bestMid.x, y: bestMid.y, tool: "build" };
  if (bestSnuggle) return { type: "place", x: bestSnuggle.x, y: bestSnuggle.y, tool: "build" };
  return api.pickHallSpot(state, Math.random, true);
}

function analyzeBuildPlacement(state, agentId, bx, by, bloomCool, api) {
  const { grid, terrain } = state;

  let formedCitadel = null;
  const offsets = [
    [0, 0],
    [-1, 0],
    [0, -1],
    [-1, -1],
  ];
  for (const [ox, oy] of offsets) {
    const x0 = bx + ox;
    const y0 = by + oy;
    if (!api.inBounds(x0, y0) || !api.inBounds(x0 + 1, y0 + 1)) continue;
    const coords = [
      [x0, y0],
      [x0 + 1, y0],
      [x0, y0 + 1],
      [x0 + 1, y0 + 1],
    ];
    let allOwnUnfused = true;
    let hasRoad = false;
    for (const [cx, cy] of coords) {
      if (cx !== bx || cy !== by) {
        const ct = grid[cy][cx];
        if (!ct || ct.ownerId !== agentId || ct.type !== "build" || ct.citadelId) {
          allOwnUnfused = false;
          break;
        }
      }
      for (const [nx, ny] of api.neighbors(cx, cy)) {
        const nt = grid[ny][nx];
        if (nt?.ownerId === agentId && (nt.type === "road" || nt.type === "hall")) {
          hasRoad = true;
        }
      }
    }
    if (allOwnUnfused && hasRoad) {
      formedCitadel = coords;
      break;
    }
  }

  if (formedCitadel) {
    for (const [cx, cy] of formedCitadel) {
      for (const [nx, ny] of api.neighbors(cx, cy)) {
        const nt = grid[ny][nx];
        if (nt?.ownerId === agentId && nt.citadelId) {
          return { safe: false, formedCitadel: null };
        }
      }
    }
  }

  const wouldOverheat = (tx, ty) => {
    const adj = api.neighbors(tx, ty);
    const cooled =
      bloomCool.has(api.key(tx, ty)) || adj.some(([nx, ny]) => terrain[ny][nx] === "water");
    if (cooled) return false;
    let adjBuilds = 0;
    for (const [nx, ny] of adj) {
      if (nx === bx && ny === by) {
        adjBuilds++;
      } else {
        const nt = grid[ny][nx];
        if (nt && (nt.type === "build" || nt.type === "hall")) adjBuilds++;
      }
    }
    return adjBuilds >= 3;
  };

  if (wouldOverheat(bx, by)) return { safe: false, formedCitadel };

  for (const [nx, ny] of api.neighbors(bx, by)) {
    const nt = grid[ny][nx];
    if (nt && nt.ownerId === agentId && nt.type === "build") {
      if (wouldOverheat(nx, ny)) return { safe: false, formedCitadel };
    }
  }

  return { safe: true, formedCitadel };
}

export default {
  name: "StarVampire",

  chooseMove(state, agent, rng, api) {
    const agentId = agent.id;
    const { hall, myTiles } = api.getMyHallAndTiles(state, agentId);
    if (!hall) return chooseHallSpot(state, agentId, api);

    const { grid, terrain } = state;
    const me = state.builders[agentId];
    const { bloomCool, bloomSafe } = computeBloomZones(state, api);
    const distMap = computeReach(state, agentId, hall, myTiles, api);

    const frontier = api.getFrontier(state, agentId, myTiles, true).filter((f) => {
      if (state.pendingStar && f.x === state.pendingStar.x && f.y === state.pendingStar.y) {
        return false;
      }
      return true;
    });
    if (frontier.length === 0) return null;
    const dryFrontier = frontier.filter((f) => f.terr !== "water");

    // 0. Emergency overheat cooling
    const hotTiles = myTiles.filter((t) => t.overdense);
    if (hotTiles.length > 0 && dryFrontier.length > 0) {
      for (const hot of hotTiles) {
        const coolSpot = dryFrontier.find((f) => {
          const md = Math.abs(f.x - hot.x) + Math.abs(f.y - hot.y);
          return md === 1 || (f.terr === "fertile" && md <= 2);
        });
        if (coolSpot) return { type: "place", x: coolSpot.x, y: coolSpot.y, tool: "bloom" };
      }
    }

    // Active Trade Links
    const linkedOwners = new Set();
    for (const t of myTiles) {
      if (!t.stable || (t.type !== "road" && t.type !== "hall")) continue;
      for (const [nx, ny] of api.neighbors(t.x, t.y)) {
        const nt = grid[ny][nx];
        if (nt?.ownerId && nt.ownerId !== agentId && nt.stable && (nt.type === "road" || nt.type === "hall")) {
          linkedOwners.add(nt.ownerId);
        }
      }
    }

    let alreadyGuardingPending = false;
    if (state.pendingStar) {
      const { x: sx, y: sy } = state.pendingStar;
      alreadyGuardingPending = api.neighbors(sx, sy).some(([nx, ny]) => {
        const nt = grid[ny][nx];
        return nt?.ownerId === agentId && nt.stable && (nt.type === "road" || nt.type === "hall");
      });
    }

    // 1. Collect strategic road objectives
    const objectives = [];
    let activeStars = 0;

    for (let y = 0; y < api.GRID_H; y++) {
      for (let x = 0; x < api.GRID_W; x++) {
        const t = grid[y][x];
        if (!t) continue;
        if (t.type === "star") {
          activeStars++;
          const goals = new Set();
          for (const [nx, ny] of api.neighbors(x, y)) {
            if (isPassableForRoad(state, agentId, nx, ny, true)) goals.add(api.key(nx, ny));
          }
          objectives.push({ kind: "star", x, y, value: 44, maxCharges: 16, goals });
        } else if (t.type === "freetown") {
          const wasOwn = t.prevOwnerId === agentId;
          const goals = new Set();
          for (const [nx, ny] of api.neighbors(x, y)) {
            if (isPassableForRoad(state, agentId, nx, ny, true)) goals.add(api.key(nx, ny));
          }
          objectives.push({
            kind: "freetown",
            x,
            y,
            value: wasOwn ? 10 : 34,
            maxCharges: wasOwn ? 4 : 12,
            goals,
          });
        }
      }
    }

    let pendingStarMove = null;
    if (state.pendingStar && !alreadyGuardingPending) {
      const { x: sx, y: sy } = state.pendingStar;
      const goals = new Set();
      for (const [nx, ny] of api.neighbors(sx, sy)) {
        if (isPassableForRoad(state, agentId, nx, ny, true)) goals.add(api.key(nx, ny));
      }
      objectives.push({ kind: "pendingStar", x: sx, y: sy, value: 46, maxCharges: 16, goals });
    }

    const unlinkedGoalsByOwner = new Map();
    for (let y = 0; y < api.GRID_H; y++) {
      for (let x = 0; x < api.GRID_W; x++) {
        const t = grid[y][x];
        if (!t || !t.ownerId || t.ownerId === agentId || !t.stable) continue;
        if (t.type !== "road" && t.type !== "hall") continue;
        if (linkedOwners.has(t.ownerId)) continue;
        if (!unlinkedGoalsByOwner.has(t.ownerId)) unlinkedGoalsByOwner.set(t.ownerId, new Set());
        const gset = unlinkedGoalsByOwner.get(t.ownerId);
        for (const [nx, ny] of api.neighbors(x, y)) {
          if (isPassableForRoad(state, agentId, nx, ny, true)) gset.add(api.key(nx, ny));
        }
      }
    }
    const pulseValue = Math.min(24, Math.floor((state.ticksRemaining || 60) / 6) * 3);
    const tradeVal = 22 + pulseValue;
    for (const [ownerId, goals] of unlinkedGoalsByOwner.entries()) {
      objectives.push({ kind: "trade", ownerId, value: tradeVal, maxCharges: 17, goals });
    }

    let bestObjMove = null;
    let bestObjRatio = 0;
    for (const obj of objectives) {
      const res = findBestRoadStep(state, agentId, myTiles, distMap, bloomSafe, obj.goals, api, true);
      if (!res) continue;
      if (obj.kind === "pendingStar") pendingStarMove = res;
      if (res.charges > obj.maxCharges) continue;
      const effCharges = Math.max(0.5, res.charges);
      let ratio = obj.value / effCharges;
      if (res.steps === 1) ratio += 55;
      if (obj.kind === "star" || obj.kind === "pendingStar") ratio *= 1.25;
      if (ratio > bestObjRatio) {
        bestObjRatio = ratio;
        bestObjMove = { type: "place", x: res.x, y: res.y, tool: "road", kind: obj.kind, charges: res.charges, steps: res.steps };
      }
    }

    // Immediate 1-click Star or FreeTown harvest ALWAYS takes top priority (prevent opponent steal!)
    if (bestObjMove && bestObjMove.steps === 1 && (bestObjMove.kind === "star" || bestObjMove.kind === "freetown")) {
      return { type: "place", x: bestObjMove.x, y: bestObjMove.y, tool: "road" };
    }

    // 1.2 FREE 0-Charge Global Ruins Bloom Salvage (+3.5 permanent pts, 0 charges spent!)
    let bestGlobalRuin = null;
    let bestGlobalRuinScore = -1e9;
    for (let y = 0; y < api.GRID_H; y++) {
      for (let x = 0; x < api.GRID_W; x++) {
        if (grid[y][x]?.type !== "ruins" || terrain[y][x] === "water") continue;
        if (state.pendingStar && state.pendingStar.x === x && state.pendingStar.y === y) continue;
        const adj = api.neighbors(x, y);
        const adjOwnBuild = adj.filter(
          ([nx, ny]) => grid[ny][nx]?.ownerId === agentId && (grid[ny][nx]?.type === "build" || grid[ny][nx]?.type === "hall")
        ).length;
        const adjEnemy = adj.filter(([nx, ny]) => grid[ny][nx]?.ownerId && grid[ny][nx]?.ownerId !== agentId).length;
        const sc = adjOwnBuild * 4 + adjEnemy * 2 + (terrain[y][x] === "fertile" ? 1 : 0);
        if (sc > bestGlobalRuinScore) {
          bestGlobalRuinScore = sc;
          bestGlobalRuin = { x, y };
        }
      }
    }
    if (bestGlobalRuin) {
      return { type: "place", x: bestGlobalRuin.x, y: bestGlobalRuin.y, tool: "bloom" };
    }

    if (bestObjMove && (bestObjRatio >= 3.0 || bestObjMove.steps === 1)) {
      return { type: "place", x: bestObjMove.x, y: bestObjMove.y, tool: "road" };
    }

    // 1.5 Unreachable Pending Star Denial (Bloom-cancel when opponent would steal +20/+5chg!)
    if (state.pendingStar && !alreadyGuardingPending && state.pendingStar.ticksLeft <= 1) {
      const { x: sx, y: sy } = state.pendingStar;
      const canWinSoon = pendingStarMove && pendingStarMove.steps <= 2;
      if (!canWinSoon && terrain[sy][sx] !== "water") {
        const cell = grid[sy][sx];
        if (!cell || !cell.ownerId) {
          let enemyClose = false;
          for (let y = Math.max(0, sy - 5); y <= Math.min(api.GRID_H - 1, sy + 5) && !enemyClose; y++) {
            for (let x = Math.max(0, sx - 5); x <= Math.min(api.GRID_W - 1, sx + 5); x++) {
              if (Math.abs(x - sx) + Math.abs(y - sy) > 5) continue;
              const ct = grid[y][x];
              if (ct && ct.ownerId && ct.ownerId !== agentId && ct.stable && (ct.type === "road" || ct.type === "hall")) {
                enemyClose = true;
                break;
              }
            }
          }
          if (enemyClose) {
            return { type: "place", x: sx, y: sy, tool: "bloom" };
          }
        }
      }
    }

    // 2. 1-Tick Pre-Starfall Charge Banking (never bank if guarding pendingStar!)
    if (
      !state.pendingStar &&
      !alreadyGuardingPending &&
      activeStars < 2 &&
      state.tick > 0 &&
      state.tick % 16 === 15 &&
      me &&
      me.charges <= 3 &&
      linkedOwners.size >= 2
    ) {
      return null;
    }

    // 3. Exact Marginal-PPC Economic Optimizer (Zero Overheat, Zero Decay, Zero Gridlock!)
    const unsupportedCount = myTiles.filter((t) => t.type === "build" && !t.supported && !t.citadelId).length;
    let bestMove = null;
    let bestVal = -1e9;

    for (const f of frontier) {
      const fk = api.key(f.x, f.y);
      const adj = api.neighbors(f.x, f.y);
      let minAdjD = Infinity;
      for (const [nx, ny] of adj) {
        const d = distMap.get(api.key(nx, ny));
        if (d !== undefined && d < minAdjD) minAdjD = d;
      }
      if (minAdjD === Infinity) continue;

      const nearWater = adj.some(([nx, ny]) => terrain[ny][nx] === "water");
      const nearRoad = adj.some(
        ([nx, ny]) => grid[ny][nx]?.ownerId === agentId && (grid[ny][nx]?.type === "road" || grid[ny][nx]?.type === "hall")
      );
      const inBloomCool = bloomCool.has(fk);
      const inBloomSafe = bloomSafe.has(fk);

      // --- Option A: ROAD ---
      const roadReach = minAdjD + 1;
      const roadLimit = ROAD_REACH_LIMIT + (inBloomSafe ? 4 : 0);
      if (roadReach <= roadLimit) {
        let val = f.terr === "water" ? 2.0 : 0.5;
        for (const [nx, ny] of adj) {
          const nt = grid[ny][nx];
          if (nt && nt.ownerId === agentId && nt.type === "build" && !nt.supported && !nt.citadelId) {
            val += nt.bloomed ? 2.0 : 1.25;
          }
        }
        if (f.terr === "water") {
          const dryWaterfrontUnlocked = adj.filter(
            ([nx, ny]) => terrain[ny][nx] !== "water" && !grid[ny][nx]
          ).length;
          val += Math.min(dryWaterfrontUnlocked, 2) * 0.35;
        } else {
          const distCenter = Math.abs(f.x - 13.5) + Math.abs(f.y - 8.5);
          if (distCenter <= 6 && roadReach <= 10) val += 0.25;
        }
        if (val > bestVal) {
          bestVal = val;
          bestMove = { type: "place", x: f.x, y: f.y, tool: "road" };
        }
      }

      if (f.terr === "water") continue;

      // --- Option B: BUILD ---
      const buildAnalysis = analyzeBuildPlacement(state, agentId, f.x, f.y, bloomCool, api);
      if (buildAnalysis.safe) {
        const buildReach = minAdjD + 2;
        const citBonusReach = buildAnalysis.formedCitadel ? 2 : 0;
        const buildLimit = BASE_REACH + (inBloomSafe ? 4 : 0) + citBonusReach;
        const isSupported = nearRoad || nearWater;

        if (buildReach <= buildLimit && (isSupported || buildAnalysis.formedCitadel || unsupportedCount < 2)) {
          let val = 0;
          if (buildAnalysis.formedCitadel) {
            val += inBloomCool ? 3.0 : 2.5;
            for (const [cx, cy] of buildAnalysis.formedCitadel) {
              if (cx === f.x && cy === f.y) continue;
              const ct = grid[cy][cx];
              const oldBase = ct.supported ? (ct.bloomed ? 2.5 : 1.75) : 0.5;
              const newBase = ct.bloomed ? 3.0 : 2.5;
              val += newBase - oldBase;
            }
          } else if (isSupported) {
            val += inBloomCool ? 2.5 : 1.75;
          } else {
            val += 0.5 - 1.5;
          }
          if (nearWater) val += 1.5;

          if (!buildAnalysis.formedCitadel && isSupported) {
            const touchesCit = adj.some(([nx, ny]) => grid[ny][nx]?.ownerId === agentId && grid[ny][nx]?.citadelId);
            if (!touchesCit) {
              const adjUnfused = adj.filter(
                ([nx, ny]) => grid[ny][nx]?.ownerId === agentId && grid[ny][nx]?.type === "build" && !grid[ny][nx]?.citadelId
              ).length;
              if (adjUnfused === 1 && nearRoad) val += 0.35;
              else if (adjUnfused === 2 && nearRoad) val += 0.55;
            }
          }

          if (val > bestVal) {
            bestVal = val;
            bestMove = { type: "place", x: f.x, y: f.y, tool: "build" };
          }
        }
      }

      // --- Option C: BLOOM ---
      const adjOwnBuildOrHall = adj.some(
        ([nx, ny]) => grid[ny][nx]?.ownerId === agentId && (grid[ny][nx]?.type === "build" || grid[ny][nx]?.type === "hall")
      );
      let bloomVal = adjOwnBuildOrHall ? (f.terr === "fertile" ? 2.5 : 2.0) : 0.5;
      const coolR = f.terr === "fertile" ? 2 : 1;
      for (let dy = -coolR; dy <= coolR; dy++) {
        for (let dx = -coolR; dx <= coolR; dx++) {
          const md = Math.abs(dx) + Math.abs(dy);
          if (md === 0 || md > coolR) continue;
          const bx = f.x + dx;
          const by = f.y + dy;
          if (!api.inBounds(bx, by)) continue;
          const bt = grid[by][bx];
          if (!bt || bt.ownerId !== agentId || bt.type !== "build") continue;
          if (bloomCool.has(api.key(bx, by))) continue;
          if (bt.citadelId) bloomVal += 0.5;
          else if (bt.supported) bloomVal += 0.75;
        }
      }
      if (f.terr === "fertile" && adjOwnBuildOrHall) bloomVal += 0.25;

      if (bloomVal > bestVal) {
        bestVal = bloomVal;
        bestMove = { type: "place", x: f.x, y: f.y, tool: "bloom" };
      }
    }

    return bestMove;
  },
};
