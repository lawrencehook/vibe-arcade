// Gen 4 Candidate A — "IronSovereign v5": 100% Permanent Economy + True Charge Clock + Unstoppable Knockout Blitz
// Strategic Thesis & Pathological Exploits Countered:
// 1. Sub-0 Prime Riverbank Hall & Asymmetric Trade-Link Geometry:
//    - If a passive Hall exists on Sub 0 (EcoGardener), spawn adjacent on the river-facing side
//      with >=3 open escapes (+20 pts, 1470ms).
//    - If no Hall exists yet on Sub 0 (Reaper/Siphoners waited!), NEVER wait: claim the richest
//      central riverbank + fertile-meadow Hall spot (bonus on ruin!). Rivals spawn adjacent to US,
//      giving us 1-2 instant Trade Links (+20..+35 pts, 1290ms) AND first pick on Sub 1's ruins!
// 2. Exact Sim-Clock Charge Engine + Opponent Archetype Separation (Reaper vs Siphoner vs Passive):
//    - Exact `estNow` clock calibration from `lastChargeAt` on Hall placement / 5-charge spend.
//    - Separates active Reapers (remote Blooms, 0 unstable tiles) from Siphoners (unstable tiles).
//    - With Reaper in pod: let Reaper burn its own charges wiping +0.5 enemy dry roads, hold our
//      pocket Trade Link vs Reaper for a +15.5..+17.0 Lethal Finisher, enforce 100% Star-Lockdown
//      (with North/West scan-order tiebreak check!), and punish any Reaper unstable tiles immediately.
//    - Without Reaper: full Zero-Ruin Freeze-Trap + Double-Teleporter Wipeout to freeze BlitzSiphon
//      & RuinSiphon permanently at `charges <= 1`, harvest Stars/FreeTowns, and link frozen rivals.
// 3. Superior Permanent Economy ("Waterfront Citadels + Fertile Super-Blooms + Unblockable River Spine"):
//    - Phase 2 (0-charge Ruin Sweep) runs before Escape Hatch so we ALWAYS win the 4-3 initial ruin split!
//    - 2-Move Waterfront Citadel Pair Evaluator (+6.5..+7.5 / 2 charges, 0 gridlock, 0 overheat)
//      balanced directly against +4.0 contested Piers & +4.75..+6.25 Row-2 Fertile Super-Blooms!
//    - Deep River-Finder (up to 9 steps + `bloomSafe` reach-10 pier unlock when piers < 3) + Reach-17
//      Road Expansion so we NEVER get stranded inland with 0 piers!
//    - Own-Bloom Road Overwrite enabled for +15 Trade Links / +20 Stars / +15 FreeTowns.
// 4. Unstoppable Reaper-Safe Endgame Knockout Blitz (Exploits RuinReaper's `myTrueCharges >= 2` Guard!):
//    - RuinReaper spends down to 0-1 charges in mid/late game and CANNOT overwrite fresh `decay===0`
//      unstable tiles when `getTrueCharges(rr) < 2`!
//    - When `neededToWin` can be closed out in 1-3 charges (`<= 19 pts`) via global `+5.5/+6.0`
//      Dormant-Bloom Waterfront Piers (activating our Turn-1 initial ruin Blooms!) while no Reaper
//      holds >=2 charges (or we close within `myTrueCharges` substeps!), we execute an unstoppable
//      1-tick knockout sprint (+12..+18 pts) that steals close races from RuinReaper!

const tracker = new WeakMap();

