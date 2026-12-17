// Gen 3 Candidate B — "HyperSiphon":
// Exact Sim-Clock Charge Mirroring + Zero-Ping-Pong Permanent Pier/Citadel/Bloom Engine +
// Rival-Pod Free-Ruin Lockout + Endgame Multi-Ruin Bloom Cascade Optimizer

const matchMem = new WeakMap();

export default {
  name: "HyperSiphon",

  chooseMove(state, agent, rng, api) {
    const { GRID_W, GRID_H, inBounds, neighbors, key } = api;
    const { grid, terrain } = state;
    const myId = agent.id;
    const me = state.builders[myId];
    if (!me || state.phase !== "playing") return null;

    // -------------------------------------------------------------------------
    // 0. EXACT SIM-CLOCK CHARGE MIRROR (matches sprawl.js syncCharges + elo-arena.js!)
    // -------------------------------------------------------------------------
    let mem = matchMem.get(state);
    if (!mem) {
      mem = {
        lastTick: -1,
        subInTick: 0,
        waitedForHall: false,
        waitReason: null,
        hadMyHall: false,
        knownEnemyHalls: new Set(),
        spawnedNextToMe: new Set(),
        deducedRivals: new Set(),
      };
      matchMem.set(state, mem);
    }
    if (state.tick !== mem.lastTick) {
      mem.lastTick = state.tick;
      mem.subInTick = 0;
    } else {
      mem.subInTick += 1;
    }

    const usingSimClock = me.lastChargeAt > 0 && me.lastChargeAt < 1e9;
    const simNow = usingSimClock
      ? 1_000_000 + (state.tick * 3 + mem.subInTick + 1) * 500
      : state.tick === 0 && me.charges === 5
      ? 1_000_000 + (mem.subInTick + 1) * 500
      : Date.now();

    let realCharges = me.charges;
    let effLastAt = me.lastChargeAt;
    if (realCharges >= 5) {
      realCharges = 5;
      effLastAt = simNow;
    } else if (simNow > effLastAt) {
      const gained = Math.floor((simNow - effLastAt) / me.rechargeMs);
      if (gained > 0) {
        realCharges = Math.min(5, realCharges + gained);
        effLastAt = realCharges >= 5 ? simNow : effLastAt + gained * me.rechargeMs;
      }
    }
    const msUntilNextCharge =
      realCharges >= 5 ? 0 : Math.max(0, effLastAt + me.rechargeMs - simNow);

    // -------------------------------------------------------------------------
    // 1. SINGLE-PASS BOARD SCAN
    // -------------------------------------------------------------------------
    let myHall = null;
    const myTiles = [];
    const enemyHalls = [];
    const enemyTiles = [];
    const ruins = [];
    const stars = [];
    const freeTowns = [];
    const bloomCool = new Set();
    const bloomSafe = new Set();
    let maxUnstableDecay = -1;
    let maxHeat = 0;

    for (let y = 0; y < GRID_H; y++) {
      for (let x = 0; x < GRID_W; x++) {
        const t = grid[y][x];
        if (!t) continue;
        if (t.type === "bloom") {
          const fert = terrain[y][x] === "fertile";
          const coolR = fert ? 2 : 1;
          const reachR = fert ? 3 : 2;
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
        if (t.ownerId) {
          if (!t.stable && t.type !== "hall" && t.type !== "bloom") {
            const d = t.decay || 0;
            if (d > maxUnstableDecay) maxUnstableDecay = d;
          }
          if (t.overdense && (t.heat || 0) > maxHeat) {
            maxHeat = t.heat || 0;
          }
        }
        if (t.ownerId === myId) {
          myTiles.push(t);
          if (t.type === "hall") myHall = t;
        } else if (t.ownerId) {
          enemyTiles.push(t);
          if (t.type === "hall") enemyHalls.push(t);
        } else {
          if (t.type === "ruins") ruins.push(t);
          else if (t.type === "star") stars.push(t);
          else if (t.type === "freetown") freeTowns.push(t);
        }
      }
    }

    if (myHall) {
      if (mem.hadMyHall) {
        for (const eh of enemyHalls) {
          if (!mem.knownEnemyHalls.has(eh.ownerId)) {
            const d = Math.abs(eh.x - myHall.x) + Math.abs(eh.y - myHall.y);
            if (d <= 2) mem.spawnedNextToMe.add(eh.ownerId);
          }
        }
      }
      mem.hadMyHall = true;
    }
    for (const eh of enemyHalls) mem.knownEnemyHalls.add(eh.ownerId);

    const remSubsThisTick = Math.max(0, 2 - mem.subInTick);
    let subStepsUntilNextRuin = 99;
    if (ruins.length > 0) {
      subStepsUntilNextRuin = 0;
    } else {
      const effDecay = maxHeat >= 2 ? 3 : maxUnstableDecay;
      if (effDecay >= 3) {
        subStepsUntilNextRuin = remSubsThisTick + 1;
      } else if (effDecay >= 0) {
        subStepsUntilNextRuin = remSubsThisTick + 1 + (3 - effDecay) * 3;
      }
    }

    const canSpendPaid =
      realCharges >= 2 ||
      (realCharges === 1 && msUntilNextCharge <= Math.max(1, subStepsUntilNextRuin) * 500);

    const isNearWater = (x, y) =>
      neighbors(x, y).some(([nx, ny]) => terrain[ny][nx] === "water");

    const minEnemyDist = (x, y) => {
      if (enemyTiles.length === 0) return 99;
      let best = 99;
      for (const et of enemyTiles) {
        const d = Math.abs(et.x - x) + Math.abs(et.y - y);
        if (d < best) best = d;
      }
      return best;
    };

    const scoreByOwner = new Map();
    for (const entry of state.leaderboard) scoreByOwner.set(entry.id, entry.score || 0);
    const myScore = scoreByOwner.get(myId) || 0;

    let enemyHallsAdjacent = false;
    if (enemyHalls.length >= 2) {
      for (let i = 0; i < enemyHalls.length; i++) {
        for (let j = i + 1; j < enemyHalls.length; j++) {
          const d =
            Math.abs(enemyHalls[i].x - enemyHalls[j].x) +
            Math.abs(enemyHalls[i].y - enemyHalls[j].y);
          if (d <= 2) enemyHallsAdjacent = true;
        }
      }
    }

    const teleportRivals = new Set();
    const dangerousRivals = new Set();
    let maxEnemyScore = 0;
    for (const [oid, b] of Object.entries(state.builders)) {
      if (oid === myId) continue;
      const es = scoreByOwner.get(oid) || 0;
      if (es > maxEnemyScore) maxEnemyScore = es;
      const hasUnstable = enemyTiles.some((et) => et.ownerId === oid && !et.stable);
      const isTeleporter =
        hasUnstable ||
        (b.salvaged || 0) >= 3 ||
        (state.tick <= 2 && (b.salvaged || 0) >= 2) ||
        mem.spawnedNextToMe.has(oid) ||
        mem.deducedRivals.has(oid);
      if (isTeleporter) teleportRivals.add(oid);
      if (isTeleporter || (es >= 75 && es >= myScore - 15)) {
        dangerousRivals.add(oid);
      }
    }
    const hasGlobalRival =
      teleportRivals.size > 0 || enemyHallsAdjacent || mem.spawnedNextToMe.size > 0;

    // -------------------------------------------------------------------------
    // PHASE 0: OPTIMAL TURN-1 HALL PLACEMENT (RIVER-FACING + OPEN-CORNER DIAGONAL!)
    // -------------------------------------------------------------------------
    if (!myHall) {
      if (enemyHalls.length === 0 && !mem.waitedForHall) {
        mem.waitedForHall = true;
        mem.waitReason = "empty";
        return null;
      }

      let adjacentHallPair = null;
      if (enemyHalls.length >= 2) {
        for (let i = 0; i < enemyHalls.length; i++) {
          for (let j = i + 1; j < enemyHalls.length; j++) {
            const d =
              Math.abs(enemyHalls[i].x - enemyHalls[j].x) +
              Math.abs(enemyHalls[i].y - enemyHalls[j].y);
            if (d === 1) adjacentHallPair = [enemyHalls[i], enemyHalls[j]];
          }
        }
      }

      const ownerTileCount = new Map();
      for (const et of enemyTiles) {
        ownerTileCount.set(et.ownerId, (ownerTileCount.get(et.ownerId) || 0) + 1);
      }

      // Wait 1 sub-step only if zero halls exist yet
      const isRoadPassable = (rx, ry) => {
        if (!inBounds(rx, ry)) return false;
        const c = grid[ry][rx];
        if (!c) return true;
        if (c.type === "hall" || c.type === "star" || c.type === "freetown") return false;
        if (c.ownerId && c.stable) return false;
        return true;
      };

      const wfDist = Array.from({ length: GRID_H }, () => Array(GRID_W).fill(99));
      const wfQ = [];
      for (let y = 0; y < GRID_H; y++) {
        for (let x = 0; x < GRID_W; x++) {
          if (terrain[y][x] !== "water" && !grid[y][x] && isNearWater(x, y)) {
            wfDist[y][x] = 0;
            wfQ.push([x, y]);
          }
        }
      }
      let qHead = 0;
      while (qHead < wfQ.length) {
        const [cx, cy] = wfQ[qHead++];
        const cd = wfDist[cy][cx];
        if (cd >= 8) continue;
        for (const [nx, ny] of neighbors(cx, cy)) {
          if (wfDist[ny][nx] <= cd + 1) continue;
          if (!isRoadPassable(nx, ny)) continue;
          wfDist[ny][nx] = cd + 1;
          wfQ.push([nx, ny]);
        }
      }

      let bestMove = null;
      let bestScore = -1e9;
      for (let y = 0; y < GRID_H; y++) {
        for (let x = 0; x < GRID_W; x++) {
          if (terrain[y][x] === "water") continue;
          const cell = grid[y][x];
          if (cell && (cell.ownerId || cell.type === "star" || cell.type === "freetown")) continue;

          const adj = neighbors(x, y);
          const adjEnemyHalls = adj.filter(
            ([nx, ny]) => grid[ny][nx]?.type === "hall" && grid[ny][nx]?.ownerId !== myId
          );

          const onRuin = cell?.type === "ruins" ? 1 : 0;
          const nearW = isNearWater(x, y) ? 1 : 0;
          const adjRuins = adj.filter(([nx, ny]) => grid[ny][nx]?.type === "ruins").length;

          let minAdjWfDist = nearW ? 0 : 99;
          for (const [nx, ny] of adj) {
            if (wfDist[ny][nx] + 1 < minAdjWfDist) minAdjWfDist = wfDist[ny][nx] + 1;
          }

          let nearbyWaterfrontOpen = 0;
          let nearbyFertileNearWater = 0;
          let nearbyWildBloomWater = 0;
          for (let dy = -3; dy <= 3; dy++) {
            for (let dx = -3; dx <= 3; dx++) {
              const md = Math.abs(dx) + Math.abs(dy);
              if (md > 0 && md <= 3 && inBounds(x + dx, y + dy)) {
                const tx = x + dx;
                const ty = y + dy;
                if (terrain[ty][tx] !== "water" && !grid[ty][tx] && isNearWater(tx, ty)) {
                  nearbyWaterfrontOpen++;
                  if (bloomCool.has(key(tx, ty))) nearbyWildBloomWater++;
                }
                if (terrain[ty][tx] === "fertile" && !grid[ty][tx] && md <= 2) {
                  nearbyFertileNearWater++;
                }
              }
            }
          }

          const ruinPenalty = onRuin * 140 + adjRuins * 35;

          let pairBonus = 0;
          if (adjacentHallPair && adjEnemyHalls.length === 1) {
            const [hx, hy] = adjEnemyHalls[0];
            const linkedHall = grid[hy][hx];
            const other =
              adjacentHallPair[0].x === hx && adjacentHallPair[0].y === hy
                ? adjacentHallPair[1]
                : adjacentHallPair[0];
            const linkedB = state.builders[linkedHall.ownerId];
            const otherB = state.builders[other.ownerId];
            const linkedIsTele =
              teleportRivals.has(linkedHall.ownerId) || (linkedB?.salvaged || 0) >= 1;
            const otherIsTele =
              teleportRivals.has(other.ownerId) || (otherB?.salvaged || 0) >= 1;
            const linkedExpanded =
              (ownerTileCount.get(linkedHall.ownerId) || 0) >= 2 && !linkedIsTele;
            const otherExpanded =
              (ownerTileCount.get(other.ownerId) || 0) >= 2 && !otherIsTele;

            const dx = Math.abs(x - other.x);
            const dy = Math.abs(y - other.y);
            const isDiagonal = dx === 1 && dy === 1;
            const isOpposite = dx + dy === 2 && (dx === 2 || dy === 2);

            let openCorner = false;
            if (isDiagonal) {
              const cx = x + other.x - hx;
              const cy = y + other.y - hy;
              openCorner = isRoadPassable(cx, cy);
            }

            if ((linkedIsTele && !otherIsTele) || (otherExpanded && !linkedExpanded)) {
              pairBonus = openCorner ? -100 : -380;
            } else if ((!linkedIsTele && otherIsTele) || (linkedExpanded && !otherExpanded)) {
              pairBonus = openCorner ? 175 : isOpposite ? 100 : 40;
            } else {
              pairBonus = openCorner ? 130 : isOpposite ? -10 : -150;
            }
          }

          let minOtherHallDist = 20;
          for (const eh of enemyHalls) {
            const d = Math.abs(eh.x - x) + Math.abs(eh.y - y);
            if (d > 1 && d < minOtherHallDist) minOtherHallDist = d;
          }

          const riverAccessScore =
            minAdjWfDist === 0
              ? 70
              : minAdjWfDist === 1
              ? 44
              : minAdjWfDist === 2
              ? 22
              : -Math.min(minAdjWfDist, 8) * 10;

          const sc =
            adjEnemyHalls.length * 1000 -
            ruinPenalty +
            pairBonus +
            riverAccessScore +
            Math.min(nearbyWaterfrontOpen, 7) * 9 +
            Math.min(nearbyFertileNearWater, 3) * 6 +
            nearbyWildBloomWater * 7 -
            (adjacentHallPair ? 0 : minOtherHallDist * 5) +
            (terrain[y][x] === "fertile" ? 5 : 0) +
            rng() * 0.01;

          if (sc > bestScore) {
            bestScore = sc;
            bestMove = { type: "place", x, y, tool: "build" };
          }
        }
      }
      return bestMove;
    }

    // -------------------------------------------------------------------------
    // 2. EXACT REACH DIJKSTRA (matches sprawl.js L403-429!)
    // -------------------------------------------------------------------------
    const reachDist = new Map();
    {
      const dq = [{ x: myHall.x, y: myHall.y, d: 0 }];
      reachDist.set(key(myHall.x, myHall.y), 0);
      for (const t of myTiles) {
        if (t.isOutpost) {
          reachDist.set(key(t.x, t.y), 2);
          dq.push({ x: t.x, y: t.y, d: 2 });
        }
      }
      while (dq.length > 0) {
        dq.sort((a, b) => a.d - b.d);
        const cur = dq.shift();
        if (cur.d > (reachDist.get(key(cur.x, cur.y)) ?? Infinity)) continue;
        if (cur.d >= 22) continue;
        for (const [nx, ny] of neighbors(cur.x, cur.y)) {
          const nt = grid[ny][nx];
          if (!nt || nt.ownerId !== myId) continue;
          const step = nt.type === "road" || nt.type === "hall" ? 1 : 2;
          const nd = cur.d + step;
          const nk = key(nx, ny);
          if (nd < (reachDist.get(nk) ?? Infinity)) {
            reachDist.set(nk, nd);
            dq.push({ x: nx, y: ny, d: nd });
          }
        }
      }
    }

    const connected = new Set(reachDist.keys());

    const touchesConnected = (x, y) =>
      neighbors(x, y).some(([nx, ny]) => connected.has(key(nx, ny)));

    const minNeighborReach = (x, y) => {
      let best = Infinity;
      for (const [nx, ny] of neighbors(x, y)) {
        const d = reachDist.get(key(nx, ny));
        if (d !== undefined && d < best) best = d;
      }
      return best;
    };

    const wouldBuildBeStable = (x, y, willFormCitadel = false) => {
      const md = minNeighborReach(x, y);
      if (md === Infinity) return false;
      const newDist = md + 2;
      const limit = 6 + (bloomSafe.has(key(x, y)) ? 4 : 0) + (willFormCitadel ? 2 : 0);
      return newDist <= limit;
    };

    const analyzeBuildCitadelAndOverheat = (x, y) => {
      let citadelBonus = 0;
      let formsCitadel = false;
      let causesOverheat = false;
      let creates3of4Citadel = false;
      let fourthIsWaterfront = false;

      const offsets = [
        [0, 0],
        [-1, 0],
        [0, -1],
        [-1, -1],
      ];
      for (const [ox, oy] of offsets) {
        const bx = x + ox;
        const by = y + oy;
        if (bx < 0 || by < 0 || bx >= GRID_W - 1 || by >= GRID_H - 1) continue;
        const coords = [
          [bx, by],
          [bx + 1, by],
          [bx, by + 1],
          [bx + 1, by + 1],
        ];
        let ownUnfusedCount = 0;
        let openFourth = null;
        let validBlock = true;
        for (const [cx, cy] of coords) {
          if (cx === x && cy === y) continue;
          const ct = grid[cy][cx];
          if (ct && ct.ownerId === myId && ct.type === "build" && !ct.citadelId) {
            ownUnfusedCount++;
          } else if (!ct && terrain[cy][cx] !== "water" && !openFourth) {
            openFourth = [cx, cy];
          } else {
            validBlock = false;
            break;
          }
        }
        if (!validBlock) continue;

        const hasRoad = coords.some(([cx, cy]) =>
          neighbors(cx, cy).some(
            ([nx, ny]) =>
              grid[ny][nx]?.ownerId === myId &&
              (grid[ny][nx]?.type === "road" || grid[ny][nx]?.type === "hall")
          )
        );
        if (!hasRoad) continue;

        const touchesExistingCit = coords.some(([cx, cy]) =>
          neighbors(cx, cy).some(([nx, ny]) => {
            const nt = grid[ny][nx];
            return nt && nt.ownerId === myId && Boolean(nt.citadelId);
          })
        );

        if (ownUnfusedCount === 3) {
          formsCitadel = true;
          if (touchesExistingCit) causesOverheat = true;
          for (const [cx, cy] of coords) {
            if (cx === x && cy === y) continue;
            const ct = grid[cy][cx];
            const cBloomed = bloomCool.has(key(cx, cy));
            const oldBase = ct.supported ? (cBloomed ? 2.5 : 1.75) : 0.5;
            const newBase = cBloomed ? 3.0 : 2.5;
            citadelBonus += newBase - oldBase;
          }
          break;
        } else if (ownUnfusedCount === 2 && openFourth && !touchesExistingCit) {
          creates3of4Citadel = true;
          if (isNearWater(openFourth[0], openFourth[1])) fourthIsWaterfront = true;
        }
      }

      if (!causesOverheat) {
        const adjSelf = neighbors(x, y);
        const selfAdjBuilds = adjSelf.filter(
          ([nx, ny]) => grid[ny][nx]?.type === "build" || grid[ny][nx]?.type === "hall"
        ).length;
        const selfCooled = bloomCool.has(key(x, y)) || isNearWater(x, y);
        if (!selfCooled && selfAdjBuilds >= 3) causesOverheat = true;

        if (!causesOverheat) {
          for (const [nx, ny] of adjSelf) {
            const nt = grid[ny][nx];
            if (!nt || nt.ownerId !== myId || nt.type !== "build") continue;
            const nCooled = bloomCool.has(key(nx, ny)) || isNearWater(nx, ny);
            if (nCooled) continue;
            const nAdjB = neighbors(nx, ny).filter(([ax, ay]) => {
              if (ax === x && ay === y) return true;
              const at = grid[ay][ax];
              return at?.type === "build" || at?.type === "hall";
            }).length;
            if (nAdjB >= 3) {
              causesOverheat = true;
              break;
            }
          }
        }
      }

      return { formsCitadel, citadelBonus, causesOverheat, creates3of4Citadel, fourthIsWaterfront };
    };

    const wouldMakeTwoBuilds = (x, y) => {
      const seen = new Set([key(x, y)]);
      const bq = [[x, y]];
      while (bq.length > 0) {
        const [cx, cy] = bq.shift();
        for (const [nx, ny] of neighbors(cx, cy)) {
          const nk = key(nx, ny);
          if (seen.has(nk)) continue;
          const nt = grid[ny][nx];
          if (nt && nt.ownerId === myId && !connected.has(nk) && nt.type !== "bloom") {
            seen.add(nk);
            if (nt.type === "build") return true;
            bq.push([nx, ny]);
          }
        }
      }
      return false;
    };

    const linkedOwners = new Set();
    for (const t of myTiles) {
      if (!t.stable || (t.type !== "road" && t.type !== "hall")) continue;
      for (const [nx, ny] of neighbors(t.x, t.y)) {
        const nt = grid[ny][nx];
        if (
          nt?.ownerId &&
          nt.ownerId !== myId &&
          nt.stable &&
          (nt.type === "road" || nt.type === "hall")
        ) {
          linkedOwners.add(nt.ownerId);
        }
      }
    }

    let tileScoreFloat = 0;
    let myUnsupportedBuilds = 0;
    for (const t of myTiles) {
      if (t.type === "hall") tileScoreFloat += 5;
      else if (t.type === "build") {
        if (t.citadelId) tileScoreFloat += t.bloomed ? 3 : 2.5;
        else if (t.supported) tileScoreFloat += t.bloomed ? 2.5 : 1.75;
        else {
          tileScoreFloat += 0.5;
          myUnsupportedBuilds++;
        }
        if (t.isPier) tileScoreFloat += 1.5;
      } else if (t.type === "bloom") {
        const adjOwnBuild = neighbors(t.x, t.y).some(
          ([nx, ny]) =>
            grid[ny][nx]?.ownerId === myId &&
            (grid[ny][nx]?.type === "build" || grid[ny][nx]?.type === "hall")
        );
        tileScoreFloat += adjOwnBuild ? (terrain[t.y][t.x] === "fertile" ? 2.5 : 2) : 0.5;
      } else if (t.type === "road") {
        tileScoreFloat += terrain[t.y][t.x] === "water" ? 2 : 0.5;
      }
    }
    const bonusFloat =
      linkedOwners.size * 15 +
      (me.starsHarvested || 0) * 20 +
      (me.federations || 0) * 15 +
      (me.salvaged || 0) * 3 +
      (me.tradePulses || 0) * 3 -
      (me.overheatsSuffered || 0) * 3;
    const myExactScore = tileScoreFloat + bonusFloat;
    const neededToWin = 159.5 - myExactScore;

    const canPlaceAt = (x, y, tool) => {
      if (!inBounds(x, y)) return false;
      if (terrain[y][x] === "water" && tool !== "road") return false;
      const cell = grid[y][x];
      if (!cell) return true;
      if (cell.type === "hall" || cell.type === "star" || cell.type === "freetown") return false;
      if (cell.ownerId === myId && cell.type === tool) return false;
      if (cell.ownerId && cell.ownerId !== myId && cell.stable) return false;
      return true;
    };

    const dormantBloomActivationBonus = (x, y) => {
      let bonus = 0;
      for (const [nx, ny] of neighbors(x, y)) {
        const bt = grid[ny][nx];
        if (!bt || bt.ownerId !== myId || bt.type !== "bloom") continue;
        const alreadyActive = neighbors(nx, ny).some(
          ([bx, by]) =>
            grid[by][bx]?.ownerId === myId &&
            (grid[by][bx]?.type === "build" || grid[by][bx]?.type === "hall")
        );
        if (!alreadyActive) bonus += terrain[ny][nx] === "fertile" ? 2.0 : 1.5;
      }
      return bonus;
    };

    const evalBuildDelta = (x, y) => {
      if (!canPlaceAt(x, y, "build")) return null;
      const cell = grid[y][x];
      const isRuin = cell?.type === "ruins";
      let ownPenalty = 0;
      if (cell && cell.ownerId === myId) {
        if (cell.type === "road") ownPenalty = 0.5;
        else return null;
      }

      const nearW = isNearWater(x, y);
      const cooled = bloomCool.has(key(x, y));
      const connRoad = neighbors(x, y).some(
        ([nx, ny]) =>
          grid[ny][nx]?.ownerId === myId &&
          (grid[ny][nx]?.type === "road" || grid[ny][nx]?.type === "hall")
      );
      const supported = nearW || connRoad;
      const cit = analyzeBuildCitadelAndOverheat(x, y);

      const selfBase = cit.formsCitadel
        ? cooled
          ? 3.0
          : 2.5
        : supported
        ? cooled
          ? 2.5
          : 1.75
        : 0.5;
      const pierBonus = nearW ? 1.5 : 0;
      const dormant = dormantBloomActivationBonus(x, y);
      const delta =
        (isRuin ? 3.0 : 0) + selfBase + pierBonus + cit.citadelBonus + dormant - ownPenalty;

      return {
        delta,
        formsCitadel: cit.formsCitadel,
        citadelBonus: cit.citadelBonus,
        creates3of4Citadel: cit.creates3of4Citadel,
        fourthIsWaterfront: cit.fourthIsWaterfront,
        causesOverheat: cit.causesOverheat,
        supported,
        nearW,
        stable: wouldBuildBeStable(x, y, cit.formsCitadel),
      };
    };

    const evalBloomDelta = (x, y, includeFutureRuins = false) => {
      const cell = grid[y][x];
      const isRuin = cell?.type === "ruins";
      let delta = isRuin ? 3.0 : 0;

      if (cell && cell.ownerId === myId) {
        if (cell.type === "road") delta -= terrain[y][x] === "water" ? 2 : 0.5;
        else return { delta: -999, newBloomsCount: 0, newlyCooledCount: 0, permCooled: 0 };
      }

      const newBlooms = [[x, y]];
      if (isRuin) {
        for (const [nx, ny] of neighbors(x, y)) {
          if (grid[ny][nx]?.type === "ruins") newBlooms.push([nx, ny]);
        }
      }

      const newlyCooledKeys = new Set();
      let permCooled = 0;
      for (const [bx, by] of newBlooms) {
        const adjOwnBuild = neighbors(bx, by).some(
          ([nx, ny]) =>
            grid[ny][nx]?.ownerId === myId &&
            (grid[ny][nx]?.type === "build" || grid[ny][nx]?.type === "hall")
        );
        const adjFarmRuin =
          includeFutureRuins &&
          neighbors(bx, by).some(
            ([nx, ny]) =>
              grid[ny][nx]?.type === "ruins" &&
              isNearWater(nx, ny) &&
              !newBlooms.some(([nbx, nby]) => nbx === nx && nby === ny)
          );
        const fert = terrain[by][bx] === "fertile";
        delta += adjOwnBuild || adjFarmRuin ? (fert ? 2.5 : 2.0) : 0.5;

        const rad = fert ? 2 : 1;
        for (let dy = -rad; dy <= rad; dy++) {
          for (let dx = -rad; dx <= rad; dx++) {
            const md = Math.abs(dx) + Math.abs(dy);
            if (md > 0 && md <= rad && inBounds(bx + dx, by + dy)) {
              const tx = bx + dx;
              const ty = by + dy;
              const tk = key(tx, ty);
              if (bloomCool.has(tk) || newlyCooledKeys.has(tk)) continue;
              const nt = grid[ty][tx];
              if (nt?.ownerId === myId && nt.type === "build") {
                newlyCooledKeys.add(tk);
                delta += nt.citadelId ? 0.5 : 0.75;
                if (nt.stable) permCooled++;
              } else if (
                includeFutureRuins &&
                nt?.type === "ruins" &&
                isNearWater(tx, ty) &&
                !newBlooms.some(([nbx, nby]) => nbx === tx && nby === ty)
              ) {
                newlyCooledKeys.add(tk);
                delta += 0.75;
              }
            }
          }
        }
      }

      return {
        delta,
        newBloomsCount: newBlooms.length,
        newlyCooledCount: newlyCooledKeys.size,
        permCooled,
      };
    };

    const canSafelyLink = (ownerId, allowDangerousForLethal = false) => {
      const eScore = scoreByOwner.get(ownerId) || 0;
      if (
        allowDangerousForLethal &&
        myExactScore + 15.5 >= 159.5 &&
        myExactScore + 15.5 > eScore + 15.5
      ) {
        return true;
      }
      if (dangerousRivals.has(ownerId)) return false;
      return eScore < 132;
    };

    const touchesUnstableFarm = (x, y) =>
      neighbors(x, y).some(([nx, ny]) => {
        const nt = grid[ny][nx];
        return nt && nt.ownerId === myId && !connected.has(key(nx, ny)) && nt.type !== "bloom";
      });

    const isWaterfrontFarmTile = (x, y) => {
      const t = grid[y][x];
      if (!t || !isNearWater(x, y)) return false;
      return (t.ownerId === myId && t.type === "build") || t.type === "ruins";
    };

    const waterfrontRuins = ruins.filter((r) => isNearWater(r.x, r.y));
    const dryRuins = ruins.filter((r) => !isNearWater(r.x, r.y));
    const myPermanentPiers = myTiles.filter(
      (t) => t.stable && t.type === "build" && isNearWater(t.x, t.y)
    );
    const myUnstableFarmTiles = myTiles.filter(
      (t) => !connected.has(key(t.x, t.y)) && (t.type === "build" || t.type === "road")
    );
    const cyclingPool = myUnstableFarmTiles.length + ruins.length;
    const isEndgame = neededToWin <= 45 || maxEnemyScore >= 122 || state.tick >= 10;
    const isHardEndgame =
      neededToWin <= 36 || (maxEnemyScore >= 132 && neededToWin <= 52);
    const estActionsLeft = Math.max(1, Math.ceil(neededToWin / 4.5));

    // -------------------------------------------------------------------------
    // PHASE 1: EXACT FULL-SPECTRUM LETHAL SOLVER (neededToWin <= 24!)
    // -------------------------------------------------------------------------
    if (neededToWin <= 24 && realCharges >= 1) {
      let bestLethal = null;
      let bestLethalGain = neededToWin - 1e-6;

      const checkedRoad = new Set();
      for (const t of myTiles) {
        if (!t.stable || (t.type !== "road" && t.type !== "hall")) continue;
        for (const [nx, ny] of neighbors(t.x, t.y)) {
          const nk = key(nx, ny);
          if (checkedRoad.has(nk)) continue;
          checkedRoad.add(nk);
          if (!canPlaceAt(nx, ny, "road")) continue;
          const cell = grid[ny][nx];
          if (cell?.ownerId === myId) continue;
          const isRuin = cell?.type === "ruins";
          let gain = (terrain[ny][nx] === "water" ? 2.0 : 0.5) + (isRuin ? 3.0 : 0);
          let maxLinkedEnemyAfter = -1;
          const newlyLinked = new Set();
          for (const [tx, ty] of neighbors(nx, ny)) {
            const tt = grid[ty][tx];
            if (!tt) continue;
            if (tt.type === "star") gain += 22.0;
            else if (tt.type === "freetown" && tt.prevOwnerId !== myId) gain += 16.75;
            else if (
              tt.ownerId &&
              tt.ownerId !== myId &&
              tt.stable &&
              (tt.type === "road" || tt.type === "hall") &&
              !linkedOwners.has(tt.ownerId) &&
              !newlyLinked.has(tt.ownerId)
            ) {
              newlyLinked.add(tt.ownerId);
              gain += 15;
              const es = (scoreByOwner.get(tt.ownerId) || 0) + 15;
              if (es > maxLinkedEnemyAfter) maxLinkedEnemyAfter = es;
            }
          }
          if (gain >= neededToWin && Math.round(myExactScore + gain) > maxLinkedEnemyAfter) {
            if (gain > bestLethalGain) {
              bestLethalGain = gain;
              bestLethal = { type: "place", x: nx, y: ny, tool: "road" };
            }
          }
        }
      }

      for (const r of ruins) {
        const { x, y } = r;
        const bRes = evalBuildDelta(x, y);
        if (bRes && bRes.delta >= neededToWin && bRes.delta > bestLethalGain) {
          bestLethalGain = bRes.delta;
          bestLethal = { type: "place", x, y, tool: "build" };
        }
        const bloomRes = evalBloomDelta(x, y, false);
        if (bloomRes.delta >= neededToWin && bloomRes.delta > bestLethalGain) {
          bestLethalGain = bloomRes.delta;
          bestLethal = { type: "place", x, y, tool: "bloom" };
        }
        if (3.5 >= neededToWin && 3.5 > bestLethalGain) {
          bestLethalGain = 3.5;
          bestLethal = { type: "place", x, y, tool: "road" };
        }
      }

      if (!bestLethal && neededToWin <= 13.0) {
        for (let y = 0; y < GRID_H; y++) {
          for (let x = 0; x < GRID_W; x++) {
            if (terrain[y][x] === "water") continue;
            const cell = grid[y][x];
            if (cell && cell.type === "ruins") continue;
            if (cell && (cell.type === "hall" || cell.type === "star" || cell.type === "freetown")) continue;
            if (cell && cell.ownerId && cell.ownerId !== myId && cell.stable) continue;
            if (cell && cell.ownerId === myId && cell.type !== "road") continue;

            const bRes = evalBuildDelta(x, y);
            if (bRes && bRes.delta >= neededToWin && bRes.delta > bestLethalGain) {
              bestLethalGain = bRes.delta;
              bestLethal = { type: "place", x, y, tool: "build" };
            }

            const br = evalBloomDelta(x, y, false);
            if (br.delta >= neededToWin && br.delta > bestLethalGain) {
              bestLethalGain = br.delta;
              bestLethal = { type: "place", x, y, tool: "bloom" };
            }
          }
        }
      }

      if (bestLethal) return bestLethal;
    }

    // -------------------------------------------------------------------------
    // PHASE 2: INSTANT 1-STEP SUPER HARVEST (Star, Enemy Free Town, Safe Trade Link)
    // -------------------------------------------------------------------------
    {
      let bestInstant = null;
      let bestVal = 0;
      const checked = new Set();
      for (const t of myTiles) {
        if (!t.stable || (t.type !== "road" && t.type !== "hall")) continue;
        for (const [nx, ny] of neighbors(t.x, t.y)) {
          const nk = key(nx, ny);
          if (checked.has(nk)) continue;
          checked.add(nk);
          if (!canPlaceAt(nx, ny, "road")) continue;
          if (grid[ny][nx]?.ownerId === myId) continue;

          const isRuin = grid[ny][nx]?.type === "ruins";
          let val = (terrain[ny][nx] === "water" ? 2 : 0.5) + (isRuin ? 3 : 0);
          let hasBigTarget = false;

          for (const [tx, ty] of neighbors(nx, ny)) {
            const tt = grid[ty][tx];
            if (!tt) continue;
            if (tt.type === "star") {
              val += 22.0;
              hasBigTarget = true;
            } else if (tt.type === "freetown" && tt.prevOwnerId !== myId) {
              val += 16.5;
              hasBigTarget = true;
            } else if (
              tt.ownerId &&
              tt.ownerId !== myId &&
              tt.stable &&
              (tt.type === "road" || tt.type === "hall") &&
              !linkedOwners.has(tt.ownerId) &&
              canSafelyLink(tt.ownerId, false)
            ) {
              val += 15 + (state.tick < 6 ? 8 : 4);
              hasBigTarget = true;
            }
          }
          if (hasBigTarget && val > bestVal) {
            if (isRuin || canSpendPaid) {
              bestVal = val;
              bestInstant = { type: "place", x: nx, y: ny, tool: "road" };
            }
          }
        }
      }
      if (bestInstant) return bestInstant;
    }

    // -------------------------------------------------------------------------
    // PHASE 2.5: PENDING-STAR CANCELLATION AGAINST RIVALS
    // -------------------------------------------------------------------------
    if (state.pendingStar && state.pendingStar.ticksLeft <= 1 && canSpendPaid) {
      const { x: sx, y: sy } = state.pendingStar;
      const myRoadAdj = neighbors(sx, sy).some(
        ([nx, ny]) =>
          grid[ny][nx]?.ownerId === myId &&
          grid[ny][nx]?.stable &&
          (grid[ny][nx]?.type === "road" || grid[ny][nx]?.type === "hall")
      );
      if (!myRoadAdj && canPlaceAt(sx, sy, "road")) {
        const enemyClose = enemyTiles.some(
          (et) =>
            et.stable &&
            (et.type === "road" || et.type === "hall") &&
            Math.abs(et.x - sx) + Math.abs(et.y - sy) <= 2
        );
        if (enemyClose) {
          const tool =
            isNearWater(sx, sy) && !touchesConnected(sx, sy) && !wouldMakeTwoBuilds(sx, sy)
              ? "build"
              : "road";
          return { type: "place", x: sx, y: sy, tool };
        }
      }
    }

    // -------------------------------------------------------------------------
    // PHASE 3: HORIZON-AWARE MULTI-STEP ROAD TO 2ND SAFE TRADE LINK / STAR / FT
    // -------------------------------------------------------------------------
    const maxRoadSteps = Math.min(
      linkedOwners.size < 2 && state.tick <= 7 ? 10 : 7,
      Math.max(1, estActionsLeft - 1)
    );
    if (canSpendPaid && maxRoadSteps >= 2 && neededToWin > 14) {
      const goals = new Map();
      for (const s of stars) goals.set(key(s.x, s.y), { val: 23.0, maxSteps: Math.min(7, maxRoadSteps) });
      if (state.pendingStar && state.pendingStar.ticksLeft <= 3) {
        goals.set(key(state.pendingStar.x, state.pendingStar.y), {
          val: 22.0,
          maxSteps: Math.min(6, maxRoadSteps),
        });
      }
      for (const ft of freeTowns) {
        if (ft.prevOwnerId !== myId)
          goals.set(key(ft.x, ft.y), { val: 17.5, maxSteps: Math.min(5, maxRoadSteps) });
      }
      const tradeVal = state.tick < 5 ? 29.0 : state.tick < 9 ? 22.0 : 16.0;
      for (const et of enemyTiles) {
        if (
          et.stable &&
          (et.type === "road" || et.type === "hall") &&
          !linkedOwners.has(et.ownerId) &&
          canSafelyLink(et.ownerId, false)
        ) {
          goals.set(key(et.x, et.y), { val: tradeVal, maxSteps: maxRoadSteps });
        }
      }

      if (goals.size > 0) {
        const bestDist = new Map();
        const bq = [];
        for (const t of myTiles) {
          if (!t.stable || (t.type !== "road" && t.type !== "hall")) continue;
          bestDist.set(key(t.x, t.y), 0);
          bq.push([t.x, t.y, 0, 0, 0, null]);
        }

        let bestGoalMove = null;
        let bestRatio = waterfrontRuins.length > 0 ? 7.5 : dryRuins.length > 0 ? 4.3 : 3.5;

        while (bq.length > 0) {
          const [cx, cy, d, rPts, chCost, step1] = bq.shift();
          if (d >= maxRoadSteps) continue;
          for (const [nx, ny] of neighbors(cx, cy)) {
            const nk = key(nx, ny);
            const hit = goals.get(nk);
            if (hit && d >= 1 && d <= hit.maxSteps && step1) {
              if (chCost <= realCharges + 4) {
                const ratio = (hit.val + rPts) / d;
                if (ratio > bestRatio) {
                  bestRatio = ratio;
                  bestGoalMove = { type: "place", x: step1[0], y: step1[1], tool: "road" };
                }
              }
            }
            if (bestDist.has(nk)) continue;
            if (!canPlaceAt(nx, ny, "road")) continue;
            if (grid[ny][nx]?.ownerId === myId) continue;
            if (touchesUnstableFarm(nx, ny)) continue;

            bestDist.set(nk, d + 1);
            const isR = grid[ny][nx]?.type === "ruins";
            const tilePts = (terrain[ny][nx] === "water" ? 2.0 : 0.5) + (isR ? 3.0 : 0);
            const s1 = step1 || [nx, ny];
            bq.push([nx, ny, d + 1, rPts + tilePts, chCost + (isR ? 0 : 1), s1]);
          }
        }
        if (bestGoalMove) return bestGoalMove;
      }
    }

    // -------------------------------------------------------------------------
    // HELPERS: PERMANENT PIERS + 2x2 CITADELS, SMART RIVER BRIDGE, SUPER-BLOOMS, SEEDS
    // -------------------------------------------------------------------------
    const findBestPermanentBuild = (minScore = 3.2, allowCitadelSetup = false) => {
      let best = null;
      let bestSc = minScore;
      for (let y = 0; y < GRID_H; y++) {
        for (let x = 0; x < GRID_W; x++) {
          if (terrain[y][x] === "water") continue;
          const cell = grid[y][x];
          if (cell) {
            if (!cell.ownerId || cell.ownerId === myId || cell.stable) continue;
          }
          if (touchesUnstableFarm(x, y)) continue;

          const bRes = evalBuildDelta(x, y);
          if (!bRes || !bRes.stable || bRes.causesOverheat) continue;
          if (!bRes.supported && !bRes.formsCitadel) continue;

          const isSetup = allowCitadelSetup && bRes.creates3of4Citadel && bRes.delta >= 2.4;
          if (!bRes.nearW && !bRes.formsCitadel && !isSetup && bRes.delta < 3.75) continue;

          let hijackBonus = 0;
          if (cell && cell.ownerId && cell.ownerId !== myId && !cell.stable) {
            hijackBonus = cell.type === "build" ? (cell.bloomed ? 4.5 : 3.5) : 1.0;
          }

          let fertileBonus = 0;
          for (const [nx, ny] of neighbors(x, y)) {
            if (terrain[ny][nx] === "fertile" && !grid[ny][nx]) fertileBonus = 0.25;
          }
          const setupBonus = bRes.creates3of4Citadel
            ? bRes.fourthIsWaterfront
              ? 1.05
              : 0.75
            : 0;
          const reachBonus = (10 - Math.min(10, minNeighborReach(x, y))) * 0.03;
          const contestBonus = hasGlobalRival && bRes.nearW && minEnemyDist(x, y) <= 2 ? 0.4 : 0;

          const effVal = bRes.delta + setupBonus;
          const sc = effVal + hijackBonus + fertileBonus + reachBonus + contestBonus;

          if (sc > bestSc) {
            bestSc = sc;
            best = {
              move: { type: "place", x, y, tool: "build" },
              permVal: bRes.delta,
              effVal,
              isHijack: hijackBonus > 0,
              formsCitadel: bRes.formsCitadel,
              totalScore: sc,
            };
          }
        }
      }
      return best;
    };

    const findSmartRiverBridge = (maxSteps = 2) => {
      if (isHardEndgame) return null;
      const visited = new Set();
      const bq = [];
      for (const t of myTiles) {
        if (!t.stable || (t.type !== "road" && t.type !== "hall")) continue;
        const baseD = reachDist.get(key(t.x, t.y));
        if (baseD === undefined || baseD > 12) continue;
        visited.add(key(t.x, t.y));
        bq.push([t.x, t.y, 0, baseD, 0, null]);
      }
      let bestMove = null;
      let bestSc = -1e9;
      while (bq.length > 0) {
        const [cx, cy, steps, rd, pathPts, s1] = bq.shift();
        if (steps >= maxSteps) continue;
        for (const [nx, ny] of neighbors(cx, cy)) {
          const nk = key(nx, ny);
          if (visited.has(nk)) continue;
          if (!canPlaceAt(nx, ny, "road")) continue;
          if (grid[ny][nx]?.ownerId === myId) continue;
          if (touchesUnstableFarm(nx, ny)) continue;
          visited.add(nk);

          const nextSteps = steps + 1;
          const nextRd = rd + 1;
          const first = s1 || [nx, ny];
          const isWater = terrain[ny][nx] === "water";
          const stepPts =
            (isWater ? 2.0 : 0.5) + (grid[ny][nx]?.type === "ruins" ? 3.0 : 0);
          const nextPathPts = pathPts + stepPts;

          let immediateUnlocked = 0;
          let clusterUnlocked = 0;
          for (const [px, py] of neighbors(nx, ny)) {
            if (terrain[py][px] === "water") continue;
            const pc = grid[py][px];
            if (
              pc &&
              (pc.ownerId === myId ||
                pc.stable ||
                pc.type === "hall" ||
                pc.type === "star" ||
                pc.type === "freetown")
            ) {
              continue;
            }
            if (!isNearWater(px, py)) continue;
            if (wouldBuildBeStable(px, py)) continue;
            const lim = 6 + (bloomSafe.has(key(px, py)) ? 4 : 0);
            if (nextRd + 2 <= lim) {
              immediateUnlocked++;
              for (const [qx, qy] of neighbors(px, py)) {
                if (qx === nx && qy === ny) continue;
                if (
                  terrain[qy][qx] !== "water" &&
                  !grid[qy][qx] &&
                  isNearWater(qx, qy) &&
                  !wouldBuildBeStable(qx, qy)
                ) {
                  clusterUnlocked++;
                }
              }
            }
          }

          if (immediateUnlocked >= 1) {
            const totalUnlocked = immediateUnlocked + Math.min(clusterUnlocked, 4) * 0.65;
            if (nextSteps === 1 || totalUnlocked >= 1.65) {
              const sc =
                nextPathPts +
                totalUnlocked * 3.2 -
                nextSteps * 2.6 +
                (isWater && nextSteps === 1 ? 1.5 : 0);
              if (sc > bestSc) {
                bestSc = sc;
                bestMove = { type: "place", x: first[0], y: first[1], tool: "road" };
              }
            }
          }
          bq.push([nx, ny, nextSteps, nextRd, nextPathPts, first]);
        }
      }
      return bestSc > 0 ? bestMove : null;
    };

    const findBestSuperBloom = (minGain, immediateOnly = false) => {
      let best = null;
      let bestSc = minGain;
      for (let y = 0; y < GRID_H; y++) {
        for (let x = 0; x < GRID_W; x++) {
          if (terrain[y][x] === "water") continue;
          const cell = grid[y][x];
          let hijackBonus = 0;
          if (cell) {
            if (cell.ownerId && cell.ownerId !== myId && !cell.stable) {
              hijackBonus = cell.type === "build" ? (cell.bloomed ? 4.5 : 3.6) : 0.8;
            } else {
              continue;
            }
          }
          if (touchesConnected(x, y) && touchesUnstableFarm(x, y)) continue;

          const adj = neighbors(x, y);
          const adjActiveOwnB = adj.filter(
            ([nx, ny]) =>
              grid[ny][nx]?.ownerId === myId &&
              (grid[ny][nx]?.type === "build" || grid[ny][nx]?.type === "hall")
          ).length;
          const adjFarmSites = adj.filter(([nx, ny]) => isWaterfrontFarmTile(nx, ny)).length;

          if (immediateOnly && adjActiveOwnB === 0) continue;
          if (!immediateOnly && adjActiveOwnB === 0 && adjFarmSites === 0) continue;

          const res = evalBloomDelta(x, y, !immediateOnly);
          if (res.newlyCooledCount === 0 && !immediateOnly && hijackBonus === 0) continue;

          let futureBonus = 0;
          if (!immediateOnly) {
            const rad = terrain[y][x] === "fertile" ? 2 : 1;
            for (let dy = -rad; dy <= rad; dy++) {
              for (let dx = -rad; dx <= rad; dx++) {
                const md = Math.abs(dx) + Math.abs(dy);
                if (md > 0 && md <= rad && inBounds(x + dx, y + dy)) {
                  const tx = x + dx;
                  const ty = y + dy;
                  if (
                    !grid[ty][tx] &&
                    terrain[ty][tx] !== "water" &&
                    isNearWater(tx, ty) &&
                    !bloomCool.has(key(tx, ty))
                  ) {
                    futureBonus += 0.25;
                  }
                }
              }
            }
          }

          const permBonus = res.permCooled * 0.22;
          const sc = res.delta + hijackBonus + permBonus + Math.min(futureBonus, 1.0);
          if (sc > bestSc) {
            bestSc = sc;
            best = {
              move: { type: "place", x, y, tool: "bloom" },
              gain: res.delta,
              isHijack: hijackBonus > 0,
              totalScore: sc,
            };
          }
        }
      }
      return best;
    };

    const findBestWaterfrontSeed = (requireBloomed = false) => {
      let best = null;
      let bestSc = -1e9;
      for (let y = 0; y < GRID_H; y++) {
        for (let x = 0; x < GRID_W; x++) {
          if (terrain[y][x] === "water" || grid[y][x]) continue;
          if (touchesConnected(x, y)) continue;
          if (!isNearWater(x, y)) continue;
          if (wouldMakeTwoBuilds(x, y)) continue;

          const eDist = minEnemyDist(x, y);
          if (eDist <= 1 && !hasGlobalRival) continue;

          const cooled = bloomCool.has(key(x, y));
          if (requireBloomed && !cooled) continue;

          const dormantBonus = dormantBloomActivationBonus(x, y);

          let pairsWithFarm = 0;
          for (let dy = -2; dy <= 2; dy++) {
            for (let dx = -2; dx <= 2; dx++) {
              if (Math.abs(dx) + Math.abs(dy) !== 2) continue;
              const tx = x + dx;
              const ty = y + dy;
              if (!inBounds(tx, ty) || !isWaterfrontFarmTile(tx, ty)) continue;
              const gaps =
                dx === 0
                  ? [[x, y + dy / 2]]
                  : dy === 0
                  ? [[x + dx / 2, y]]
                  : [
                      [x + dx, y],
                      [x, y + dy],
                    ];
              for (const [gx, gy] of gaps) {
                if (
                  inBounds(gx, gy) &&
                  terrain[gy][gx] !== "water" &&
                  !grid[gy][gx] &&
                  !touchesConnected(gx, gy)
                ) {
                  pairsWithFarm += terrain[gy][gx] === "fertile" ? 2.5 : 1;
                  break;
                }
              }
            }
          }

          const nearDecay1Road =
            state.tick <= 7 &&
            neighbors(x, y).some(([nx, ny]) => {
              const nt = grid[ny][nx];
              return (
                nt &&
                nt.ownerId === myId &&
                !connected.has(key(nx, ny)) &&
                nt.type === "road" &&
                nt.decay === 1
              );
            });

          const sc =
            200 +
            (cooled ? 65 : 0) +
            dormantBonus * 45 +
            (nearDecay1Road ? 28 : 0) +
            Math.min(pairsWithFarm, 4) * 20 +
            Math.min(eDist, 8) * 2 +
            rng() * 0.05;

          if (sc > bestSc) {
            bestSc = sc;
            best = {
              move: { type: "place", x, y, tool: "build" },
              immediateGain: (cooled ? 4.0 : 3.25) + dormantBonus,
            };
          }
        }
      }
      return best;
    };

    const findEmergencyHijack = () => {
      let bestHijack = null;
      let bestSwing = 0;
      for (const et of enemyTiles) {
        if (et.stable || et.type !== "build" || !isNearWater(et.x, et.y)) continue;
        if (touchesConnected(et.x, et.y) || wouldMakeTwoBuilds(et.x, et.y)) continue;
        const es = scoreByOwner.get(et.ownerId) || 0;
        if (es < 136) continue;
        const swing = (et.bloomed ? 8.0 : 6.5) + (es - 135) * 1.5;
        if (swing > bestSwing) {
          bestSwing = swing;
          bestHijack = { type: "place", x: et.x, y: et.y, tool: "build" };
        }
      }
      return bestHijack;
    };

    // -------------------------------------------------------------------------
    // PHASE 4: WATERFRONT RUINS SALVAGE (0 CHARGES, +6.25..+11.0 PTS!)
    // -------------------------------------------------------------------------
    if (waterfrontRuins.length > 0 && realCharges >= 1) {
      let bestW = null;
      let bestWSc = -1e9;
      for (const r of waterfrontRuins) {
        const { x, y } = r;
        const bRes = evalBuildDelta(x, y);
        const stableConn =
          bRes && bRes.stable && !touchesUnstableFarm(x, y) && !bRes.causesOverheat;
        const canUnstable = !touchesConnected(x, y) && !wouldMakeTwoBuilds(x, y);

        if (isHardEndgame || cyclingPool >= 10) {
          const br = evalBloomDelta(x, y, false);
          if (br.delta >= (bRes ? bRes.delta + 1.2 : 7.5)) {
            const sc = 260 + br.delta * 10;
            if (sc > bestWSc) {
              bestWSc = sc;
              bestW = { type: "place", x, y, tool: "bloom" };
            }
          }
        }

        if (stableConn) {
          const base = isEndgame || cyclingPool >= 10 || hasGlobalRival ? 235 : 145;
          const sc = base + bRes.delta * 12 + (bRes.formsCitadel ? 40 : 0);
          if (sc > bestWSc) {
            bestWSc = sc;
            bestW = { type: "place", x, y, tool: "build" };
          }
        } else if (canUnstable && bRes) {
          const eDist = minEnemyDist(x, y);
          const sc = 180 + bRes.delta * 10 + (eDist <= 1 ? 25 : 0);
          if (sc > bestWSc) {
            bestWSc = sc;
            bestW = { type: "place", x, y, tool: "build" };
          }
        }
      }
      if (bestW) return bestW;
    }

    // -------------------------------------------------------------------------
    // PHASE 4.5: HARD ENDGAME CHARGE-DUMP & RUIN-CONVERSION SPRINT!
    // -------------------------------------------------------------------------
    if (isHardEndgame && realCharges >= 1) {
      let bestSprint = null;
      let bestDelta = 3.55;

      for (const r of ruins) {
        const br = evalBloomDelta(r.x, r.y, false);
        if (br.delta >= 4.0 && br.delta > bestDelta) {
          bestDelta = br.delta;
          bestSprint = { type: "place", x: r.x, y: r.y, tool: "bloom" };
        }
        const bRes = evalBuildDelta(r.x, r.y);
        if (
          bRes &&
          bRes.delta >= 4.0 &&
          !bRes.causesOverheat &&
          (bRes.supported || bRes.formsCitadel || myUnsupportedBuilds < 3) &&
          (bRes.stable || !wouldMakeTwoBuilds(r.x, r.y))
        ) {
          if (bRes.delta > bestDelta) {
            bestDelta = bRes.delta;
            bestSprint = { type: "place", x: r.x, y: r.y, tool: "build" };
          }
        }
      }

      const allowDump = canSpendPaid || (realCharges === 1 && neededToWin <= 15);
      if (allowDump) {
        const sb = findBestSuperBloom(bestDelta, true);
        if (sb && sb.gain > bestDelta) {
          bestDelta = sb.gain;
          bestSprint = sb.move;
        }

        const pb = findBestPermanentBuild(bestDelta, false);
        if (pb && pb.permVal > bestDelta) {
          bestDelta = pb.permVal;
          bestSprint = pb.move;
        }

        if (!hasGlobalRival || realCharges >= 3 || neededToWin <= 15) {
          const bwf = findBestWaterfrontSeed(true);
          if (bwf && bwf.immediateGain > bestDelta) {
            bestDelta = bwf.immediateGain;
            bestSprint = bwf.move;
          }
        }
      }

      if (bestSprint) return bestSprint;
    }

    // -------------------------------------------------------------------------
    // PHASE 5: HIGH-VALUE PERMANENT OVERRIDES (BEFORE DRY RUINS!)
    // -------------------------------------------------------------------------
    if (canSpendPaid) {
      if (hasGlobalRival) {
        const permBuild = findBestPermanentBuild(3.2, false);
        const permBloom = findBestSuperBloom(3.2, false);
        if (
          permBuild &&
          permBuild.isHijack &&
          (!permBloom || !permBloom.isHijack || permBuild.totalScore >= permBloom.totalScore)
        ) {
          return permBuild.move;
        }
        if (permBloom && permBloom.isHijack) {
          return permBloom.move;
        }
      }

      if (hasGlobalRival && maxEnemyScore >= 136) {
        const ehj = findEmergencyHijack();
        if (ehj) return ehj;
      }

      if (!hasGlobalRival && state.tick <= 4 && cyclingPool < 10 && realCharges >= 3) {
        const wf = findBestWaterfrontSeed(false);
        if (wf) return wf.move;
      }

      if (realCharges >= 5) {
        const sb = findBestSuperBloom(3.15, false);
        const pb = findBestPermanentBuild(3.2, true);
        if (sb && (!pb || sb.totalScore >= pb.totalScore)) return sb.move;
        if (pb) return pb.move;
        const bridge = findSmartRiverBridge(myPermanentPiers.length < 2 ? 6 : 2);
        if (bridge) return bridge;
        const wf = findBestWaterfrontSeed(false);
        if (wf) return wf.move;
      }

      // 5D. High-Efficiency Permanent Overrides vs Dry Ruins:
      //     At realCharges === 3, grab free dry ruins over +3.25 unbloomed piers,
      //     overriding only for >= +3.9 (Super-Blooms, Bloomed Piers, 2x2 Citadel Fusions);
      //     at realCharges >= 4, claim >= +3.2 permanent piers/blooms before capping!
      if (!hasGlobalRival || dryRuins.length === 0 || realCharges >= 3) {
        const minOverride =
          hasGlobalRival && dryRuins.length > 0 ? (realCharges >= 4 ? 3.2 : 3.9) : 3.2;
        const sb = findBestSuperBloom(Math.max(3.35, minOverride), false);
        const pb = findBestPermanentBuild(minOverride, !hasGlobalRival || dryRuins.length === 0);

        if (pb && pb.formsCitadel && pb.permVal >= 4.2 && (!sb || pb.permVal >= sb.gain)) {
          return pb.move;
        }
        if (sb && (!pb || sb.gain >= pb.permVal)) return sb.move;
        if (pb && pb.permVal >= minOverride) return pb.move;
      }
    }

    // -------------------------------------------------------------------------
    // PHASE 6: DRY RUINS SALVAGE (0 CHARGES — DENIES RIVAL +3.5 FOR +7.0 SWING!)
    // -------------------------------------------------------------------------
    if (dryRuins.length > 0 && realCharges >= 1) {
      if (isEndgame || cyclingPool >= 10 || hasGlobalRival) {
        let bestCascade = null;
        let bestCascadeVal = isHardEndgame ? 4.0 : isEndgame ? 4.6 : 5.9;
        for (const r of dryRuins) {
          const br = evalBloomDelta(r.x, r.y, false);
          if (br.delta > bestCascadeVal) {
            bestCascadeVal = br.delta;
            bestCascade = { type: "place", x: r.x, y: r.y, tool: "bloom" };
          }
        }
        if (bestCascade) return bestCascade;
      }

      let bestDryRuin = null;
      let bestDrySc = -1e9;
      for (const r of dryRuins) {
        const { x, y } = r;
        const conn = touchesConnected(x, y);
        const eDist = minEnemyDist(x, y);
        const threatened = eDist <= 1 ? 25 : 0;

        const nearDecay1Own = neighbors(x, y).some(([nx, ny]) => {
          const nt = grid[ny][nx];
          return (
            nt &&
            nt.ownerId === myId &&
            !connected.has(key(nx, ny)) &&
            nt.type !== "bloom" &&
            nt.decay === 1
          );
        });

        let tool = "road";
        let sc = 85 + threatened + (nearDecay1Own ? 18 : 0) + Math.min(eDist, 6);

        if (conn) {
          const bRes = evalBuildDelta(x, y);
          if (
            bRes &&
            bRes.stable &&
            !bRes.causesOverheat &&
            (bRes.supported || bRes.formsCitadel)
          ) {
            tool = "build";
            sc =
              (isEndgame || hasGlobalRival ? 105 : cyclingPool >= 10 ? 70 : 40) +
              bRes.delta * 6 +
              (bRes.formsCitadel ? 35 : 0) +
              threatened;
          }
        }
        if (sc > bestDrySc) {
          bestDrySc = sc;
          bestDryRuin = { type: "place", x, y, tool };
        }
      }
      if (bestDryRuin) return bestDryRuin;
    }

    // -------------------------------------------------------------------------
    // PHASE 7: NO RUINS READY — PERMANENT ENGINE, CITADELS & RIVER BRIDGES!
    // -------------------------------------------------------------------------
    if (canSpendPaid) {
      if (!hasGlobalRival && cyclingPool < 10 && !isEndgame) {
        const wf = findBestWaterfrontSeed(false);
        if (wf) return wf.move;
      }

      const sb = findBestSuperBloom(2.65, false);
      const pb = findBestPermanentBuild(3.2, true);
      if (pb && pb.formsCitadel && pb.permVal >= 4.2 && (!sb || pb.permVal >= sb.gain)) {
        return pb.move;
      }
      if (sb && (!pb || sb.gain >= pb.effVal)) return sb.move;
      if (pb) return pb.move;

      const bridge = findSmartRiverBridge(myPermanentPiers.length < 3 ? 7 : 3);
      if (bridge) return bridge;

      let bestFallback = null;
      let bestFbVal = 1.7;
      for (let y = 0; y < GRID_H; y++) {
        for (let x = 0; x < GRID_W; x++) {
          if (grid[y][x]) continue;
          if (terrain[y][x] === "water") {
            if (touchesConnected(x, y) && !touchesUnstableFarm(x, y) && 2.0 > bestFbVal) {
              bestFbVal = 2.0;
              bestFallback = { type: "place", x, y, tool: "road" };
            }
          } else {
            const bRes = evalBuildDelta(x, y);
            if (
              bRes &&
              bRes.stable &&
              !bRes.causesOverheat &&
              !touchesUnstableFarm(x, y) &&
              (bRes.supported || bRes.formsCitadel)
            ) {
              const setupBonus = bRes.creates3of4Citadel ? 1.1 : 0;
              const adjOwnB = neighbors(x, y).filter(
                ([nx, ny]) =>
                  grid[ny][nx]?.ownerId === myId &&
                  grid[ny][nx]?.type === "build" &&
                  !grid[ny][nx]?.citadelId
              ).length;
              const val = bRes.delta + setupBonus + (adjOwnB === 1 ? 0.2 : 0);
              if (val > bestFbVal) {
                bestFbVal = val;
                bestFallback = { type: "place", x, y, tool: "build" };
              }
            }
          }
        }
      }
      if (bestFallback && (bestFbVal >= 2.4 || hasGlobalRival)) return bestFallback;

      // Bloomed waterfront seed (solo pods, or endgame sprint, or charge overflow!)
      if (!hasGlobalRival || isHardEndgame || realCharges >= 4) {
        const wf = findBestWaterfrontSeed(hasGlobalRival && !isHardEndgame && realCharges < 5);
        if (wf) return wf.move;
      }

      if (bestFallback) return bestFallback;

      if (cyclingPool < 10 && !isEndgame && !hasGlobalRival) {
        let bestDry = null;
        let bestDrySc = -1e9;
        for (let y = 0; y < GRID_H; y++) {
          for (let x = 0; x < GRID_W; x++) {
            if (terrain[y][x] === "water" || grid[y][x]) continue;
            if (touchesConnected(x, y)) continue;
            const eDist = minEnemyDist(x, y);
            if (eDist <= 2) continue;
            const nearDecay1 = neighbors(x, y).some(([nx, ny]) => {
              const nt = grid[ny][nx];
              return (
                nt &&
                nt.ownerId === myId &&
                !connected.has(key(nx, ny)) &&
                nt.type !== "bloom" &&
                nt.decay === 1
              );
            });
            const sc = Math.min(eDist, 10) * 3 + (nearDecay1 ? 24 : 0) + rng() * 0.05;
            if (sc > bestDrySc) {
              bestDrySc = sc;
              bestDry = { type: "place", x, y, tool: "road" };
            }
          }
        }
        if (bestDry) return bestDry;
      }

      if (realCharges >= 4) {
        const wf = findBestWaterfrontSeed(false);
        if (wf) return wf.move;
      }
    }

    return null;
  },
};
