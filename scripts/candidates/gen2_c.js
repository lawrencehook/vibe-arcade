// Gen 2 Candidate C — "MetaBreaker" (Final): Counter-Exploit, Parasite Pier & Temporal Ruin-Assassin
// Pathological & Counter-Meta Exploits Discovered & Weaponized:
// 1. Zero-Error Simulation Clock & True Charge Sync: calibrates exact `now` from own 5->4 charge spend
//    at (calls - 1) * 500ms, eliminating stale `builder.charges` lockups when passing turns.
// 2. Instant Turn-1 Teleporter Detection: detects Hall-sniping (dist(h1, h2) === 1), early distant tiles,
//    or any unstable rival tiles on Tick 1 before Move 2.
// 3. Hijack-Immune Parasite Piers + Parasite Shield Guard (counter to RuinSiphon Phase 1.8):
//    - Places +3.25..+7.0 unstable waterfront builds orthogonally adjacent to rival teleporter's unstable
//      `build`s or stable connected tiles -> triggers rival's `wouldMakeTwoBuilds` / `touchesConnected`
//      guard so rival REFUSES to hijack even at 5 charges!
//    - Guards against Bloom-Locking a rival build that is currently shielding our adjacent Parasite Pier
//      while rival has >= 3 stale charges (prevents -9.5 pt exposure counter-swings!).
// 4. High-Tempo Ruin Salvage, Ruin-Baiting & Endgame Chokehold Starvation vs Rival Teleporters:
//    - NEVER skips a contested ruin vs a teleporter for multi-step roads or charge-cap spends!
//    - Keeps board tempo blazing fast when 3rd-player bots (Balanced/Eco/RoadTrader) are close, then chokes
//      RuinSiphon with permanent `bloom` extinguishes (+3.5..+6.5 perm, 0 future ruins!).
//    - Ruin-Baiting: when ruins >= 2 & rival staleCharges >= 3, salvaging a waterfront ruin with `build`
//      forces RuinSiphon's Phase 1.8 to skip free ruin salvage and waste a charge hijacking!
// 5. 3-Player FFA Optimal Counter-Strike & Dormant-Bloom Mega-Piers:
//    - Always executes High-Own-Gain Takeovers: Permanent Stable Build Takeover (+6.5..+12.0 swing),
//      Adjacent Bloom-Lock (+6.0..+10.75 swing), and Unstable Waterfront Build Hijack when rival
//      staleCharges < 3 (+6.5..+10.0 swing, un-reclaimable!).
//    - Threat-gates standalone +0.5 Bloom-Locks so we NEVER bleed 25 charges overkilling a buried rival
//      while a 3rd-player bot overtakes us!
//    - Connects roads (up to 8 steps within bloomSafe reach=10) to river-bank dormant Blooms left behind
//      by Bloom-Locks, dropping un-hijackable Mega-Piers (+5.5..+8.5 permanent pts/charge!).
// 6. Temporal Mod-3 Seat-Order 0-Charge Self-Demolish Denial:
//    - Computes exact `goesBeforeUsNextTick` from `Object.keys(state.builders)` and `(state.tick + 2) % 3`.
//    - At `sub === 2` (last substep before collapse), demolishes (0 charges, 0 ticks lost!) our own
//      `decay === 3` unstable tiles whenever rival teleporter acts before us next tick!
// 7. Strict 100% PendingStar Denial / Harvest: cancels any Star at `ticksLeft <= 1` unless guaranteed ours.
// 8. Dual-Mode Engine: vs Standard Bots runs full 3-Tick Decay Cascade Ruin Siphon++ + B-L-B Super-Blooms
//    + Double Trade Link (~15 tick wins, 100% win rate).

const tracker = new WeakMap();