export default {
  name: "IronSovereign",

  chooseMove(state, agent, rng, api) {
    const { GRID_W, GRID_H, inBounds, neighbors, key } = api;
    const { grid, terrain } = state;
    const myId = agent.id;
    const me = state.builders[myId];
    if (!me || state.phase !== "playing") return null;

    // =========================================================================
    // 0. EXACT SIM-CLOCK, SUBSTEP & OPPONENT TELEMETRY TRACKER
    // =========================================================================
    let mem = tracker.get(state);
    if (!mem) {
      mem = {
        calls: 0,
        clockBase: null,
        prevCharges: me.charges,
        prevLastChargeAt: me.lastChargeAt,
        siphoners: new Set(),
        reapers: new Set(),
        dryRoadOverwrites: 0,
      };
      tracker.set(state, mem);
    }
    mem.calls += 1;
    const curSub = (mem.calls - 1) % 3;

    if (me.lastChargeAt !== mem.prevLastChargeAt) {
      if (mem.prevCharges === 5 || mem.clockBase === null) {
        mem.clockBase = me.lastChargeAt - (mem.calls - 1) * 500;
      }
      mem.prevLastChargeAt = me.lastChargeAt;
    }
    mem.prevCharges = me.charges;

    const estNow = mem.clockBase !== null ? mem.clockBase + mem.calls * 500 : null;
    const getTrueCharges = (b) => {
      if (!b) return 0;
      if (b.charges >= 5) return 5;
      if (estNow === null) return b.charges;
      const elapsed = Math.max(0, estNow - b.lastChargeAt);
      return Math.min(5, b.charges + Math.floor(elapsed / b.rechargeMs));
    };
    const myTrueCharges = getTrueCharges(me);
    const msToNextCharge =
      myTrueCharges >= 5 || estNow === null
        ? 0
        : me.rechargeMs - (Math.max(0, estNow - me.lastChargeAt) % me.rechargeMs);

    // =========================================================================
    // 1. SINGLE-PASS BOARD SCAN & ARCHETYPE CLASSIFICATION
    // =========================================================================
    let myHall = null;
    const myTiles = [];
    const enemyHalls = [];
    const enemyTiles = [];
    const enemyTilesByOwner = new Map();
    const ruins = [];
    const stars = [];
    const freeTowns = [];
    const waterCells = [];
    const bloomCool = new Set();
    const bloomSafe = new Set();
    let anyEnemyOverdense = false;

    for (let y = 0; y < GRID_H; y++) {
      for (let x = 0; x < GRID_W; x++) {
        if (terrain[y][x] === "water") waterCells.push([x, y]);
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
        if (t.ownerId === myId) {
          myTiles.push(t);
          if (t.type === "hall") myHall = t;
        } else if (t.ownerId) {
          enemyTiles.push(t);
          if (!enemyTilesByOwner.has(t.ownerId)) enemyTilesByOwner.set(t.ownerId, []);
          enemyTilesByOwner.get(t.ownerId).push(t);
          if (t.type === "hall") enemyHalls.push(t);
          if (!t.stable) mem.siphoners.add(t.ownerId);
          if (t.overdense && (t.heat || 0) >= 1) anyEnemyOverdense = true;
        } else {
          if (t.type === "ruins") ruins.push(t);
          else if (t.type === "star") stars.push(t);
          else if (t.type === "freetown") freeTowns.push(t);
        }
      }
    }

    for (const [oid, tiles] of enemyTilesByOwner.entries()) {
      const hasUnstable = tiles.some((t) => !t.stable);
      if (hasUnstable) mem.siphoners.add(oid);
      if (tiles.length >= 2 && !mem.siphoners.has(oid)) {
        const hasRemoteBloom = tiles.some(
          (t) =>
            t.type === "bloom" &&
            !neighbors(t.x, t.y).some(([nx, ny]) => grid[ny][nx]?.ownerId === oid)
        );
        if (hasRemoteBloom) mem.reapers.add(oid);
      }
      if (mem.reapers.has(oid) && hasUnstable) {
        mem.siphoners.delete(oid);
      }
    }

    const isNearWater = (x, y) =>
      neighbors(x, y).some(([nx, ny]) => terrain[ny][nx] === "water");

    const distToNearestWater = (x, y) => {
      let best = 99;
      for (const [wx, wy] of waterCells) {
        const d = Math.abs(wx - x) + Math.abs(wy - y);
        if (d < best) best = d;
      }
      return best;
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

    const minReaperDist = (x, y) => {
      if (mem.reapers.size === 0) return 99;
      let best = 99;
      for (const et of enemyTiles) {
        if (!mem.reapers.has(et.ownerId)) continue;
        const d = Math.abs(et.x - x) + Math.abs(et.y - y);
        if (d < best) best = d;
      }
      return best;
    };

    const scoreByOwner = new Map();
    for (const entry of state.leaderboard) scoreByOwner.set(entry.id, entry.score || 0);

    let maxReaperScore = 0;
    let maxReaperTrueCharges = 0;
    let minMsUntilReaperHas2 = Infinity;
    for (const rid of mem.reapers) {
      const s = scoreByOwner.get(rid) || 0;
      if (s > maxReaperScore) maxReaperScore = s;
      const rb = state.builders[rid];
      const rc = getTrueCharges(rb);
      if (rc > maxReaperTrueCharges) maxReaperTrueCharges = rc;
      if (rb && estNow !== null) {
        if (rc >= 2) {
          minMsUntilReaperHas2 = 0;
        } else {
          const remToNext = rb.rechargeMs - (Math.max(0, estNow - rb.lastChargeAt) % rb.rechargeMs);
          const msTo2 = rc === 1 ? remToNext : remToNext + rb.rechargeMs;
          if (msTo2 < minMsUntilReaperHas2) minMsUntilReaperHas2 = msTo2;
        }
      }
    }

    const enemyUnstableDry = enemyTiles.filter(
      (et) => !et.stable && terrain[et.y][et.x] !== "water"
    );

    const isSiphonerFrozen = (oid) => {
      if (!mem.siphoners.has(oid) || mem.reapers.has(oid)) return false;
      const b = state.builders[oid];
      if (!b || (b.charges ?? 5) > 1) return false;
      if (ruins.length > 0) return false;
      if (enemyUnstableDry.length > 0) return false;
      return (scoreByOwner.get(oid) || 0) < 125;
    };

    const hasSiphoner = mem.siphoners.size > 0;
    const hasReaper = mem.reapers.size > 0;
    const allSiphonersFrozen =
      hasSiphoner && [...mem.siphoners].every((sid) => isSiphonerFrozen(sid));

    // =========================================================================
    // PHASE 0: OPTIMAL SUB-0 HALL PLACEMENT (NEVER WAIT! CLAIM RIVERBANK + LINKS!)
    // =========================================================================
    if (!myHall) {
      const isRoadPassable = (rx, ry) => {
        if (!inBounds(rx, ry)) return false;
        const c = grid[ry][rx];
        if (!c) return true;
        if (c.type === "hall" || c.type === "star" || c.type === "freetown") return false;
        if (c.ownerId && c.stable) return false;
        return true;
      };

      let bestMove = null;
      let bestScore = -1e9;

      for (let y = 0; y < GRID_H; y++) {
        for (let x = 0; x < GRID_W; x++) {
          if (terrain[y][x] === "water") continue;
          const cell = grid[y][x];
          if (cell && (cell.ownerId || cell.type === "star" || cell.type === "freetown")) continue;

          const adj = neighbors(x, y);
          const adjEnemyHalls = adj
            .map(([nx, ny]) => grid[ny][nx])
            .filter((nt) => nt && nt.type === "hall" && nt.ownerId !== myId);

          let openPassable = 0;
          let openLand = 0;
          let adjWater = 0;
          for (const [nx, ny] of adj) {
            if (isRoadPassable(nx, ny)) openPassable++;
            if (terrain[ny][nx] === "water") adjWater++;
            else if (!grid[ny][nx] || grid[ny][nx]?.type === "ruins") openLand++;
          }

          const wallPenalty =
            openPassable <= 1 ? -950 : openPassable === 2 ? -130 : openLand === 0 ? -200 : 0;

          let nearbyWaterfront = 0;
          let nearbyWaterTiles = 0;
          let nearbyFertile = 0;
          let nearbyRiverFertile = 0;
          let nearbyWildBlooms = 0;

          for (let dy = -5; dy <= 5; dy++) {
            for (let dx = -5; dx <= 5; dx++) {
              const md = Math.abs(dx) + Math.abs(dy);
              if (md === 0 || md > 5 || !inBounds(x + dx, y + dy)) continue;
              const tx = x + dx;
              const ty = y + dy;
              if (terrain[ty][tx] === "water") {
                if (md <= 3) nearbyWaterTiles++;
                continue;
              }
              if (grid[ty][tx]?.type === "bloom" && md <= 3) nearbyWildBlooms++;
              if (!grid[ty][tx] || grid[ty][tx]?.type === "ruins") {
                const nw = isNearWater(tx, ty);
                if (nw && md <= 5) nearbyWaterfront += md <= 3 ? 1.45 : 0.85;
                if (terrain[ty][tx] === "fertile" && md <= 4) {
                  nearbyFertile++;
                  if (nw || neighbors(tx, ty).some(([fx, fy]) => isNearWater(fx, fy))) {
                    nearbyRiverFertile++;
                  }
                }
              }
            }
          }

          const onRuin = cell?.type === "ruins" ? 1 : 0;
          const nearW = adjWater > 0 ? 1 : 0;
          const dWater = distToNearestWater(x, y);
          const distCenterY = Math.abs(y - 9);
          const distCenterX = Math.abs(x - 14);

          let linkScore = 0;
          if (enemyHalls.length > 0) {
            linkScore = adjEnemyHalls.length * 1400 - dWater * 24;
          }

          const firstPlaceBonus =
            enemyHalls.length === 0
              ? (openLand >= 3 && adjWater >= 1 ? 80 : openLand >= 2 && adjWater >= 1 ? 45 : 0) -
                distCenterY * 4.5
              : -distCenterY * 1.2 - distCenterX * 0.6;

          const sc =
            linkScore +
            wallPenalty +
            firstPlaceBonus +
            openPassable * 28 +
            onRuin * 55 +
            nearW * 95 +
            Math.min(nearbyWaterfront, 16) * 12 +
            Math.min(nearbyWaterTiles, 8) * 6 +
            Math.min(nearbyRiverFertile, 6) * 14 +
            Math.min(nearbyFertile, 8) * 4 +
            nearbyWildBlooms * 12 +
            (terrain[y][x] === "fertile" ? 10 : 0) +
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
    // 2. EXACT REACH DIJKSTRA & GEOMETRY / SCORING HELPERS
    // =========================================================================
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

    const minNeighborReach = (x, y) => {
      let best = Infinity;
      for (const [nx, ny] of neighbors(x, y)) {
        const d = reachDist.get(key(nx, ny));
        if (d !== undefined && d < best) best = d;
      }
      return best;
    };

    const wouldBuildBeStable = (x, y, extraCitadel = false) => {
      const md = minNeighborReach(x, y);
      if (md === Infinity) return false;
      const limit = 6 + (bloomSafe.has(key(x, y)) ? 4 : 0) + (extraCitadel ? 2 : 0);
      return md + 2 <= limit;
    };

    const wouldRoadBeStable = (x, y) => {
      const md = minNeighborReach(x, y);
      if (md === Infinity) return false;
      return md + 1 <= 18 + (bloomSafe.has(key(x, y)) ? 4 : 0);
    };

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

    const ownBloomLossIfOverwritten = (x, y) => {
      const cell = grid[y][x];
      if (!cell || cell.ownerId !== myId || cell.type !== "bloom") return 0;
      const adjOwnB = neighbors(x, y).some(
        ([nx, ny]) =>
          grid[ny][nx]?.ownerId === myId &&
          (grid[ny][nx]?.type === "build" || grid[ny][nx]?.type === "hall")
      );
      return adjOwnB ? (terrain[y][x] === "fertile" ? 3.5 : 2.8) : 0.5;
    };

    const wouldMakeTwoUnstableBuilds = (x, y) => {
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
      for (const [ox, oy] of [[0, 0], [-1, 0], [0, -1], [-1, -1]]) {
        const bx = x + ox;
        const by = y + oy;
        if (bx < 0 || by < 0 || bx >= GRID_W - 1 || by >= GRID_H - 1) continue;
        const coords = [
          [bx, by],
          [bx + 1, by],
          [bx, by + 1],
          [bx + 1, by + 1],
        ];
        let allOwnUnfused = true;
        for (const [cx, cy] of coords) {
          if (cx === x && cy === y) continue;
          const ct = grid[cy][cx];
          if (!ct || ct.ownerId !== myId || ct.type !== "build" || ct.citadelId) {
            allOwnUnfused = false;
            break;
          }
        }
        if (!allOwnUnfused) continue;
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
        if (touchesExistingCit) return true;
      }

      if (!isNearWater(x, y) && !bloomCool.has(key(x, y))) {
        const adjBuilds = neighbors(x, y).filter(
          ([nx, ny]) => grid[ny][nx]?.type === "build" || grid[ny][nx]?.type === "hall"
        ).length;
        if (adjBuilds >= 3) return true;
      }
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

    const citadelEvalAt = (x, y) => {
      let bestComplete = 0;
      let bestPairSetup = 0;
      let setupBonus = 0;

      const touchesOwnCit = neighbors(x, y).some(
        ([nx, ny]) => grid[ny][nx]?.ownerId === myId && Boolean(grid[ny][nx]?.citadelId)
      );
      if (touchesOwnCit) return { complete: 0, pairSetup: 0, setup: -1.5, isCompleter: false };

      for (const [dx, dy] of [[-1, -1], [0, -1], [-1, 0], [0, 0]]) {
        const bx = x + dx;
        const by = y + dy;
        if (!inBounds(bx, by) || !inBounds(bx + 1, by + 1)) continue;
        const coords = [
          [bx, by],
          [bx + 1, by],
          [bx, by + 1],
          [bx + 1, by + 1],
        ];
        let ownCount = 0;
        let blocked = false;
        let hasRoad = false;
        let touchesOtherCit = false;
        let newlyFusedBonus = 0;
        const openOthers = [];
        let waterTilesIn2x2 = 0;

        for (const [cx, cy] of coords) {
          if (terrain[cy][cx] === "water") {
            blocked = true;
            break;
          }
          if (isNearWater(cx, cy)) waterTilesIn2x2++;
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
          if (!t) {
            openOthers.push([cx, cy]);
            continue;
          }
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

        const selfCooled = bloomCool.has(key(x, y));
        const selfNearW = isNearWater(x, y);
        const selfNearR = neighbors(x, y).some(
          ([nx, ny]) =>
            grid[ny][nx]?.ownerId === myId &&
            (grid[ny][nx]?.type === "road" || grid[ny][nx]?.type === "hall")
        );
        const selfOld = selfNearW || selfNearR ? (selfCooled ? 2.5 : 1.75) : 0.5;
        const selfNew = selfCooled ? 3.0 : 2.5;

        if (ownCount === 3) {
          bestComplete = Math.max(bestComplete, newlyFusedBonus + (selfNew - selfOld));
        } else if (ownCount === 2 && openOthers.length === 1) {
          const [ox, oy] = openOthers[0];
          const oNearW = isNearWater(ox, oy);
          const oCooled = bloomCool.has(key(ox, oy));
          const oReach = Math.min(minNeighborReach(ox, oy), minNeighborReach(x, y) + 2);
          const oStable = oReach + 2 <= 6 + (bloomSafe.has(key(ox, oy)) ? 4 : 0) + 2;
          let oOverheat = false;
          if (!oNearW && !oCooled) {
            const adjB4 =
              neighbors(ox, oy).filter(
                ([nx, ny]) => grid[ny][nx]?.type === "build" || grid[ny][nx]?.type === "hall"
              ).length + 1;
            if (adjB4 >= 3) oOverheat = true;
          }
          if (oStable && !oOverheat) {
            const oNew = (oCooled ? 3.0 : 2.5) + (oNearW ? 1.5 : 0);
            const total2MoveGain =
              newlyFusedBonus +
              selfNew +
              (selfNearW ? 1.5 : 0) +
              oNew +
              dormantBloomActivationBonus(x, y) +
              dormantBloomActivationBonus(ox, oy);
            const amortized = total2MoveGain / 2;
            if (amortized > bestPairSetup) bestPairSetup = amortized;
            setupBonus = Math.max(setupBonus, waterTilesIn2x2 >= 2 ? 1.2 : 0.85);
          }
        } else if (ownCount === 1) {
          setupBonus = Math.max(setupBonus, waterTilesIn2x2 >= 2 ? 0.45 : 0.25);
        }
      }
      return {
        complete: bestComplete,
        pairSetup: bestPairSetup,
        setup: setupBonus,
        isCompleter: bestComplete >= 1.5,
      };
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
    let unsupportedBuildsCount = 0;
    for (const t of myTiles) {
      if (t.type === "hall") tileScoreFloat += 5;
      else if (t.type === "build") {
        if (t.citadelId) tileScoreFloat += t.bloomed ? 3 : 2.5;
        else if (t.supported) tileScoreFloat += t.bloomed ? 2.5 : 1.75;
        else {
          tileScoreFloat += 0.5;
          unsupportedBuildsCount += 1;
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

    const evalBloomDelta = (x, y) => {
      const cell = grid[y][x];
      const isRuin = cell?.type === "ruins";
      let delta = isRuin ? 3.0 : 0;

      if (cell && cell.ownerId === myId) {
        if (cell.type === "road") delta -= terrain[y][x] === "water" ? 2 : 0.5;
        else return { delta: -999, newBloomsCount: 0, newlyCooledCount: 0, unlockedPiers: 0 };
      }

      const newBlooms = [[x, y]];
      if (isRuin) {
        for (const [nx, ny] of neighbors(x, y)) {
          if (grid[ny][nx]?.type === "ruins") newBlooms.push([nx, ny]);
        }
      }

      const newlyCooledKeys = new Set();
      const newlyUnlockedKeys = new Set();
      for (const [bx, by] of newBlooms) {
        const adjOwnBuild = neighbors(bx, by).some(
          ([nx, ny]) =>
            grid[ny][nx]?.ownerId === myId &&
            (grid[ny][nx]?.type === "build" || grid[ny][nx]?.type === "hall")
        );
        const fert = terrain[by][bx] === "fertile";
        delta += adjOwnBuild ? (fert ? 2.5 : 2.0) : 0.5;

        const coolR = fert ? 2 : 1;
        const reachR = fert ? 3 : 2;
        for (let dy = -reachR; dy <= reachR; dy++) {
          for (let dx = -reachR; dx <= reachR; dx++) {
            const md = Math.abs(dx) + Math.abs(dy);
            if (md === 0 || md > reachR || !inBounds(bx + dx, by + dy)) continue;
            const tx = bx + dx;
            const ty = by + dy;
            const tk = key(tx, ty);
            if (md <= coolR && !bloomCool.has(tk) && !newlyCooledKeys.has(tk)) {
              const nt = grid[ty][tx];
              if (nt?.ownerId === myId && nt.type === "build") {
                newlyCooledKeys.add(tk);
                delta += nt.citadelId ? 0.5 : 0.75;
              }
            }
            if (!bloomSafe.has(tk) && !newlyUnlockedKeys.has(tk)) {
              if (terrain[ty][tx] !== "water" && !grid[ty][tx] && isNearWater(tx, ty)) {
                const rd = minNeighborReach(tx, ty);
                if (rd >= 5 && rd <= 8) {
                  newlyUnlockedKeys.add(tk);
                }
              }
            }
          }
        }
      }

      return {
        delta,
        newBloomsCount: newBlooms.length,
        newlyCooledCount: newlyCooledKeys.size,
        unlockedPiers: newlyUnlockedKeys.size,
      };
    };

    const evalBuildGain = (x, y) => {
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
      g += dormantBloomActivationBonus(x, y);
      const cit = citadelEvalAt(x, y);
      g += cit.complete;
      return { immediate: g, cit, supported, nearW, cooled };
    };

    const canSafelyLink = (ownerId) => {
      const eScore = scoreByOwner.get(ownerId) || 0;
      if (mem.reapers.has(ownerId)) return false;
      if (mem.siphoners.has(ownerId)) return isSiphonerFrozen(ownerId);
      return eScore < 135;
    };

    const decay3KeysByOwner = new Map();
    for (const et of enemyUnstableDry) {
      if ((et.decay || 0) >= 3) {
        if (!decay3KeysByOwner.has(et.ownerId)) decay3KeysByOwner.set(et.ownerId, new Set());
        decay3KeysByOwner.get(et.ownerId).add(key(et.x, et.y));
      }
    }
    const willPopThisTick = (et) => {
      if ((et.decay || 0) >= 3) return true;
      if ((et.decay || 0) === 2) {
        const d3 = decay3KeysByOwner.get(et.ownerId);
        if (d3 && neighbors(et.x, et.y).some(([nx, ny]) => d3.has(key(nx, ny)))) return true;
      }
      return false;
    };

    const minMyRoadDistTo = (tx, ty) => {
      let best = 99;
      for (const t of myTiles) {
        if (!t.stable || (t.type !== "road" && t.type !== "hall")) continue;
        const d = Math.abs(t.x - tx) + Math.abs(t.y - ty);
        if (d < best) best = d;
      }
      return best;
    };

    const minActiveEnemyTileDistTo = (tx, ty) => {
      let best = 99;
      for (const et of enemyTiles) {
        if (!et.stable || isSiphonerFrozen(et.ownerId)) continue;
        const d = Math.abs(et.x - tx) + Math.abs(et.y - ty);
        if (d < best) best = d;
      }
      return best;
    };

    const enemyWinsStarTiebreak = (sx, sy) => {
      const scanOrder = [
        [sx, sy - 1],
        [sx - 1, sy],
        [sx + 1, sy],
        [sx, sy + 1],
      ];
      for (const [nx, ny] of scanOrder) {
        if (!inBounds(nx, ny)) continue;
        const t = grid[ny][nx];
        if (!t || !t.stable || (t.type !== "road" && t.type !== "hall")) continue;
        if (t.ownerId === myId) return false;
        if (t.ownerId && !isSiphonerFrozen(t.ownerId)) return true;
      }
      return false;
    };

    const myPermanentPiers = myTiles.filter(
      (t) => t.stable && t.type === "build" && isNearWater(t.x, t.y)
    );

    const starNeedsCancelReserve =
      Boolean(state.pendingStar) &&
      state.pendingStar.ticksLeft <= 2 &&
      (minMyRoadDistTo(state.pendingStar.x, state.pendingStar.y) > 1 ||
        enemyWinsStarTiebreak(state.pendingStar.x, state.pendingStar.y));

    const lateAntiSpoof = hasReaper && myExactScore < 120 && maxReaperScore >= 112;
    const imminentCharge = myTrueCharges === 1 && msToNextCharge <= 500;
    const mustKeepReserve =
      ruins.length > 0 ||
      (!hasReaper && enemyUnstableDry.length > 0) ||
      anyEnemyOverdense ||
      starNeedsCancelReserve;
    const minSpendCharges = lateAntiSpoof ? 3 : mustKeepReserve && !imminentCharge ? 2 : 1;

    // =========================================================================
    // PHASE 1: EXACT FULL-SPECTRUM LETHAL SOLVER (neededToWin <= 24!)
    // =========================================================================
    if (neededToWin <= 24 && myTrueCharges >= 1) {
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
          if (cell?.ownerId === myId && cell.type !== "bloom") continue;
          const bloomPen = ownBloomLossIfOverwritten(nx, ny);
          const isRuin = cell?.type === "ruins";
          let gain = (terrain[ny][nx] === "water" ? 2.0 : 0.5) + (isRuin ? 3.0 : 0) - bloomPen;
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
        const bGain = 3.0 + evalBuildGain(x, y).immediate;
        if (bGain >= neededToWin && bGain > bestLethalGain) {
          bestLethalGain = bGain;
          bestLethal = { type: "place", x, y, tool: "build" };
        }
        const blRes = evalBloomDelta(x, y);
        if (blRes.delta >= neededToWin && blRes.delta > bestLethalGain) {
          bestLethalGain = blRes.delta;
          bestLethal = { type: "place", x, y, tool: "bloom" };
        }
        if (3.5 >= neededToWin && 3.5 > bestLethalGain) {
          bestLethalGain = 3.5;
          bestLethal = { type: "place", x, y, tool: "road" };
        }
      }

      if (!bestLethal && neededToWin <= 13) {
        for (let y = 0; y < GRID_H; y++) {
          for (let x = 0; x < GRID_W; x++) {
            if (terrain[y][x] === "water") continue;
            const cell = grid[y][x];
            if (cell && cell.type === "ruins") continue;
            if (cell && (cell.type === "hall" || cell.type === "star" || cell.type === "freetown")) continue;
            if (cell && cell.ownerId && cell.ownerId !== myId && cell.stable) continue;
            if (cell && cell.ownerId === myId && cell.type !== "road") continue;

            const ownRoadPen = cell?.ownerId === myId && cell.type === "road" ? 0.5 : 0;
            const gb = evalBuildGain(x, y).immediate - ownRoadPen;
            if (gb >= neededToWin && gb > bestLethalGain) {
              bestLethalGain = gb;
              bestLethal = { type: "place", x, y, tool: "build" };
            }
            const br = evalBloomDelta(x, y);
            if (br.delta >= neededToWin && br.delta > bestLethalGain) {
              bestLethalGain = br.delta;
              bestLethal = { type: "place", x, y, tool: "bloom" };
            }
          }
        }
      }

      if (bestLethal) return bestLethal;
    }

    // =========================================================================
    // PHASE 1.1: EXACT ZERO-LEAK 0-CHARGE SELF-DEMOLISH (BEFORE DECAY === 4!)
    // =========================================================================
    {
      const ownDecay3 = myTiles.filter((t) => !t.stable && (t.decay || 0) >= 3);
      if (ownDecay3.length > 0 && ownDecay3.length >= 3 - curSub) {
        return { type: "place", x: ownDecay3[0].x, y: ownDecay3[0].y, tool: "demolish" };
      }
    }

    // =========================================================================
    // PHASE 2: 0-CHARGE PERMANENT RUIN SWEEP (ALWAYS BEFORE ESCAPE HATCH!)
    // =========================================================================
    if (ruins.length > 0 && myTrueCharges >= 1) {
      let bestEx = null;
      let bestExSc = -1e9;

      for (const r of ruins) {
        const { x, y } = r;
        const nearW = isNearWater(x, y);
        const stableRoad = wouldRoadBeStable(x, y);
        const adjOwnRoadOrHall = neighbors(x, y).some(
          ([nx, ny]) =>
            grid[ny][nx]?.ownerId === myId &&
            grid[ny][nx]?.stable &&
            (grid[ny][nx]?.type === "road" || grid[ny][nx]?.type === "hall")
        );

        if (stableRoad && adjOwnRoadOrHall) {
          let roadTrigger = 0;
          for (const [tx, ty] of neighbors(x, y)) {
            const tt = grid[ty][tx];
            if (!tt) continue;
            if (tt.type === "star") roadTrigger += 24;
            else if (tt.type === "freetown" && tt.prevOwnerId !== myId) roadTrigger += 17;
            else if (
              tt.ownerId &&
              tt.ownerId !== myId &&
              tt.stable &&
              (tt.type === "road" || tt.type === "hall") &&
              !linkedOwners.has(tt.ownerId) &&
              canSafelyLink(tt.ownerId)
            ) {
              roadTrigger += 20;
            }
          }
          if (roadTrigger > 0) {
            const sc = (3.5 + roadTrigger) * 18;
            if (sc > bestExSc) {
              bestExSc = sc;
              bestEx = { type: "place", x, y, tool: "road" };
            }
            continue;
          }
        }

        const stableBuild = wouldBuildBeStable(x, y) && !wouldOverheatAt(x, y);
        const buildEval = stableBuild ? evalBuildGain(x, y) : null;
        const buildG = buildEval ? 3.0 + buildEval.immediate : -99;
        const bloomRes = evalBloomDelta(x, y);
        const bloomG = bloomRes.delta;
        const multiRuin = bloomRes.newBloomsCount;

        // Bonus for ruins adjacent to open waterfront tiles (pre-plants +6.0 Dormant-Bloom endgame bombs!)
        const adjOpenWaterfront = neighbors(x, y).some(
          ([nx, ny]) => terrain[ny][nx] !== "water" && !grid[ny][nx] && isNearWater(nx, ny)
        );

        let tool = "bloom";
        let sc =
          bloomG * 16 +
          (multiRuin - 1) * 110 +
          bloomRes.unlockedPiers * 14 +
          (nearW ? 30 : adjOpenWaterfront ? 22 : 0) +
          (terrain[y][x] === "fertile" ? 12 : 0);

        if (stableBuild && multiRuin === 1 && (nearW || buildG > bloomG + 0.5)) {
          tool = "build";
          sc = buildG * 16 + (nearW ? 45 : 15) + (buildEval.cit.complete > 0 ? 35 : 0);
        }

        if (minEnemyDist(x, y) <= 1) sc += 20;

        if (sc > bestExSc) {
          bestExSc = sc;
          bestEx = { type: "place", x, y, tool };
        }
      }
      if (bestEx) return bestEx;
    }

    // =========================================================================
    // PHASE 2.2: ANTI-WALL-IN EMERGENCY ESCAPE HATCH (connected.size <= 10!)
    // =========================================================================
    if (connected.size <= 10 && myTrueCharges >= 2) {
      const escapeCandidates = [];
      const seenEsc = new Set();
      for (const t of myTiles) {
        if (!connected.has(key(t.x, t.y))) continue;
        for (const [nx, ny] of neighbors(t.x, t.y)) {
          const nk = key(nx, ny);
          if (seenEsc.has(nk)) continue;
          seenEsc.add(nk);
          if (!canPlaceAt(nx, ny, "road")) continue;
          if (grid[ny][nx]?.ownerId === myId) continue;
          escapeCandidates.push([nx, ny]);
        }
      }
      const maxEscThresh = connected.size <= 3 ? 2 : 1;
      if (escapeCandidates.length > 0 && escapeCandidates.length <= maxEscThresh) {
        let bestEsc = null;
        let bestEscSc = -1e9;
        for (const [ex, ey] of escapeCandidates) {
          const isW = terrain[ey][ex] === "water";
          let onwardOpen = 0;
          let onwardWaterfront = 0;
          for (const [ox, oy] of neighbors(ex, ey)) {
            if (connected.has(key(ox, oy))) continue;
            if (canPlaceAt(ox, oy, "road") && grid[oy][ox]?.ownerId !== myId) {
              onwardOpen++;
              if (terrain[oy][ox] !== "water" && isNearWater(ox, oy)) onwardWaterfront++;
            }
          }
          const useBuild =
            !isW &&
            isNearWater(ex, ey) &&
            wouldBuildBeStable(ex, ey) &&
            !wouldOverheatAt(ex, ey) &&
            onwardOpen >= 2;
          const tool = isW ? "road" : useBuild ? "build" : "road";
          const sc =
            onwardOpen * 30 +
            onwardWaterfront * 18 +
            (isW ? 25 : 0) +
            (useBuild ? 15 : 0) -
            distToNearestWater(ex, ey) * 4 +
            (grid[ey][ex]?.type === "ruins" ? 25 : 0);
          if (sc > bestEscSc) {
            bestEscSc = sc;
            bestEsc = { type: "place", x: ex, y: ey, tool };
          }
        }
        if (bestEsc) return bestEsc;
      }
    }

    // =========================================================================
    // PHASE 2.5: INSTANT 1-STEP SUPER HARVEST (Star, FreeTown, Safe/Frozen Link)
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
          const cell = grid[ny][nx];
          if (cell?.ownerId === myId && cell.type !== "bloom") continue;

          const bloomPen = ownBloomLossIfOverwritten(nx, ny);
          const isRuin = cell?.type === "ruins";
          let val = (terrain[ny][nx] === "water" ? 2 : 0.5) + (isRuin ? 3 : 0) - bloomPen;
          let hasBigTarget = false;

          for (const [tx, ty] of neighbors(nx, ny)) {
            const tt = grid[ty][tx];
            if (!tt) continue;
            if (tt.type === "star") {
              val += 24.0;
              hasBigTarget = true;
            } else if (tt.type === "freetown" && tt.prevOwnerId !== myId) {
              val += 17.0;
              hasBigTarget = true;
            } else if (
              tt.ownerId &&
              tt.ownerId !== myId &&
              tt.stable &&
              (tt.type === "road" || tt.type === "hall") &&
              !linkedOwners.has(tt.ownerId) &&
              canSafelyLink(tt.ownerId)
            ) {
              val += 15 + (state.tick < 10 ? 7 : 3);
              hasBigTarget = true;
            }
          }
          if (hasBigTarget && val > bestVal) {
            if (isRuin || myTrueCharges >= minSpendCharges) {
              bestVal = val;
              bestInstant = { type: "place", x: nx, y: ny, tool: "road" };
            }
          }
        }
      }
      if (bestInstant) return bestInstant;
    }

    // =========================================================================
    // PHASE 2.6: 100% STRICT PENDING-STAR LOCKDOWN (WITH SCAN-ORDER TIEBREAK!)
    // =========================================================================
    if (state.pendingStar && state.pendingStar.ticksLeft <= 1 && myTrueCharges >= 1) {
      const { x: sx, y: sy } = state.pendingStar;
      const ourD = minMyRoadDistTo(sx, sy);
      const enemyD = minActiveEnemyTileDistTo(sx, sy);
      const mustCancel = ourD > 1 || enemyWinsStarTiebreak(sx, sy);
      if (mustCancel && enemyD <= 18 && canPlaceAt(sx, sy, "bloom")) {
        return { type: "place", x: sx, y: sy, tool: "bloom" };
      }
    }

    // =========================================================================
    // PHASE 2.8: ADAPTIVE ANTI-SIPHONER FREEZE-TRAP & REAPER-SPRINT PUNISHER!
    // =========================================================================
    if (enemyUnstableDry.length > 0 && myTrueCharges >= 1) {
      if (myTrueCharges >= 2 || enemyUnstableDry.some((et) => mem.reapers.has(et.ownerId))) {
        let bestPunish = null;
        let bestPunishSc = 5.2;
        for (const et of enemyUnstableDry) {
          if (et.type !== "build" && !mem.reapers.has(et.ownerId)) continue;
          const { x, y } = et;
          const nearW = isNearWater(x, y);
          const stableB = wouldBuildBeStable(x, y) && !wouldOverheatAt(x, y);
          const buildG = stableB ? evalBuildGain(x, y).immediate : -99;
          const bloomG = evalBloomDelta(x, y).delta;
          const enemyLoss = et.type === "build" ? (et.isPier ? (et.bloomed ? 4.0 : 3.25) : 1.75) : 0.5;
          const isReaperTile = mem.reapers.has(et.ownerId);

          if (stableB && (nearW || buildG >= 2.5 || isReaperTile)) {
            const sc = buildG + enemyLoss + (isReaperTile ? 6.0 : 2.5);
            if (sc > bestPunishSc) {
              bestPunishSc = sc;
              bestPunish = { type: "place", x, y, tool: "build" };
            }
          }
          if (bloomG >= 2.5 || isReaperTile || (enemyLoss >= 3.25 && myTrueCharges >= 3)) {
            const sc = bloomG + enemyLoss + (isReaperTile ? 5.0 : 0.5);
            if (sc > bestPunishSc) {
              bestPunishSc = sc;
              bestPunish = { type: "place", x, y, tool: "bloom" };
            }
          }
        }
        if (bestPunish) return bestPunish;
      }

      const maxUnstableCap = mem.siphoners.size >= 2 ? 12 : 8;
      const maxDryCap = mem.siphoners.size >= 2 ? 14 : 9;
      if (!hasReaper && enemyUnstableDry.length <= maxUnstableCap && mem.dryRoadOverwrites < maxDryCap) {
        const countD2 = enemyUnstableDry.filter((et) => (et.decay || 0) >= 2).length;
        const countD1 = enemyUnstableDry.filter((et) => (et.decay || 0) >= 1).length;

        const urgent = enemyUnstableDry.filter((et) => {
          if (willPopThisTick(et)) return true;
          const d = et.decay || 0;
          if (d >= 2 && (curSub >= 1 || countD2 >= 2 || myTrueCharges >= 3)) return true;
          if (d >= 1 && countD1 >= 2 && myTrueCharges >= 2) return true;
          return false;
        });

        if (urgent.length > 0) {
          let bestU = null;
          let bestUSc = -1e9;
          let bestIsDryRoad = false;
          for (const et of urgent) {
            const { x, y } = et;
            const popsNow = willPopThisTick(et);
            if (!popsNow && myTrueCharges < 2) continue;
            const nearW = isNearWater(x, y);
            const stableB = wouldBuildBeStable(x, y) && !wouldOverheatAt(x, y);
            const buildG = stableB ? evalBuildGain(x, y).immediate : -99;
            const bloomG = evalBloomDelta(x, y).delta;
            const enemyLoss = et.type === "build" ? (et.isPier ? (et.bloomed ? 4.0 : 3.25) : 1.5) : 0.5;
            const useBuild = stableB && (nearW || buildG >= bloomG + 0.5);
            const myGain = useBuild ? buildG : bloomG;
            const sc =
              (popsNow ? 500 : 200) +
              (et.decay || 0) * 45 +
              (myGain + enemyLoss) * 12 +
              (nearW ? 15 : 0);
            if (sc > bestUSc) {
              bestUSc = sc;
              bestU = { type: "place", x, y, tool: useBuild ? "build" : "bloom" };
              bestIsDryRoad = et.type === "road" && !useBuild && bloomG < 2.0;
            }
          }
          if (bestU) {
            if (bestIsDryRoad) mem.dryRoadOverwrites += 1;
            return bestU;
          }
        }
      }
    }

    // =========================================================================
    // PHASE 3: MULTI-STEP ROAD TO STAR / FREETOWN / SAFE OR FROZEN TRADE LINK
    // =========================================================================
    const estActionsLeft = Math.max(1, Math.ceil(neededToWin / 3.9));
    const maxRoadSteps = Math.min(10, Math.max(1, estActionsLeft - 1));
    if (myTrueCharges >= minSpendCharges && maxRoadSteps >= 2 && neededToWin > 12) {
      const goals = new Map();
      for (const s of stars) goals.set(key(s.x, s.y), { val: 26.0, maxSteps: Math.min(10, maxRoadSteps) });
      if (state.pendingStar && state.pendingStar.ticksLeft <= 3 && !hasReaper) {
        const ourD = minMyRoadDistTo(state.pendingStar.x, state.pendingStar.y);
        const enemyD = minActiveEnemyTileDistTo(state.pendingStar.x, state.pendingStar.y);
        if (ourD <= enemyD) {
          goals.set(key(state.pendingStar.x, state.pendingStar.y), {
            val: 24.0,
            maxSteps: Math.min(7, maxRoadSteps),
          });
        }
      }
      for (const ft of freeTowns) {
        if (ft.prevOwnerId !== myId) {
          goals.set(key(ft.x, ft.y), { val: 19.0, maxSteps: Math.min(7, maxRoadSteps) });
        }
      }
      const tradeVal = state.tick < 10 ? 29.0 : state.tick < 20 ? 23.5 : 17.5;
      for (const et of enemyTiles) {
        if (
          et.stable &&
          (et.type === "road" || et.type === "hall") &&
          !linkedOwners.has(et.ownerId) &&
          canSafelyLink(et.ownerId)
        ) {
          goals.set(key(et.x, et.y), { val: tradeVal, maxSteps: Math.min(9, maxRoadSteps) });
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
        let bestRatio = 2.75;

        while (bq.length > 0) {
          const [cx, cy, d, rPts, chCost, step1] = bq.shift();
          if (d >= maxRoadSteps) continue;
          for (const [nx, ny] of neighbors(cx, cy)) {
            const nk = key(nx, ny);
            const hit = goals.get(nk);
            if (hit && d >= 1 && d <= hit.maxSteps && step1) {
              if (chCost <= myTrueCharges + 5) {
                const ratio = (hit.val + rPts) / d;
                if (ratio > bestRatio) {
                  bestRatio = ratio;
                  bestGoalMove = { type: "place", x: step1[0], y: step1[1], tool: "road" };
                }
              }
            }
            if (bestDist.has(nk)) continue;
            if (!canPlaceAt(nx, ny, "road")) continue;
            const cell = grid[ny][nx];
            if (cell?.ownerId === myId && cell.type !== "bloom") continue;

            bestDist.set(nk, d + 1);
            const isR = cell?.type === "ruins";
            const bloomPen = ownBloomLossIfOverwritten(nx, ny);
            const tilePts = (terrain[ny][nx] === "water" ? 2.0 : 0.5) + (isR ? 3.0 : 0) - bloomPen;
            const s1 = step1 || [nx, ny];
            bq.push([nx, ny, d + 1, rPts + tilePts, chCost + (isR ? 0 : 1), s1]);
          }
        }
        if (bestGoalMove) return bestGoalMove;
      }
    }

    // =========================================================================
    // PHASE 4: IRON SOVEREIGN PERMANENT ECONOMY ENGINE + UNSTOPPABLE KNOCKOUT!
    // =========================================================================
    if (myTrueCharges < minSpendCharges) return null;

    // Shared global Dormant-Bloom Waterfront Blitz probe
    const findBestGlobalWaterfrontBlitz = (minGain = 3.2) => {
      let best = null;
      let bestGain = minGain;
      for (let y = 0; y < GRID_H; y++) {
        for (let x = 0; x < GRID_W; x++) {
          if (terrain[y][x] === "water" || grid[y][x] || !isNearWater(x, y)) continue;
          if (connected.has(key(x, y)) || neighbors(x, y).some(([nx, ny]) => connected.has(key(nx, ny)))) continue;
          if (wouldMakeTwoUnstableBuilds(x, y)) continue;
          const g = (bloomCool.has(key(x, y)) ? 4.0 : 3.25) + dormantBloomActivationBonus(x, y);
          if (g > bestGain) {
            bestGain = g;
            best = { move: { type: "place", x, y, tool: "build" }, gain: g };
          }
        }
      }
      return best;
    };

    // Helper A: Best Permanent Build
    const findBestPermanentBuild = (minEffVal = 1.75) => {
      let best = null;
      let bestSc = minEffVal;

      for (let y = 0; y < GRID_H; y++) {
        for (let x = 0; x < GRID_W; x++) {
          if (terrain[y][x] === "water") continue;
          const cell = grid[y][x];
          if (cell) {
            if (!cell.ownerId || cell.ownerId === myId || cell.stable) continue;
          }

          const ev = evalBuildGain(x, y);
          const stableOk = wouldBuildBeStable(x, y, ev.cit.complete > 0);
          if (!stableOk) continue;
          if (wouldOverheatAt(x, y)) continue;
          if (!ev.supported && ev.cit.complete === 0 && unsupportedBuildsCount >= 2) continue;

          let effVal = ev.immediate;
          if (
            ev.cit.pairSetup > effVal &&
            neededToWin > 8 &&
            (myTrueCharges >= 2 || msToNextCharge <= 1000)
          ) {
            effVal = Math.max(effVal, ev.cit.pairSetup - 0.15);
          }

          if (effVal < minEffVal) continue;

          let hijackBonus = 0;
          if (cell && cell.ownerId && cell.ownerId !== myId && !cell.stable) {
            hijackBonus = cell.type === "build" ? (cell.bloomed ? 4.5 : 3.5) : 1.0;
          }

          const contestedBonus = ev.nearW && hasReaper && minReaperDist(x, y) <= 4 ? 0.35 : 0;

          let fertileAdj = 0;
          for (const [nx, ny] of neighbors(x, y)) {
            if (terrain[ny][nx] === "fertile" && !grid[ny][nx]) fertileAdj = 0.28;
          }

          const citSetupBonus = ev.cit.complete === 0 ? ev.cit.setup * 0.45 : 0.25;
          const reachBonus = (10 - minNeighborReach(x, y)) * 0.025;
          const sc = effVal + hijackBonus + contestedBonus + fertileAdj + citSetupBonus + reachBonus;

          if (sc > bestSc) {
            bestSc = sc;
            best = {
              move: { type: "place", x, y, tool: "build" },
              effVal,
              immediate: ev.immediate,
              isCitComplete: ev.cit.complete > 0,
              totalScore: sc,
            };
          }
        }
      }
      return best;
    };

    // Helper B: Best Permanent Super-Bloom
    const findBestSuperBloom = (minEffVal = 2.0, allowRemoteUnlocker = false) => {
      let best = null;
      let bestSc = minEffVal;

      for (let y = 0; y < GRID_H; y++) {
        for (let x = 0; x < GRID_W; x++) {
          if (terrain[y][x] === "water") continue;
          const cell = grid[y][x];
          let hijackBonus = 0;
          if (cell) {
            if (cell.ownerId && cell.ownerId !== myId && !cell.stable) {
              hijackBonus = cell.type === "build" ? (cell.bloomed ? 4.2 : 3.5) : 0.8;
            } else {
              continue;
            }
          }

          const adj = neighbors(x, y);
          const adjOwnB = adj.filter(
            ([nx, ny]) =>
              grid[ny][nx]?.ownerId === myId &&
              (grid[ny][nx]?.type === "build" || grid[ny][nx]?.type === "hall")
          ).length;

          const res = evalBloomDelta(x, y);
          if (adjOwnB === 0 && !(allowRemoteUnlocker && res.unlockedPiers >= 2)) continue;

          const citHere = wouldBuildBeStable(x, y) ? citadelEvalAt(x, y) : null;
          let slotPenalty = 0;
          if (citHere?.isCompleter) slotPenalty += 3.0;
          if (isNearWater(x, y) && wouldBuildBeStable(x, y) && res.newlyCooledCount < 3) {
            slotPenalty += 1.25;
          }

          let futureCool = 0;
          const rad = terrain[y][x] === "fertile" ? 2 : 1;
          for (let dy = -rad; dy <= rad; dy++) {
            for (let dx = -rad; dx <= rad; dx++) {
              const md = Math.abs(dx) + Math.abs(dy);
              if (md > 0 && md <= rad && inBounds(x + dx, y + dy)) {
                const tx = x + dx;
                const ty = y + dy;
                if (!grid[ty][tx] && terrain[ty][tx] !== "water" && !bloomCool.has(key(tx, ty))) {
                  if (isNearWater(tx, ty)) futureCool += 0.38;
                  else if (wouldBuildBeStable(tx, ty)) futureCool += 0.16;
                }
              }
            }
          }

          const unlockBonus = Math.min(res.unlockedPiers, 5) * 0.45;
          const effVal = res.delta + Math.min(futureCool, 1.4) + unlockBonus - slotPenalty;
          const sc = effVal + hijackBonus;

          if (sc > bestSc) {
            bestSc = sc;
            best = {
              move: { type: "place", x, y, tool: "bloom" },
              gain: res.delta,
              effVal,
              totalScore: sc,
            };
          }
        }
      }
      return best;
    };

    // 4.0A UNSTOPPABLE ENDGAME KNOCKOUT BLITZ!
    // - Without Reaper: full 3-tick Dormant-Bloom Waterfront Blitz (`neededToWin <= 36`) when Siphoners frozen.
    // - WITH Reaper: Exact Clock-Synchronized Knockout Blitz! Computes exact `minMsUntilReaperHas2`
    //   and how many charges we can fire BEFORE RuinReaper reaches 2 charges (RuinReaper CANNOT
    //   overwrite fresh decay-0 unstable piers while holding <2 charges!).
    const pulseNextTick = linkedOwners.size > 0 && state.tick % 6 === 5 ? linkedOwners.size * 3 : 0;
    const ourChargesBeforeReaperHas2 =
      minMsUntilReaperHas2 === Infinity
        ? myTrueCharges
        : minMsUntilReaperHas2 <= 0
        ? 0
        : myTrueCharges +
          (minMsUntilReaperHas2 > msToNextCharge
            ? 1 + Math.floor((minMsUntilReaperHas2 - msToNextCharge) / Math.max(1050, me.rechargeMs))
            : 0);
    const reaperSafeKnockout =
      hasReaper &&
      (!hasSiphoner || allSiphonersFrozen) &&
      maxReaperTrueCharges <= 1 &&
      minMsUntilReaperHas2 >= 500 &&
      ourChargesBeforeReaperHas2 >= 2 &&
      neededToWin <= Math.min(22.0, ourChargesBeforeReaperHas2 * 4.6 + pulseNextTick);

    const noReaperBlitz =
      !hasReaper &&
      (!hasSiphoner || allSiphonersFrozen) &&
      neededToWin <=
        Math.min(
          36,
          (myTrueCharges + Math.floor(4500 / Math.max(1050, me.rechargeMs))) * 3.9 +
            (linkedOwners.size > 0 && (state.tick % 6 >= 3 || state.tick % 6 === 0)
              ? linkedOwners.size * 3
              : 0)
        );

    if (reaperSafeKnockout || noReaperBlitz) {
      const blitz = findBestGlobalWaterfrontBlitz(reaperSafeKnockout ? 3.9 : 3.2);
      if (blitz) {
        const permB = findBestPermanentBuild(3.0);
        const permL = findBestSuperBloom(3.0, false);
        const bestPermImm = Math.max(permB?.immediate || 0, permL?.gain || 0);
        if (blitz.gain > bestPermImm + (reaperSafeKnockout ? 0.5 : 0.05)) {
          return blitz.move;
        }
      }
    }

    // Helper C: Smart Water-Road Spine / Unblockable River-Finder BFS
    const findSmartRiverBridge = (maxSteps = 4, maxBaseReach = 16, allowBloomUnlock = false) => {
      const visited = new Set();
      const bq = [];
      for (const t of myTiles) {
        if (!t.stable || (t.type !== "road" && t.type !== "hall")) continue;
        const baseD = reachDist.get(key(t.x, t.y));
        if (baseD === undefined || baseD > maxBaseReach) continue;
        visited.add(key(t.x, t.y));
        bq.push([t.x, t.y, 0, baseD, 0, null]);
      }
      let bestMove = null;
      let bestSc = 0;
      while (bq.length > 0) {
        const [cx, cy, steps, rd, waterBonus, s1] = bq.shift();
        if (steps >= maxSteps) continue;
        for (const [nx, ny] of neighbors(cx, cy)) {
          const nk = key(nx, ny);
          if (visited.has(nk)) continue;
          if (!canPlaceAt(nx, ny, "road")) continue;
          if (grid[ny][nx]?.ownerId === myId) continue;
          if (rd + 1 > 18) continue;
          visited.add(nk);

          const nextSteps = steps + 1;
          const nextRd = rd + 1;
          const first = s1 || [nx, ny];
          const isWater = terrain[ny][nx] === "water";
          const nextWB = waterBonus + (isWater ? 2.0 : 0.5);

          let unlockedImmediate = 0;
          let unlockedWithBloom = 0;
          let unlockedBloomed = 0;
          for (const [px, py] of neighbors(nx, ny)) {
            if (terrain[py][px] === "water" || grid[py][px]) continue;
            if (!isNearWater(px, py)) continue;
            if (wouldBuildBeStable(px, py)) continue;
            const lim = 6 + (bloomSafe.has(key(px, py)) ? 4 : 0);
            if (nextRd + 2 <= lim) {
              unlockedImmediate++;
              if (bloomCool.has(key(px, py))) unlockedBloomed++;
            } else if (allowBloomUnlock && nextRd + 2 <= 10) {
              unlockedWithBloom++;
            }
          }

          let bankCluster = 0;
          if (nextSteps >= 2 && unlockedImmediate + unlockedWithBloom >= 1) {
            for (let dy = -2; dy <= 2; dy++) {
              for (let dx = -2; dx <= 2; dx++) {
                const bx = nx + dx;
                const by = ny + dy;
                if (
                  Math.abs(dx) + Math.abs(dy) <= 2 &&
                  inBounds(bx, by) &&
                  terrain[by][bx] !== "water" &&
                  !grid[by][bx] &&
                  isNearWater(bx, by)
                ) {
                  bankCluster++;
                }
              }
            }
          }

          const effUnlock = unlockedImmediate + unlockedWithBloom * 0.65;
          const minUnlock = nextSteps === 1 && isWater ? 1 : nextSteps >= 3 ? 1.5 : 1;
          if (effUnlock >= minUnlock && (nextSteps <= 2 || bankCluster >= 2 || allowBloomUnlock)) {
            const sc =
              nextWB * 1.15 +
              unlockedImmediate * 2.7 +
              unlockedWithBloom * 1.7 +
              unlockedBloomed * 0.9 +
              Math.min(bankCluster, 6) * 0.65 -
              nextSteps * (allowBloomUnlock ? 1.45 : 2.0) +
              (grid[ny][nx]?.type === "ruins" ? 3.5 : 0);
            if (sc > bestSc) {
              bestSc = sc;
              bestMove = { type: "place", x: first[0], y: first[1], tool: "road" };
            }
          }
          bq.push([nx, ny, nextSteps, nextRd, nextWB, first]);
        }
      }
      return bestMove;
    };

    // --- TIER 1: High-Yield Permanent Pier / Citadel Completion / Waterfront Citadel Pair vs Super-Bloom ---
    const topBuild = findBestPermanentBuild(3.1);
    const topBloom = findBestSuperBloom(3.35, false);
    if (topBuild && topBloom) {
      return topBuild.totalScore >= topBloom.totalScore ? topBuild.move : topBloom.move;
    }
    if (topBuild) return topBuild.move;
    if (topBloom) return topBloom.move;

    // --- TIER 2: River-Reaching / River-Walking Water Bridge (deep search if <3 piers!) ---
    const strandedInland = myPermanentPiers.length < 3;
    const bridge = findSmartRiverBridge(strandedInland ? 9 : 3, 16, strandedInland);
    if (bridge) return bridge;

    // --- TIER 3: Mid-Tier Permanent Build (Citadel Pair / Road-Backed Bloomed >= 2.4) vs Mid Super-Bloom ---
    const midBuild = findBestPermanentBuild(2.4);
    const midBloom = findBestSuperBloom(2.85, strandedInland);
    if (midBuild && midBloom) {
      return midBuild.totalScore + 0.25 >= midBloom.totalScore ? midBuild.move : midBloom.move;
    }
    if (midBuild) return midBuild.move;
    if (midBloom) return midBloom.move;

    // --- TIER 4: Water-Road Spine (+2.0 perm!) along the river ---
    {
      let bestWR = null;
      let bestWRSc = -1e9;
      for (let y = 0; y < GRID_H; y++) {
        for (let x = 0; x < GRID_W; x++) {
          if (terrain[y][x] !== "water" || grid[y][x]) continue;
          if (!wouldRoadBeStable(x, y)) continue;
          const rd = minNeighborReach(x, y);
          if (rd > 16) continue;
          let bankOpen = 0;
          for (const [nx, ny] of neighbors(x, y)) {
            if (terrain[ny][nx] !== "water" && !grid[ny][nx]) bankOpen++;
          }
          const sc = bankOpen * 5.5 - Math.abs(y - 9) * 0.3 - rd * 0.2;
          if (sc > bestWRSc) {
            bestWRSc = sc;
            bestWR = { type: "place", x, y, tool: "road" };
          }
        }
      }
      if (bestWR) return bestWR;
    }

    // --- TIER 5: Strategic Pre-Bloom & Reach-10 Pier Unlocker ---
    const preBloom = findBestSuperBloom(2.35, true);
    if (preBloom) return preBloom.move;

    // --- TIER 6: Supported Road-Backed Build / Dry Citadel Setup (>= 1.75) ---
    const lowBuild = findBestPermanentBuild(1.75);
    if (lowBuild) return lowBuild.move;

    // --- TIER 7: Proactive cleanup of enemy unstable tiles (only when NO Reaper & surplus charges) ---
    const maxUnstableClean = mem.siphoners.size >= 2 ? 12 : 7;
    const maxDryClean = mem.siphoners.size >= 2 ? 14 : 9;
    if (
      !hasReaper &&
      enemyUnstableDry.length > 0 &&
      enemyUnstableDry.length <= maxUnstableClean &&
      mem.dryRoadOverwrites < maxDryClean &&
      myTrueCharges >= 4
    ) {
      let bestClean = null;
      let bestCleanSc = -1e9;
      let bestIsDryRoad = false;
      for (const et of enemyUnstableDry) {
        const stableB = wouldBuildBeStable(et.x, et.y) && !wouldOverheatAt(et.x, et.y);
        const buildG = stableB ? evalBuildGain(et.x, et.y).immediate : -99;
        const bloomG = evalBloomDelta(et.x, et.y).delta;
        const useBuild = stableB && buildG >= bloomG;
        const sc = (et.decay || 0) * 10 + (useBuild ? buildG : bloomG) + (et.type === "build" ? 5 : 0);
        if (sc > bestCleanSc) {
          bestCleanSc = sc;
          bestClean = { type: "place", x: et.x, y: et.y, tool: useBuild ? "build" : "bloom" };
          bestIsDryRoad = et.type === "road" && !useBuild && bloomG < 2.0;
        }
      }
      if (bestClean) {
        if (bestIsDryRoad) mem.dryRoadOverwrites += 1;
        return bestClean;
      }
    }

    // --- TIER 8: Unblockable Road Expansion (up to reach 17!) toward Water & Open Map Space ---
    if (myTrueCharges >= 2) {
      let bestRoad = null;
      let bestRSc = -1e9;
      for (let y = 0; y < GRID_H; y++) {
        for (let x = 0; x < GRID_W; x++) {
          if (grid[y][x]) continue;
          if (!wouldRoadBeStable(x, y)) continue;
          const rd = minNeighborReach(x, y);
          if (rd > 17) continue;
          let openAdj = 0;
          for (const [nx, ny] of neighbors(x, y)) {
            if (terrain[ny][nx] !== "water" && !grid[ny][nx]) {
              openAdj += isNearWater(nx, ny) ? 4.5 : 1;
            }
          }
          if (openAdj === 0 && terrain[y][x] !== "water") continue;
          const dW = distToNearestWater(x, y);
          const sc =
            (terrain[y][x] === "water" ? 14 : 0) +
            openAdj * 2.2 -
            (myPermanentPiers.length < 4 ? dW * 1.4 : dW * 0.2) -
            rd * 0.35;
          if (sc > bestRSc) {
            bestRSc = sc;
            bestRoad = { type: "place", x, y, tool: "road" };
          }
        }
      }
      if (bestRoad) return bestRoad;
    }

    // --- TIER 9: Fallback Active Bloom / Anti-Cap Permanent Bloom ---
    const fbBloom = findBestSuperBloom(1.6, true);
    if (fbBloom) return fbBloom.move;

    if (myTrueCharges >= 4) {
      let bestDump = null;
      let bestDumpSc = -1e9;
      for (let y = 0; y < GRID_H; y++) {
        for (let x = 0; x < GRID_W; x++) {
          if (terrain[y][x] === "water" || grid[y][x]) continue;
          const sc =
            evalBloomDelta(x, y).delta * 10 +
            (terrain[y][x] === "fertile" ? 3 : 0) +
            (isNearWater(x, y) ? 2 : 0);
          if (sc > bestDumpSc) {
            bestDumpSc = sc;
            bestDump = { type: "place", x, y, tool: "bloom" };
          }
        }
      }
      if (bestDump) return bestDump;
    }

    return null;
  },
};