export default {
  name: "MetaBreaker",

  chooseMove(state, agent, rng, api) {
    const { GRID_W, GRID_H, inBounds, neighbors, key } = api;
    const { grid, terrain } = state;
    const myId = agent.id;
    const me = state.builders[myId];
    if (!me || state.phase !== "playing") return null;

    // =========================================================================
    // 0. ZERO-ERROR SIMULATION CLOCK, SUBSTEP & SEAT-ORDER TRACKER
    // =========================================================================
    let mem = tracker.get(state);
    if (!mem) {
      mem = {
        calls: 0,
        waitedForHall: false,
        clockBase: null,
        prevMyCharges: me.charges,
        prevMyLastChargeAt: me.lastChargeAt,
        teleporters: new Set(),
      };
      tracker.set(state, mem);
    }
    mem.calls += 1;
    const curSub = (mem.calls - 1) % 3;

    if (me.lastChargeAt !== mem.prevMyLastChargeAt) {
      if (mem.prevMyCharges === 5 && me.charges === 4) {
        mem.clockBase = me.lastChargeAt - (mem.calls - 1) * 500;
      } else if (mem.clockBase === null && me.charges < 5) {
        mem.clockBase = me.lastChargeAt - (mem.calls - 1) * 500;
      }
      mem.prevMyLastChargeAt = me.lastChargeAt;
    }
    mem.prevMyCharges = me.charges;

    const estNow = mem.clockBase !== null ? mem.clockBase + mem.calls * 500 : null;
    const getTrueCharges = (b) => {
      if (!b) return 0;
      if (b.charges >= 5) return 5;
      if (estNow === null) return b.charges;
      const elapsed = Math.max(0, estNow - b.lastChargeAt);
      return Math.min(5, b.charges + Math.floor(elapsed / b.rechargeMs));
    };
    const myTrueCharges = getTrueCharges(me);

    const seatIds = Object.keys(state.builders);
    const nSeats = seatIds.length || 3;
    const mySeat = seatIds.indexOf(myId);
    const nextOffset = (state.tick + 2) % nSeats;
    const myNextPos = mySeat >= 0 ? (mySeat - nextOffset + nSeats) % nSeats : 0;
    const goesBeforeUsNextTick = (otherId) => {
      const oSeat = seatIds.indexOf(otherId);
      if (oSeat < 0 || mySeat < 0) return true;
      const oNextPos = (oSeat - nextOffset + nSeats) % nSeats;
      return oNextPos < myNextPos;
    };

    // =========================================================================
    // 1. FULL BOARD SCAN & INSTANT TURN-1 TELEPORTER DETECTION
    // =========================================================================
    let myHall = null;
    const myTiles = [];
    const enemyHalls = [];
    const enemyTiles = [];
    const enemyTilesByOwner = new Map();
    const ruins = [];
    const stars = [];
    const freeTowns = [];
    const bloomCool = new Set();
    const bloomSafe = new Set();
    let totalUnstable = 0;

    for (let y = 0; y < GRID_H; y++) {
      for (let x = 0; x < GRID_W; x++) {
        const t = grid[y][x];
        if (!t) continue;
        if (t.ownerId && !t.stable) totalUnstable++;
        if (t.type === "bloom") {
          const coolR = terrain[y][x] === "fertile" ? 2 : 1;
          const reachR = terrain[y][x] === "fertile" ? 3 : 2;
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
        if (t.ownerId === myId) {
          myTiles.push(t);
          if (t.type === "hall") myHall = t;
        } else if (t.ownerId) {
          enemyTiles.push(t);
          if (!enemyTilesByOwner.has(t.ownerId)) enemyTilesByOwner.set(t.ownerId, []);
          enemyTilesByOwner.get(t.ownerId).push(t);
          if (t.type === "hall") enemyHalls.push(t);
          if (!t.stable) mem.teleporters.add(t.ownerId);
        } else {
          if (t.type === "ruins") ruins.push(t);
          else if (t.type === "star") stars.push(t);
          else if (t.type === "freetown") freeTowns.push(t);
        }
      }
    }

    let hallSnipeDetected = false;
    for (let i = 0; i < enemyHalls.length; i++) {
      const eh = enemyHalls[i];
      for (let j = i + 1; j < enemyHalls.length; j++) {
        if (Math.abs(eh.x - enemyHalls[j].x) + Math.abs(eh.y - enemyHalls[j].y) === 1) {
          hallSnipeDetected = true;
        }
      }
      const b = state.builders[eh.ownerId];
      const etList = enemyTilesByOwner.get(eh.ownerId) || [];
      if (b && b.salvaged >= 1 && etList.length <= 5) {
        mem.teleporters.add(eh.ownerId);
      }
      for (const et of etList) {
        if (et.type !== "hall") {
          const d = Math.abs(et.x - eh.x) + Math.abs(et.y - eh.y);
          if (d >= 3 && etList.length <= 4) mem.teleporters.add(eh.ownerId);
        }
      }
    }

    const hasTeleporter = mem.teleporters.size > 0 || hallSnipeDetected;
    const anyTeleGoesFirstNextTick = [...mem.teleporters].some((tid) => goesBeforeUsNextTick(tid));

    const isNearWater = (x, y) =>
      neighbors(x, y).some(([nx, ny]) => terrain[ny][nx] === "water");

    // Parasite Pier Immunity: a waterfront tile adjacent to a rival teleporter's unstable `build`
    // (or connected network) triggers their `wouldMakeTwoBuilds` / `touchesConnected` guard,
    // making our +3.25..+4.0 waterfront build 100% IMMUNE to rival Phase 1.8 Hijack even at 5 charges!
    const isHijackImmune = (x, y) => {
      if (mem.teleporters.size === 0) return false;
      return [...mem.teleporters].every((tid) =>
        neighbors(x, y).some(([nx, ny]) => {
          const nt = grid[ny][nx];
          return nt && nt.ownerId === tid && (nt.type === "build" || nt.stable);
        })
      );
    };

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

    let topEnemyId = null;
    let topEnemyScore = -1;
    let topTeleScore = -1;
    let topNormalScore = -1;
    for (const [eid, sc] of scoreByOwner.entries()) {
      if (eid === myId) continue;
      if (sc > topEnemyScore) {
        topEnemyScore = sc;
        topEnemyId = eid;
      }
      if (mem.teleporters.has(eid)) {
        if (sc > topTeleScore) topTeleScore = sc;
      } else if (sc > topNormalScore) {
        topNormalScore = sc;
      }
    }

    // =========================================================================
    // PHASE 0: TURN-1 HALL PLACEMENT (INSTANT TRADE LINK + LURE / WATERFRONT)
    // =========================================================================
    if (!myHall) {
      if (enemyHalls.length === 0 && !mem.waitedForHall) {
        mem.waitedForHall = true;
        return null;
      }

      let bestMove = null;
      let bestScore = -1e9;

      for (let y = 0; y < GRID_H; y++) {
        for (let x = 0; x < GRID_W; x++) {
          if (terrain[y][x] === "water") continue;
          const cell = grid[y][x];
          if (cell && (cell.ownerId || cell.type === "star" || cell.type === "freetown")) continue;

          const adj = neighbors(x, y);
          const adjHalls = adj
            .map(([nx, ny]) => grid[ny][nx])
            .filter((nt) => nt && nt.type === "hall" && nt.ownerId !== myId);

          const adjEnemyHalls = adjHalls.length;
          const onRuin = cell?.type === "ruins" ? 1 : 0;
          const adjRuins = adj.filter(([nx, ny]) => grid[ny][nx]?.type === "ruins").length;
          const nearW = isNearWater(x, y) ? 1 : 0;

          let minOtherHallDist = 20;
          for (const eh of enemyHalls) {
            const d = Math.abs(eh.x - x) + Math.abs(eh.y - y);
            if (d > 1 && d < minOtherHallDist) minOtherHallDist = d;
          }

          let nearbyWaterSlots = 0;
          for (let dy = -4; dy <= 4; dy++) {
            for (let dx = -4; dx <= 4; dx++) {
              const wx = x + dx;
              const wy = y + dy;
              if (
                Math.abs(dx) + Math.abs(dy) <= 4 &&
                inBounds(wx, wy) &&
                terrain[wy][wx] !== "water" &&
                isNearWater(wx, wy)
              ) {
                nearbyWaterSlots++;
              }
            }
          }

          let lureBonus = 0;
          if (enemyHalls.length === 1 && adjEnemyHalls === 1) {
            for (const [nx, ny] of adj) {
              if (terrain[ny][nx] === "water" || grid[ny][nx]) continue;
              const nWater = isNearWater(nx, ny) ? 8 : 0;
              const nFert = terrain[ny][nx] === "fertile" ? 2 : 0;
              lureBonus = Math.max(lureBonus, nWater + nFert);
            }
          }

          const telePenalty = adjHalls.some((h) => mem.teleporters.has(h.ownerId)) ? 80 : 0;

          const sc =
            adjEnemyHalls * 1000 -
            telePenalty -
            onRuin * 140 -
            adjRuins * 40 -
            minOtherHallDist * 12 +
            nearW * 28 +
            nearbyWaterSlots * 4 +
            lureBonus * 5 +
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

    // =========================================================================
    // COMPUTE OUR CONNECTED COMPONENT & EXACT REACH DISTANCES
    // =========================================================================
    const myDist = new Map();
    const dq = [{ x: myHall.x, y: myHall.y, d: 0 }];
    myDist.set(key(myHall.x, myHall.y), 0);
    for (const t of myTiles) {
      if (t.isOutpost) {
        myDist.set(key(t.x, t.y), 2);
        dq.push({ x: t.x, y: t.y, d: 2 });
      }
    }
    while (dq.length > 0) {
      dq.sort((a, b) => a.d - b.d);
      const cur = dq.shift();
      if (cur.d > (myDist.get(key(cur.x, cur.y)) ?? Infinity)) continue;
      if (cur.d >= 22) continue;
      for (const [nx, ny] of neighbors(cur.x, cur.y)) {
        const nt = grid[ny][nx];
        if (!nt || nt.ownerId !== myId) continue;
        const step = nt.type === "road" || nt.type === "hall" ? 1 : 2;
        const nd = cur.d + step;
        const nk = key(nx, ny);
        if (nd < (myDist.get(nk) ?? Infinity)) {
          myDist.set(nk, nd);
          dq.push({ x: nx, y: ny, d: nd });
        }
      }
    }

    const connected = new Set(myDist.keys());
    const touchesConnected = (x, y) =>
      neighbors(x, y).some(([nx, ny]) => connected.has(key(nx, ny)));

    const wouldBeStableBuild = (x, y) => {
      let bestD = Infinity;
      for (const [nx, ny] of neighbors(x, y)) {
        const d = myDist.get(key(nx, ny));
        if (d !== undefined && d + 2 < bestD) bestD = d + 2;
      }
      return bestD <= 6 + (bloomSafe.has(key(x, y)) ? 4 : 0);
    };

    const wouldBeStableRoad = (x, y) => {
      let bestD = Infinity;
      for (const [nx, ny] of neighbors(x, y)) {
        const d = myDist.get(key(nx, ny));
        if (d !== undefined && d + 1 < bestD) bestD = d + 1;
      }
      return bestD <= 18 + (bloomSafe.has(key(x, y)) ? 4 : 0);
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

    const wouldOverheatAt = (x, y) => {
      if (isNearWater(x, y) || bloomCool.has(key(x, y))) return false;
      const adjBuilds = neighbors(x, y).filter(
        ([nx, ny]) => grid[ny][nx]?.type === "build" || grid[ny][nx]?.type === "hall"
      ).length;
      if (adjBuilds >= 3) return true;
      for (const [nx, ny] of neighbors(x, y)) {
        const nt = grid[ny][nx];
        if (nt && nt.ownerId === myId && nt.type === "build") {
          if (isNearWater(nx, ny) || bloomCool.has(key(nx, ny))) continue;
          const nAdj = neighbors(nx, ny).filter(
            ([bx, by]) => grid[by][bx]?.type === "build" || grid[by][bx]?.type === "hall"
          ).length;
          if (nAdj + 1 >= 3) return true;
        }
      }
      return false;
    };

    const citadelEvalAt = (x, y) => {
      let bestComplete = 0;
      let setupBonus = 0;
      const touchesOwnCit = neighbors(x, y).some(
        ([nx, ny]) => grid[ny][nx]?.ownerId === myId && Boolean(grid[ny][nx]?.citadelId)
      );
      if (touchesOwnCit) return { complete: 0, setup: -1.5 };

      for (const [dx, dy] of [[-1, -1], [0, -1], [-1, 0], [0, 0]]) {
        const bx = x + dx;
        const by = y + dy;
        if (!inBounds(bx, by) || !inBounds(bx + 1, by + 1)) continue;
        const coords = [[bx, by], [bx + 1, by], [bx, by + 1], [bx + 1, by + 1]];
        let ownCount = 0;
        let blocked = false;
        let hasRoad = false;
        let touchesOtherCit = false;
        let newlyFusedBonus = 0;

        for (const [cx, cy] of coords) {
          if (terrain[cy][cx] === "water") {
            blocked = true;
            break;
          }
          if (
            neighbors(cx, cy).some(
              ([nx, ny]) =>
                grid[ny][nx]?.ownerId === myId &&
                (grid[ny][nx]?.type === "road" || grid[ny][nx]?.type === "hall")
            )
          ) {
            hasRoad = true;
          }
          if (
            neighbors(cx, cy).some(
              ([nx, ny]) => grid[ny][nx]?.ownerId === myId && Boolean(grid[ny][nx]?.citadelId)
            )
          ) {
            touchesOtherCit = true;
          }
          if (cx === x && cy === y) continue;
          const t = grid[cy][cx];
          if (!t) continue;
          if (t.ownerId === myId && t.type === "build" && !t.citadelId) {
            ownCount++;
            const oldBase = t.supported ? (t.bloomed ? 2.5 : 1.75) : 0.5;
            const newBase = t.bloomed ? 3.0 : 2.5;
            newlyFusedBonus += newBase - oldBase;
          } else {
            blocked = true;
            break;
          }
        }
        if (blocked || touchesOtherCit || !hasRoad) continue;
        if (ownCount === 3) {
          const selfNew = bloomCool.has(key(x, y)) ? 3.0 : 2.5;
          const selfOld =
            isNearWater(x, y) ||
            neighbors(x, y).some(
              ([nx, ny]) =>
                grid[ny][nx]?.ownerId === myId &&
                (grid[ny][nx]?.type === "road" || grid[ny][nx]?.type === "hall")
            )
              ? bloomCool.has(key(x, y))
                ? 2.5
                : 1.75
              : 0.5;
          bestComplete = Math.max(bestComplete, newlyFusedBonus + (selfNew - selfOld));
        } else if (ownCount === 2) {
          setupBonus = Math.max(setupBonus, 0.75);
        } else if (ownCount === 1) {
          setupBonus = Math.max(setupBonus, 0.3);
        }
      }
      return { complete: bestComplete, setup: setupBonus };
    };

    const linkedOwners = new Set();
    for (const t of myTiles) {
      if (!t.stable || (t.type !== "road" && t.type !== "hall")) continue;
      for (const [nx, ny] of neighbors(t.x, t.y)) {
        const nt = grid[ny][nx];
        if (nt?.ownerId && nt.ownerId !== myId && nt.stable && (nt.type === "road" || nt.type === "hall")) {
          linkedOwners.add(nt.ownerId);
        }
      }
    }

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

    const canSafelyLink = (ownerId) => {
      const eScore = scoreByOwner.get(ownerId) || 0;
      if (myScore + 15 >= 160 && myScore >= eScore) return true;
      if (mem.teleporters.has(ownerId)) {
        return eScore < 130 && (myScore >= eScore - 10 || state.tick <= 4);
      }
      return eScore < 135;
    };

    const calcEnemyLoss = (et) => {
      let loss = 0;
      if (et.type === "build") {
        if (et.citadelId) loss += et.bloomed ? 3.0 : 2.5;
        else if (et.supported) loss += et.bloomed ? 2.5 : 1.75;
        else loss += 0.5;
        if (et.isPier) loss += 1.5;

        for (const [nx, ny] of neighbors(et.x, et.y)) {
          const bt = grid[ny][nx];
          if (bt && bt.ownerId === et.ownerId && bt.type === "bloom") {
            const otherAdjBuild = neighbors(nx, ny).some(([bx, by]) => {
              if (bx === et.x && by === et.y) return false;
              const ot = grid[by][bx];
              return ot && ot.ownerId === et.ownerId && (ot.type === "build" || ot.type === "hall");
            });
            if (!otherAdjBuild) {
              loss += terrain[ny][nx] === "fertile" ? 2.0 : 1.5;
            }
          }
        }
      } else if (et.type === "road") {
        loss += terrain[et.y][et.x] === "water" ? 2.0 : 0.5;
      }
      return loss;
    };

    const calcBloomGain = (x, y, includeFutureFarm = false) => {
      const adj = neighbors(x, y);
      const adjOwnB = adj.some(
        ([nx, ny]) =>
          grid[ny][nx]?.ownerId === myId &&
          (grid[ny][nx]?.type === "build" || grid[ny][nx]?.type === "hall")
      );
      const fert = terrain[y][x] === "fertile";
      const base = adjOwnB ? (fert ? 2.5 : 2.0) : 0.5;
      const rad = fert ? 2 : 1;
      let newlyCooled = 0;
      for (let dy = -rad; dy <= rad; dy++) {
        for (let dx = -rad; dx <= rad; dx++) {
          const md = Math.abs(dx) + Math.abs(dy);
          if (md > 0 && md <= rad && inBounds(x + dx, y + dy)) {
            const tx = x + dx;
            const ty = y + dy;
            if (bloomCool.has(key(tx, ty))) continue;
            const nt = grid[ty][tx];
            if (nt?.ownerId === myId && nt.type === "build") {
              newlyCooled += nt.citadelId ? 0.5 : 0.75;
            } else if (
              includeFutureFarm &&
              nt?.type === "ruins" &&
              isNearWater(tx, ty) &&
              !touchesConnected(tx, ty)
            ) {
              newlyCooled += 0.75;
            }
          }
        }
      }
      return base + newlyCooled;
    };

    const countDormantBloomsActivated = (x, y) => {
      let bonus = 0;
      for (const [nx, ny] of neighbors(x, y)) {
        const bt = grid[ny][nx];
        if (bt && bt.ownerId === myId && bt.type === "bloom") {
          const alreadyActive = neighbors(nx, ny).some(
            ([bx, by]) =>
              grid[by][bx]?.ownerId === myId &&
              (grid[by][bx]?.type === "build" || grid[by][bx]?.type === "hall")
          );
          if (!alreadyActive) bonus += terrain[ny][nx] === "fertile" ? 2.0 : 1.5;
        }
      }
      return bonus;
    };

    const calcBuildGain = (x, y, includeCitadelSetup = false) => {
      const nearW = isNearWater(x, y);
      const nearRoad = neighbors(x, y).some(
        ([nx, ny]) =>
          grid[ny][nx]?.ownerId === myId &&
          (grid[ny][nx]?.type === "road" || grid[ny][nx]?.type === "hall")
      );
      const supported = nearW || nearRoad;
      const cooled = bloomCool.has(key(x, y));
      let g = supported ? (cooled ? 2.5 : 1.75) : 0.5;
      if (nearW) g += 1.5;
      g += countDormantBloomsActivated(x, y);
      const cit = citadelEvalAt(x, y);
      g += cit.complete;
      if (includeCitadelSetup) g += cit.setup;
      return g;
    };

    const roadDistTo = (tx, ty, maxD = 8) => {
      const visited = new Set();
      const q = [];
      for (const t of myTiles) {
        if (!t.stable || (t.type !== "road" && t.type !== "hall")) continue;
        if (Math.abs(t.x - tx) + Math.abs(t.y - ty) === 1) return { dist: 0, step1: null };
        visited.add(key(t.x, t.y));
        q.push([t.x, t.y, 0, null]);
      }
      while (q.length > 0) {
        const [cx, cy, d, s1] = q.shift();
        if (d >= maxD) continue;
        for (const [nx, ny] of neighbors(cx, cy)) {
          if (nx === tx && ny === ty) return { dist: d, step1: s1 };
          const nk = key(nx, ny);
          if (visited.has(nk)) continue;
          if (!canPlaceAt(nx, ny, "road")) continue;
          visited.add(nk);
          q.push([nx, ny, d + 1, s1 || [nx, ny]]);
        }
      }
      return null;
    };

    // =========================================================================
    // PHASE 1: INSTANT 1-STEP SUPER HARVEST (+15/+20) & EXACT LETHAL SOLVER
    // =========================================================================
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

          const isRuin = grid[ny][nx]?.type === "ruins";
          let val = (terrain[ny][nx] === "water" ? 2 : 0.5) + (isRuin ? 3 : 0);
          let hasBigTarget = false;

          for (const [tx, ty] of neighbors(nx, ny)) {
            const tt = grid[ty][tx];
            if (!tt) continue;
            if (tt.type === "star") {
              val += 20.5;
              hasBigTarget = true;
            } else if (tt.type === "freetown" && tt.prevOwnerId !== myId) {
              val += 15.5;
              hasBigTarget = true;
            } else if (
              tt.ownerId &&
              tt.ownerId !== myId &&
              tt.stable &&
              (tt.type === "road" || tt.type === "hall") &&
              !linkedOwners.has(tt.ownerId) &&
              canSafelyLink(tt.ownerId)
            ) {
              val += 15;
              hasBigTarget = true;
            }
          }
          if (hasBigTarget && val > bestVal) {
            if (isRuin || myTrueCharges >= 2 || myScore + val >= 160) {
              bestVal = val;
              bestInstant = { type: "place", x: nx, y: ny, tool: "road" };
            }
          }
        }
      }
      if (bestInstant) return bestInstant;
    }

    // 1B. Exact Lethal Solver when myScore >= 146!
    if (myScore >= 146 && myTrueCharges >= 1) {
      let bestLethal = null;
      let bestGain = 0;

      for (const r of ruins) {
        const gBuild = 3 + calcBuildGain(r.x, r.y, false);
        const gBloom = 3 + calcBloomGain(r.x, r.y, false);
        if (gBuild > bestGain) {
          bestGain = gBuild;
          bestLethal = { type: "place", x: r.x, y: r.y, tool: "build" };
        }
        if (gBloom > bestGain) {
          bestGain = gBloom;
          bestLethal = { type: "place", x: r.x, y: r.y, tool: "bloom" };
        }
      }
      if (myScore + bestGain >= 160 && bestLethal) return bestLethal;

      for (let y = 0; y < GRID_H; y++) {
        for (let x = 0; x < GRID_W; x++) {
          if (terrain[y][x] === "water") continue;
          const cell = grid[y][x];
          if (
            cell &&
            (cell.ownerId === myId ||
              cell.stable ||
              cell.type === "hall" ||
              cell.type === "star" ||
              cell.type === "freetown")
          ) {
            continue;
          }
          const rBonus = cell?.type === "ruins" ? 3 : 0;
          const gb = rBonus + calcBuildGain(x, y, false);
          if (gb > bestGain) {
            bestGain = gb;
            bestLethal = { type: "place", x, y, tool: "build" };
          }
          const gl = rBonus + calcBloomGain(x, y, false);
          if (gl > bestGain) {
            bestGain = gl;
            bestLethal = { type: "place", x, y, tool: "bloom" };
          }
        }
      }
      if (myScore + bestGain >= 160 && bestLethal) return bestLethal;
    }

    // =========================================================================
    // PHASE 1.5: STRICT 100% PENDING-STAR DENIAL & EMERGENCY ANTI-LETHAL (>= 150)
    // =========================================================================
    if (state.pendingStar && state.pendingStar.ticksLeft <= 1) {
      const { x: sx, y: sy } = state.pendingStar;
      const ourPath = roadDistTo(sx, sy, 2);
      const enemyNearStar = enemyTiles.some(
        (et) =>
          et.stable &&
          (et.type === "road" || et.type === "hall") &&
          Math.abs(et.x - sx) + Math.abs(et.y - sy) <= 3
      );
      const weGuaranteed =
        ourPath && (ourPath.dist === 0 || (ourPath.dist === 1 && !enemyNearStar));
      if (!weGuaranteed && canPlaceAt(sx, sy, "bloom")) {
        if (myTrueCharges >= 2 || (myTrueCharges >= 1 && (enemyNearStar || curSub === 2))) {
          const tool = hasTeleporter ? "bloom" : "road";
          return { type: "place", x: sx, y: sy, tool };
        }
      }
    }

    if (topEnemyId && topEnemyScore >= 150 && myTrueCharges >= 2) {
      let bestSmash = null;
      let bestLoss = 3.0;
      for (const et of enemyTilesByOwner.get(topEnemyId) || []) {
        if (et.stable) continue;
        const loss = calcEnemyLoss(et);
        if (loss > bestLoss) {
          bestLoss = loss;
          const tool = terrain[et.y][et.x] !== "water" ? "bloom" : "road";
          bestSmash = { type: "place", x: et.x, y: et.y, tool };
        }
      }
      if (bestSmash) return bestSmash;
    }

    // =========================================================================
    // PHASE 2: ZERO-CHARGE RUINS SALVAGE! (HIGHEST PRIORITY VS TELEPORTER!)
    // High-Tempo + Ruin-Baiting + Endgame Chokehold Starvation!
    // =========================================================================
    if (hasTeleporter && ruins.length > 0 && myTrueCharges >= 1) {
      const enemyReadyToHijack = [...mem.teleporters].some(
        (tid) => (state.builders[tid]?.charges ?? 0) >= 3
      );

      let bestRuinMove = null;
      let bestRuinScore = -1e9;

      for (const r of ruins) {
        const { x, y } = r;
        const nearW = isNearWater(x, y);
        const cooled = bloomCool.has(key(x, y));
        const eDist = minEnemyDist(x, y);
        const threatened = eDist <= 1 ? 25 : 0;
        const adjOtherRuin = neighbors(x, y).some(([nx, ny]) => grid[ny][nx]?.type === "ruins");
        const bloomG = calcBloomGain(x, y, false);
        const buildG = calcBuildGain(x, y, false);

        let tool = "bloom";
        let sc = 0;

        if (wouldBeStableBuild(x, y) && !wouldOverheatAt(x, y) && (nearW || buildG >= 3.5)) {
          tool = "build";
          sc = 240 + buildG * 15;
        } else if (!adjOtherRuin && bloomG >= 2.0) {
          tool = "bloom";
          sc = 220 + bloomG * 15;
        } else if (nearW && !wouldMakeTwoBuilds(x, y)) {
          // Hijack-Immune Parasite Pier OR Ruin-Baiting!
          if (enemyReadyToHijack && !isHijackImmune(x, y) && ruins.length === 1 && !adjOtherRuin) {
            tool = "bloom";
            sc = 190 + bloomG * 10;
          } else {
            tool = "build";
            sc = 210 + (cooled ? 25 : 0) + (isHijackImmune(x, y) ? 20 : 0) + countDormantBloomsActivated(x, y) * 15;
          }
        } else if (!adjOtherRuin) {
          // Dry ruin: keep tempo fast when 3rd-player bot is close, choke RuinSiphon once >= 6 unstable tiles exist!
          if (
            totalUnstable >= 6 ||
            (myScore >= 102 && myScore >= topNormalScore + 12) ||
            (topTeleScore >= myScore + 2 && state.tick >= 6)
          ) {
            tool = "bloom";
            sc = 165 + bloomG * 15 + threatened;
          } else {
            tool = "road";
            sc = 160 + threatened;
          }
        } else {
          tool = "road";
          sc = 150 + threatened;
        }

        if (sc > bestRuinScore) {
          bestRuinScore = sc;
          bestRuinMove = { type: "place", x, y, tool };
        }
      }
      if (bestRuinMove) return bestRuinMove;
    }

    // Helper functions
    function findBestSuperBloom(minGain, immediateOnly = false) {
      let best = null;
      let bestGain = minGain;
      for (let y = 0; y < GRID_H; y++) {
        for (let x = 0; x < GRID_W; x++) {
          if (terrain[y][x] === "water" || grid[y][x]) continue;
          if (!hasTeleporter && touchesConnected(x, y)) continue;
          const adjOwnB = neighbors(x, y).some(
            ([nx, ny]) =>
              grid[ny][nx]?.ownerId === myId &&
              (grid[ny][nx]?.type === "build" || grid[ny][nx]?.type === "hall")
          );
          if (immediateOnly && !adjOwnB) continue;
          const g = calcBloomGain(x, y, !immediateOnly && !hasTeleporter);
          if (g > bestGain) {
            bestGain = g;
            best = { move: { type: "place", x, y, tool: "bloom" }, gain: g };
          }
        }
      }
      return best;
    }

    function findBestConnectedBuild(minVal, requireWater = false) {
      let best = null;
      let bestVal = minVal;
      for (let y = 0; y < GRID_H; y++) {
        for (let x = 0; x < GRID_W; x++) {
          if (terrain[y][x] === "water" || grid[y][x]) continue;
          if (requireWater && !isNearWater(x, y)) continue;
          if (!wouldBeStableBuild(x, y) || wouldOverheatAt(x, y)) continue;
          if (!hasTeleporter) {
            const touchesFarm = neighbors(x, y).some(([fx, fy]) => {
              const ft = grid[fy][fx];
              return ft && ft.ownerId === myId && !connected.has(key(fx, fy));
            });
            if (touchesFarm) continue;
          }
          const val = calcBuildGain(x, y, hasTeleporter);
          if (val > bestVal) {
            bestVal = val;
            best = { move: { type: "place", x, y, tool: "build" }, val };
          }
        }
      }
      return best;
    }

    function findBestWaterfrontSeed(requireBloomed = false, requireHijackImmune = false) {
      let best = null;
      let bestSc = -1e9;
      for (let y = 0; y < GRID_H; y++) {
        for (let x = 0; x < GRID_W; x++) {
          if (terrain[y][x] === "water" || grid[y][x]) continue;
          if (touchesConnected(x, y)) continue;
          if (!isNearWater(x, y)) continue;
          if (wouldMakeTwoBuilds(x, y)) continue;

          const immune = hasTeleporter && isHijackImmune(x, y);
          if (requireHijackImmune && !immune) continue;

          // Permanent immunity bonus if adjacent to rival teleporter's STABLE tile (Hall/Road)!
          const stableImmune =
            immune &&
            [...mem.teleporters].every((tid) =>
              neighbors(x, y).some(([nx, ny]) => grid[ny][nx]?.ownerId === tid && grid[ny][nx]?.stable)
            );

          const eDist = minEnemyDist(x, y);
          if (!immune && eDist <= 1) continue;

          const cooled = bloomCool.has(key(x, y));
          if (requireBloomed && !cooled) continue;

          const nearDecay1Road = neighbors(x, y).some(([nx, ny]) => {
            const nt = grid[ny][nx];
            return nt && nt.ownerId === myId && !connected.has(key(nx, ny)) && nt.type === "road" && nt.decay === 1;
          });

          const sc =
            200 +
            (immune ? 90 : 0) +
            (stableImmune ? 45 : 0) +
            (cooled ? 55 : 0) +
            countDormantBloomsActivated(x, y) * 35 +
            (nearDecay1Road ? 45 : 0) +
            Math.min(eDist, 8) * (immune ? 0 : 3) +
            ((x + y) % 2 === 0 ? 6 : 0) +
            rng() * 0.05;

          if (sc > bestSc) {
            bestSc = sc;
            best = { type: "place", x, y, tool: "build" };
          }
        }
      }
      return best;
    }

    // Counter-Strike:
    // - High-Own-Gain Takeovers (minOwnGain >= 2.0): ALWAYS beat all 3 players at once!
    // - Standalone Bloom-Locks (minOwnGain = 0): ONLY on high-value bloomed/endgame/threat targets!
    function findBestCounterStrike(minSwing, minOwnGain = 0) {
      let best = null;
      let bestSwing = minSwing;

      for (const et of enemyTiles) {
        if (et.stable || terrain[et.y][et.x] === "water") continue;
        if (et.type !== "build") continue;

        const enemyLoss = calcEnemyLoss(et);
        if (enemyLoss < 2.5) continue;

        const ownerStaleCharges = state.builders[et.ownerId]?.charges ?? 0;
        const rivalFirstNext = mem.teleporters.has(et.ownerId) && goesBeforeUsNextTick(et.ownerId);
        const popBonus = (et.decay || 0) >= 3 && rivalFirstNext ? 2.0 : 0;

        // Option 1: Permanent STABLE Build Takeover (+6.5..+12.0 swing, un-hijackable!)
        if (wouldBeStableBuild(et.x, et.y) && !wouldOverheatAt(et.x, et.y)) {
          const ourGain = calcBuildGain(et.x, et.y, true);
          if (ourGain >= minOwnGain) {
            const swing = enemyLoss + ourGain + 2.5 + popBonus;
            if (swing > bestSwing) {
              bestSwing = swing;
              best = { move: { type: "place", x: et.x, y: et.y, tool: "build" }, swing };
            }
          }
        }

        // Option 2: Permanent BLOOM-LOCK (guard against exposing an adjacent own Parasite Pier!)
        {
          const exposesOwnParasite =
            ownerStaleCharges >= 3 &&
            (et.decay || 0) < 3 &&
            neighbors(et.x, et.y).some(([nx, ny]) => {
              const ot = grid[ny][nx];
              if (!ot || ot.ownerId !== myId || ot.stable || ot.type !== "build" || !isNearWater(nx, ny)) return false;
              // Check if `ot` has another shielding tile from `et.ownerId`
              return !neighbors(nx, ny).some(([sx, sy]) => {
                if (sx === et.x && sy === et.y) return false;
                const st = grid[sy][sx];
                return st && st.ownerId === et.ownerId && (st.type === "build" || st.stable);
              });
            });

          const ourBloom = calcBloomGain(et.x, et.y, false);
          if (!exposesOwnParasite && ourBloom >= minOwnGain) {
            const lockBonus = (isNearWater(et.x, et.y) ? 2.0 : 0.5) + (ownerStaleCharges >= 3 ? 1.5 : 0) + popBonus;
            const swing = enemyLoss + ourBloom + lockBonus;
            if (swing > bestSwing) {
              bestSwing = swing;
              best = { move: { type: "place", x: et.x, y: et.y, tool: "bloom" }, swing };
            }
          }
        }

        // Option 3: Unstable Waterfront BUILD Hijack (when rival cannot immediately hijack back!)
        if (
          isNearWater(et.x, et.y) &&
          !touchesConnected(et.x, et.y) &&
          !wouldMakeTwoBuilds(et.x, et.y) &&
          ownerStaleCharges < 3
        ) {
          const ourGain = calcBuildGain(et.x, et.y, false);
          if (ourGain >= minOwnGain) {
            const swing = enemyLoss + ourGain + (popBonus > 0 ? 1.5 : -(et.decay || 0) * 0.4);
            if (swing > bestSwing) {
              bestSwing = swing;
              best = { move: { type: "place", x: et.x, y: et.y, tool: "build" }, swing };
            }
          }
        }
      }
      return best;
    }

    function findRoadToMegaPiers() {
      const visited = new Map();
      const bq = [];
      for (const t of myTiles) {
        if (!t.stable || (t.type !== "road" && t.type !== "hall")) continue;
        const d0 = myDist.get(key(t.x, t.y)) ?? 0;
        visited.set(key(t.x, t.y), 0);
        bq.push([t.x, t.y, 0, d0, null]);
      }

      let bestMove = null;
      let bestVal = 1.65;

      while (bq.length > 0) {
        const [cx, cy, steps, hallD, s1] = bq.shift();
        if (steps >= 7 || hallD >= 8) continue;

        for (const [nx, ny] of neighbors(cx, cy)) {
          const nk = key(nx, ny);
          if (visited.has(nk)) continue;
          if (!canPlaceAt(nx, ny, "road")) continue;
          visited.set(nk, steps + 1);
          const first = s1 || [nx, ny];
          const newHallD = hallD + 1;

          let unlockedPts = 0;
          let unlockedCount = 0;
          for (const [wx, wy] of neighbors(nx, ny)) {
            if (terrain[wy][wx] === "water" || grid[wy][wx]) continue;
            const limit = 6 + (bloomSafe.has(key(wx, wy)) ? 4 : 0);
            if (newHallD + 2 > limit) continue;
            const dormant = countDormantBloomsActivated(wx, wy);
            const nearW = isNearWater(wx, wy);
            if (dormant > 0 || nearW) {
              const tileVal = (nearW ? (bloomCool.has(key(wx, wy)) ? 4.0 : 3.25) : 2.5) + dormant;
              if (tileVal >= 3.25) {
                unlockedPts += tileVal;
                unlockedCount++;
              }
            }
          }
          const stepPts = terrain[ny][nx] === "water" ? 2.0 : 0.5;
          if (unlockedCount >= 1) {
            const avgGainPerMove = (unlockedPts + stepPts) / (steps + 1 + unlockedCount);
            if (avgGainPerMove > bestVal && unlockedPts >= 4.5) {
              bestVal = avgGainPerMove;
              bestMove = { type: "place", x: first[0], y: first[1], tool: "road" };
            }
          }
          bq.push([nx, ny, steps + 1, newHallD, first]);
        }
      }
      return bestMove;
    }

    // =========================================================================
    // PHASE 2.2: 0-CHARGE SELF-DEMOLISH DENIAL AT SUBSTEP 2 (NO RUINS ON BOARD!)
    // =========================================================================
    if (hasTeleporter && curSub === 2 && anyTeleGoesFirstNextTick && ruins.length === 0) {
      const doomedOwn = myTiles.find((t) => !t.stable && (t.decay || 0) >= 3);
      if (doomedOwn) {
        return { type: "place", x: doomedOwn.x, y: doomedOwn.y, tool: "demolish" };
      }
    }

    // =========================================================================
    // PHASE 2.5: CHARGE-CAP ANTI-WASTE (STANDARD MODE ONLY)
    // =========================================================================
    const hasWaterfrontOrThreatenedRuin = ruins.some(
      (r) => (!touchesConnected(r.x, r.y) && isNearWater(r.x, r.y)) || minEnemyDist(r.x, r.y) <= 1
    );

    if (!hasTeleporter && myTrueCharges >= 5 && !hasWaterfrontOrThreatenedRuin) {
      const sb = findBestSuperBloom(3.7, false);
      if (sb) return sb.move;
      const cp = findBestConnectedBuild(3.2, true);
      if (cp) return cp.move;
      const wf = findBestWaterfrontSeed(false);
      if (wf) return wf;
    }

    // =========================================================================
    // PHASE 3: SHORT-DISTANCE ROAD TO STAR / FREE TOWN / 2ND TRADE LINK
    // =========================================================================
    if (myTrueCharges >= 2) {
      const goals = new Map();
      for (const s of stars) goals.set(key(s.x, s.y), { val: 24.0, maxSteps: 10 });
      if (state.pendingStar && state.pendingStar.ticksLeft <= 3) {
        goals.set(key(state.pendingStar.x, state.pendingStar.y), { val: 21.5, maxSteps: 5 });
      }
      for (const ft of freeTowns) {
        if (ft.prevOwnerId !== myId) goals.set(key(ft.x, ft.y), { val: 18.0, maxSteps: 9 });
      }
      const pulseBonus = state.tick < 6 ? 7 : state.tick < 12 ? 4 : 2;
      for (const et of enemyTiles) {
        if (
          et.stable &&
          (et.type === "road" || et.type === "hall") &&
          !linkedOwners.has(et.ownerId) &&
          canSafelyLink(et.ownerId)
        ) {
          const bonus = mem.teleporters.has(et.ownerId) ? 0 : pulseBonus;
          goals.set(key(et.x, et.y), { val: 15 + bonus, maxSteps: 8 });
        }
      }

      if (goals.size > 0) {
        const bestSteps = new Map();
        const bq = [];
        for (const t of myTiles) {
          if (!t.stable || (t.type !== "road" && t.type !== "hall")) continue;
          bestSteps.set(key(t.x, t.y), 0);
          bq.push([t.x, t.y, 0, 0, null]);
        }

        let bestGoalMove = null;
        let bestRatio = hasWaterfrontOrThreatenedRuin ? 8.5 : ruins.length > 0 ? 4.0 : 2.9;

        while (bq.length > 0) {
          const [cx, cy, d, rPts, step1] = bq.shift();
          if (d >= 10) continue;
          for (const [nx, ny] of neighbors(cx, cy)) {
            const nk = key(nx, ny);
            const hit = goals.get(nk);
            if (hit && d >= 1 && d <= hit.maxSteps && step1) {
              if (d <= myTrueCharges + 5) {
                const ratio = (hit.val + rPts) / d;
                if (ratio > bestRatio) {
                  bestRatio = ratio;
                  bestGoalMove = { type: "place", x: step1[0], y: step1[1], tool: "road" };
                }
              }
            }
            if (bestSteps.has(nk)) continue;
            if (!canPlaceAt(nx, ny, "road")) continue;
            if (!hasTeleporter) {
              const connectsFarm = neighbors(nx, ny).some(([fx, fy]) => {
                const ft = grid[fy][fx];
                return ft && ft.ownerId === myId && !connected.has(key(fx, fy)) && ft.type === "build";
              });
              if (connectsFarm) continue;
            }

            bestSteps.set(nk, d + 1);
            const tilePts =
              (terrain[ny][nx] === "water" ? 2.0 : 0.5) + (grid[ny][nx]?.type === "ruins" ? 3.0 : 0);
            const s1 = step1 || [nx, ny];
            bq.push([nx, ny, d + 1, rPts + tilePts, s1]);
          }
        }
        if (bestGoalMove) return bestGoalMove;
      }
    }

    // =========================================================================
    // PHASE 3.5: STANDARD-MODE ZERO-CHARGE RUINS SALVAGE (NO RIVAL TELEPORTER)
    // =========================================================================
    if (!hasTeleporter && ruins.length > 0 && myTrueCharges >= 1) {
      let bestRuinMove = null;
      let bestRuinScore = -1e9;

      for (const r of ruins) {
        const { x, y } = r;
        const conn = touchesConnected(x, y);
        const nearW = isNearWater(x, y);
        const cooled = bloomCool.has(key(x, y));
        const eDist = minEnemyDist(x, y);
        const threatened = eDist <= 1 ? 25 : 0;
        const nearDecay1Road = neighbors(x, y).some(([nx, ny]) => {
          const nt = grid[ny][nx];
          return nt && nt.ownerId === myId && !connected.has(key(nx, ny)) && nt.type === "road" && nt.decay === 1;
        });

        let tool = "road";
        let sc = 0;

        if (!conn) {
          if (nearW && !wouldMakeTwoBuilds(x, y)) {
            tool = "build";
            sc = 140 + (cooled ? 25 : 0) + (nearDecay1Road ? 20 : 0) + threatened + Math.min(eDist, 6);
          } else {
            tool = "road";
            sc = 85 + (nearDecay1Road ? 25 : 0) + threatened + Math.min(eDist, 6);
          }
        } else {
          tool = "build";
          sc = (nearW ? 65 : 45) + (cooled ? 10 : 0) + threatened;
        }

        if (sc > bestRuinScore) {
          bestRuinScore = sc;
          bestRuinMove = { type: "place", x, y, tool };
        }
      }
      if (bestRuinMove) return bestRuinMove;
    }

    // =========================================================================
    // PHASE 4: HIGH-OWN-GAIN COUNTER-STRIKE (+6.5..+12.0 SWING) & MEGA-PIERS!
    // =========================================================================
    if (hasTeleporter && myTrueCharges >= 2) {
      // 1. High-Own-Gain Counter-Strike (>= +2.0 own AND -3.25..-6.0 rival!) ALWAYS first!
      const csHigh = findBestCounterStrike(5.0, 2.0);
      if (csHigh) return csHigh.move;

      // 2. Permanent Mega-Pier / Citadel Completion (>= +3.8 own!)
      const mega = findBestConnectedBuild(3.8, false);
      if (mega) return mega.move;

      // 3. Standalone Bloom-Lock ONLY when rival teleporter is both close/dangerous AND competitive
      //    with the 3rd-player bot (never waste +0.5 locks when Balanced/Eco is >12 pts ahead of RS!)
      const teleClose =
        (topTeleScore >= myScore - 6 || topTeleScore >= 120) &&
        (topTeleScore >= topNormalScore - 12 || topTeleScore >= 130);
      if (teleClose) {
        const csLock = findBestCounterStrike(5.0, 0);
        if (csLock) return csLock.move;
      } else {
        const csBig = findBestCounterStrike(7.5, 0);
        if (csBig) return csBig.move;
      }
    }

    if (hasTeleporter && state.pendingStar && state.pendingStar.ticksLeft <= 2 && myTrueCharges >= 3) {
      const { x: sx, y: sy } = state.pendingStar;
      const ourPath = roadDistTo(sx, sy, 2);
      if (!ourPath && canPlaceAt(sx, sy, "bloom")) {
        return { type: "place", x: sx, y: sy, tool: "bloom" };
      }
    }

    // =========================================================================
    // PHASE 5: NO RUINS READY — HIGH-YIELD PERMANENT FORTRESS + WATERFRONT!
    // =========================================================================
    if (myTrueCharges >= 2) {
      if (hasTeleporter) {
        // 1. Permanent Connected Waterfront Pier (+3.25..+4.5 UN-HIJACKABLE!)
        const cp = findBestConnectedBuild(3.2, true);
        if (cp) return cp.move;

        // 1.5. Bloomed Hijack-Immune Parasite Waterfront Pier (+4.0..+7.0, 100% immune even at 5 RS charges!)
        const bloomParasite = findBestWaterfrontSeed(true, true);
        if (bloomParasite) return bloomParasite;

        // 2. High-Value Connected Build (2x2 Citadel Completion or Dormant-Bloom Activator >= +2.8!)
        const cbHigh = findBestConnectedBuild(2.8, false);
        if (cbHigh) return cbHigh.move;

        // 3. High-Value Permanent Super-Bloom (+2.75..+5.5!)
        const sb = findBestSuperBloom(2.7, true);
        if (sb) return sb.move;

        // 4. Hijack-Immune Parasite Waterfront Pier (+3.25+, 100% immune even at 5 RS charges!)
        //    OR normal Waterfront Pier when rival staleCharges < 3!
        const parasite = findBestWaterfrontSeed(false, true);
        if (parasite) return parasite;

        const enemyReady = [...mem.teleporters].some((tid) => (state.builders[tid]?.charges ?? 0) >= 3);
        if (!enemyReady) {
          const wf = findBestWaterfrontSeed(false, false);
          if (wf) return wf;
        }

        // 5. 8-Step Road Connector to River-Bank Dormant Blooms & Waterfront Mega-Piers!
        const megaRoad = findRoadToMegaPiers();
        if (megaRoad) return megaRoad;

        // 6. Connected Water Bridge (+2.0 permanent, un-hijackable!)
        if (myTrueCharges >= 3) {
          for (let y = 0; y < GRID_H; y++) {
            for (let x = 0; x < GRID_W; x++) {
              if (terrain[y][x] === "water" && !grid[y][x] && wouldBeStableRoad(x, y)) {
                return { type: "place", x, y, tool: "road" };
              }
            }
          }
        }

        // 7. Connected Supported Build (+1.7..+2.8 with Citadel setup) or Bloom (+2.0..+2.7)
        const cbMid = findBestConnectedBuild(1.7, false);
        if (cbMid) return cbMid.move;

        const sb2 = findBestSuperBloom(1.9, true);
        if (sb2) return sb2.move;

        // 8. Secondary Counter-Strike on any remaining rival unstable builds
        const cs2 = findBestCounterStrike(4.5, 0);
        if (cs2) return cs2.move;
      } else {
        // STANDARD MODE (NO RIVAL TELEPORTER): MAX SPEED 3-TICK CASCADE RUIN-SIPHON++!
        const activeFarmTiles = myTiles.filter(
          (t) => !connected.has(key(t.x, t.y)) && (t.type === "build" || t.type === "road")
        );

        if (activeFarmTiles.length >= 6) {
          const sb = findBestSuperBloom(3.45, false);
          if (sb) return sb.move;
        }

        const cp = findBestConnectedBuild(3.2, true);
        if (cp) return cp.move;

        const wfSeed = findBestWaterfrontSeed(false);
        if (wfSeed) return wfSeed;

        if (activeFarmTiles.length < 14) {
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
                return nt && nt.ownerId === myId && !connected.has(key(nx, ny)) && nt.type === "road" && nt.decay === 1;
              });
              const sc = Math.min(eDist, 10) * 3 + (nearDecay1 ? 40 : 0) + rng() * 0.05;
              if (sc > bestDrySc) {
                bestDrySc = sc;
                bestDry = { type: "place", x, y, tool: "road" };
              }
            }
          }
          if (bestDry) return bestDry;
        }
      }
    }

    return null;
  },
};
