// Gen 2 Candidate B — "BlitzSiphon v6": Permanent-Pier + Ruin-Siphon Sub-14-Tick Speedrun Optimizer
// Strategic Thesis & Pathological Exploits:
// 1. Permanent Connected Waterfront Strip (+4.0 perm/action, 100% Unhijackable!):
//    All Gen-0 opponents spawn near water; Turn-1 Hall spawns adjacent to a passive enemy Hall (+20 pts)
//    right by the river. Connected waterfront builds (supported by water, zero roads needed up to reach 6 /
//    10 with BloomSafe!) score +3.25..+4.0 PERMANENT points per charge, NEVER decay, NEVER overheat (water
//    cools overheat!), and CANNOT be hijacked by rivals (existing.stable === true). Smart 1-2 step river
//    bridges (+2.0 on water!) unlock the opposite bank for 6-10 more permanent piers.
// 2. Conservation-Law Ruin-Pool & Zero-NULL Speedrun Balance:
//    With 3 actions/tick vs ~1.02-1.16 charges/tick, zero-NULL play requires ~9-10 cycling ruins (0-charge
//    salvages) + 100% of regenerated charges invested in +3.5..+5.5 Super-Blooms & +4.0 permanent piers.
//    Preserves initial ruins on T1-T8, seeds 2-3 waterfront builds early in solo pods to lock in 10 cycling
//    ruins (zero NULLs!), never caps at 5 charges, and executes an endgame charge-dump sprint (neededToWin <= 38).
// 3. Anti-Mirror Open-Corner Diagonal Hall Geometry & Permanent Hijacks:
//    Detects global-teleporting rivals strictly via unstable tiles (!et.stable) or high salvage count (>= 4)
//    so passive Gen-0 bots salvaging 1 adjacent ruin are NEVER misclassified. Checks that the diagonal shared
//    corner tile is ACTUALLY OPEN (not blocked by a stable enemy build!) so we never get trapped at tr1
//    behind an enemy blob. Hijacks rival unstable waterfront builds permanently with STABLE piers / Blooms.
// 4. Exact Unrounded Float Score & Full-Spectrum Lethal Solver:
//    Tracks exact .25/.5/.75 float score (159.5 -> 160 rounding), evaluates Bloom-on-Ruins cascades,
//    dormant-Bloom activations (+1.5..+2.0 extra), 1-step Trade/Star/FreeTown, and horizon-capped Phase 3 BFS.

const waitedForHall = new WeakMap();

export default {
  name: "BlitzSiphon",

  chooseMove(state, agent, rng, api) {
    const { GRID_W, GRID_H, inBounds, neighbors, key } = api;
    const { grid, terrain } = state;
    const myId = agent.id;
    const me = state.builders[myId];
    if (!me || state.phase !== "playing") return null;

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

    // Strict zero-false-positive rival detection from observable board telemetry
    const teleportRivals = new Set();
    const dangerousRivals = new Set();
    let maxEnemyScore = 0;
    for (const [oid, b] of Object.entries(state.builders)) {
      if (oid === myId) continue;
      const es = scoreByOwner.get(oid) || 0;
      if (es > maxEnemyScore) maxEnemyScore = es;
      const hasUnstable = enemyTiles.some((et) => et.ownerId === oid && !et.stable);
      const isTeleporter = hasUnstable || (b.salvaged || 0) >= 4;
      if (isTeleporter) teleportRivals.add(oid);
      if (isTeleporter || (es >= 75 && es >= myScore - 15)) {
        dangerousRivals.add(oid);
      }
    }
    const hasGlobalRival = teleportRivals.size > 0;

    // -------------------------------------------------------------------------
    // PHASE 0: OPTIMAL TURN-1 HALL PLACEMENT (OPEN-CORNER DIAGONAL + WATERFRONT!)
    // -------------------------------------------------------------------------
    if (!myHall) {
      if (enemyHalls.length === 0 && !waitedForHall.get(state)) {
        waitedForHall.set(state, true);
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
          const adjEnemyHalls = adj.filter(
            ([nx, ny]) => grid[ny][nx]?.type === "hall" && grid[ny][nx]?.ownerId !== myId
          );

          const onRuin = cell?.type === "ruins" ? 1 : 0;
          const nearW = isNearWater(x, y) ? 1 : 0;
          const adjRuins = adj.filter(([nx, ny]) => grid[ny][nx]?.type === "ruins").length;

          let nearbyWaterfrontOpen = 0;
          for (let dy = -3; dy <= 3; dy++) {
            for (let dx = -3; dx <= 3; dx++) {
              const md = Math.abs(dx) + Math.abs(dy);
              if (md > 0 && md <= 3 && inBounds(x + dx, y + dy)) {
                const tx = x + dx;
                const ty = y + dy;
                if (terrain[ty][tx] !== "water" && !grid[ty][tx] && isNearWater(tx, ty)) {
                  nearbyWaterfrontOpen++;
                }
              }
            }
          }

          const ruinPenalty = onRuin * 140 + adjRuins * 35;

          // Anti-mirror geometry with OPEN-CORNER verification!
          // Never spawn on a diagonal whose shared corner is ALREADY blocked by a stable enemy tile!
          let pairBonus = 0;
          if (adjacentHallPair && adjEnemyHalls.length === 1) {
            const [hx, hy] = adjEnemyHalls[0];
            const linkedHall = grid[hy][hx];
            const other =
              adjacentHallPair[0].x === hx && adjacentHallPair[0].y === hy
                ? adjacentHallPair[1]
                : adjacentHallPair[0];
            const linkedIsTeleporter = teleportRivals.has(linkedHall.ownerId);
            const otherIsTeleporter = teleportRivals.has(other.ownerId);
            const dx = Math.abs(x - other.x);
            const dy = Math.abs(y - other.y);
            const isDiagonal = dx === 1 && dy === 1;
            const isOpposite = dx + dy === 2 && (dx === 2 || dy === 2);

            // Check if the 1-step shared corner tile between (x,y) and `other` is passable by road!
            let openCorner = false;
            if (isDiagonal) {
              // The two shared orthogonal neighbors of (x,y) and (other.x, other.y) are
              // (hx, hy) (the hall itself!) and (x + other.x - hx, y + other.y - hy) (the free corner!).
              const cx = x + other.x - hx;
              const cy = y + other.y - hy;
              openCorner = isRoadPassable(cx, cy);
            }

            if (linkedIsTeleporter && !otherIsTeleporter) {
              pairBonus = openCorner ? -100 : -380;
            } else if (!linkedIsTeleporter && otherIsTeleporter) {
              pairBonus = openCorner ? 160 : isOpposite ? 100 : 40;
            } else {
              // If neither is flagged as teleporter yet (e.g. rival placed a connected pier on Sub 1),
              // REQUIRE an open 1-step corner so we are GUARANTEED 1 road away from tr2!
              pairBonus = openCorner ? 120 : isOpposite ? -10 : -150;
            }
          }

          let minOtherHallDist = 20;
          for (const eh of enemyHalls) {
            const d = Math.abs(eh.x - x) + Math.abs(eh.y - y);
            if (d > 1 && d < minOtherHallDist) minOtherHallDist = d;
          }

          const sc =
            adjEnemyHalls.length * 1000 -
            ruinPenalty +
            pairBonus +
            nearW * 30 +
            Math.min(nearbyWaterfrontOpen, 6) * 7 -
            (adjacentHallPair ? 0 : minOtherHallDist * 5) +
            (terrain[y][x] === "fertile" ? 4 : 0) +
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

    const wouldBuildBeStable = (x, y) => {
      const md = minNeighborReach(x, y);
      if (md === Infinity) return false;
      const newDist = md + 2;
      const limit = 6 + (bloomSafe.has(key(x, y)) ? 4 : 0);
      return newDist <= limit;
    };

    const wouldCauseCitadelOverheat = (x, y) => {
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
      return false;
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

    // Exact unrounded float score
    let tileScoreFloat = 0;
    for (const t of myTiles) {
      if (t.type === "hall") tileScoreFloat += 5;
      else if (t.type === "build") {
        if (t.citadelId) tileScoreFloat += t.bloomed ? 3 : 2.5;
        else if (t.supported) tileScoreFloat += t.bloomed ? 2.5 : 1.75;
        else tileScoreFloat += 0.5;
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

      return { delta, newBloomsCount: newBlooms.length, newlyCooledCount: newlyCooledKeys.size, permCooled };
    };

    const canSafelyLink = (ownerId, allowDangerousForLethal = false) => {
      const eScore = scoreByOwner.get(ownerId) || 0;
      if (allowDangerousForLethal && myExactScore + 15.5 >= 159.5 && myExactScore + 15.5 > eScore + 15.5) {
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
    const myPermanentPiers = myTiles.filter((t) => t.stable && t.type === "build" && isNearWater(t.x, t.y));
    const myUnstableFarmTiles = myTiles.filter(
      (t) => !connected.has(key(t.x, t.y)) && (t.type === "build" || t.type === "road")
    );
    const cyclingPool = myUnstableFarmTiles.length + ruins.length;
    const isEndgame = myExactScore >= 110 || state.tick >= 9;
    const estActionsLeft = Math.max(1, Math.ceil(neededToWin / 4.5));

    // -------------------------------------------------------------------------
    // PHASE 1: EXACT FULL-SPECTRUM LETHAL SOLVER (neededToWin <= 24!)
    // -------------------------------------------------------------------------
    if (neededToWin <= 24 && me.charges >= 1) {
      let bestLethal = null;
      let bestLethalGain = neededToWin - 1e-6;

      // 1A. 1-step Road to Star / Free Town / Trade Link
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

      // 1B. Ruin Salvages (build, bloom cascade, road)
      for (const r of ruins) {
        const { x, y } = r;
        const nearW = isNearWater(x, y);
        const cooled = bloomCool.has(key(x, y));
        const connRoad = neighbors(x, y).some(
          ([nx, ny]) =>
            grid[ny][nx]?.ownerId === myId &&
            (grid[ny][nx]?.type === "road" || grid[ny][nx]?.type === "hall")
        );

        const buildBase = nearW || connRoad ? (cooled ? 2.5 : 1.75) : 0.5;
        const buildGain = 3.0 + buildBase + (nearW ? 1.5 : 0) + dormantBloomActivationBonus(x, y);
        if (buildGain >= neededToWin && buildGain > bestLethalGain) {
          bestLethalGain = buildGain;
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

      // 1C. Charged lethal placements
      if (!bestLethal && neededToWin <= 11.5) {
        for (let y = 0; y < GRID_H; y++) {
          for (let x = 0; x < GRID_W; x++) {
            if (terrain[y][x] === "water") continue;
            const cell = grid[y][x];
            if (cell && cell.type === "ruins") continue;
            if (cell && (cell.type === "hall" || cell.type === "star" || cell.type === "freetown")) continue;
            if (cell && cell.ownerId && cell.ownerId !== myId && cell.stable) continue;
            if (cell && cell.ownerId === myId && cell.type !== "road") continue;

            const ownRoadPenalty = cell?.ownerId === myId && cell.type === "road" ? 0.5 : 0;
            const nearW = isNearWater(x, y);
            const cooled = bloomCool.has(key(x, y));
            const connRoad = neighbors(x, y).some(
              ([nx, ny]) =>
                grid[ny][nx]?.ownerId === myId &&
                (grid[ny][nx]?.type === "road" || grid[ny][nx]?.type === "hall")
            );

            if (nearW || connRoad) {
              const g =
                (cooled ? 2.5 : 1.75) +
                (nearW ? 1.5 : 0) +
                dormantBloomActivationBonus(x, y) -
                ownRoadPenalty;
              if (g >= neededToWin && g > bestLethalGain) {
                bestLethalGain = g;
                bestLethal = { type: "place", x, y, tool: "build" };
              }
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
              val += 15 + (state.tick < 6 ? 6 : 3);
              hasBigTarget = true;
            }
          }
          if (hasBigTarget && val > bestVal) {
            if (isRuin || me.charges >= 2) {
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
    if (state.pendingStar && state.pendingStar.ticksLeft <= 1 && me.charges >= 2) {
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
    const maxRoadSteps = Math.min(7, Math.max(1, estActionsLeft - 1));
    if (me.charges >= 2 && maxRoadSteps >= 2 && neededToWin > 14) {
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
      const tradeVal = state.tick < 6 ? 25.0 : state.tick < 11 ? 19.5 : 15.0;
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
        let bestRatio = waterfrontRuins.length > 0 ? 7.5 : dryRuins.length > 0 ? 4.4 : 3.8;

        while (bq.length > 0) {
          const [cx, cy, d, rPts, chCost, step1] = bq.shift();
          if (d >= maxRoadSteps) continue;
          for (const [nx, ny] of neighbors(cx, cy)) {
            const nk = key(nx, ny);
            const hit = goals.get(nk);
            if (hit && d >= 1 && d <= hit.maxSteps && step1) {
              if (chCost <= me.charges + 2) {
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
    // HELPERS: PERMANENT PIERS, RIVER BRIDGE, SUPER-BLOOMS, FARM SEEDS
    // -------------------------------------------------------------------------
    const findBestPermanentPier = (minScore = 3.2) => {
      let best = null;
      let bestSc = minScore;
      for (let y = 0; y < GRID_H; y++) {
        for (let x = 0; x < GRID_W; x++) {
          if (terrain[y][x] === "water") continue;
          if (!isNearWater(x, y)) continue;
          const cell = grid[y][x];
          if (cell) {
            if (!cell.ownerId || cell.ownerId === myId || cell.stable) continue;
          }
          if (!wouldBuildBeStable(x, y)) continue;
          if (touchesUnstableFarm(x, y)) continue;
          if (wouldCauseCitadelOverheat(x, y)) continue;

          const cooled = bloomCool.has(key(x, y));
          const dormant = dormantBloomActivationBonus(x, y);
          const myGain = (cooled ? 4.0 : 3.25) + dormant;

          let hijackBonus = 0;
          if (cell && cell.ownerId && cell.ownerId !== myId && !cell.stable) {
            hijackBonus = cell.type === "build" ? (cell.bloomed ? 4.5 : 3.5) : 1.0;
          }

          let fertileBonus = 0;
          for (const [nx, ny] of neighbors(x, y)) {
            if (terrain[ny][nx] === "fertile" && !grid[ny][nx]) fertileBonus = 0.25;
          }
          const reachBonus = (10 - minNeighborReach(x, y)) * 0.03;

          const sc = myGain + hijackBonus + fertileBonus + reachBonus;
          if (sc > bestSc) {
            bestSc = sc;
            best = {
              move: { type: "place", x, y, tool: "build" },
              permVal: myGain,
              isHijack: hijackBonus > 0,
              totalScore: sc,
            };
          }
        }
      }
      return best;
    };

    const findSmartRiverBridge = (maxSteps = 2) => {
      if (isEndgame) return null;
      const visited = new Set();
      const bq = [];
      for (const t of myTiles) {
        if (!t.stable || (t.type !== "road" && t.type !== "hall")) continue;
        const baseD = reachDist.get(key(t.x, t.y));
        if (baseD === undefined || baseD > 8) continue;
        visited.add(key(t.x, t.y));
        bq.push([t.x, t.y, 0, baseD, null]);
      }
      let bestMove = null;
      let bestSc = 0;
      while (bq.length > 0) {
        const [cx, cy, steps, rd, s1] = bq.shift();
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

          let unlockedPiers = 0;
          for (const [px, py] of neighbors(nx, ny)) {
            if (terrain[py][px] === "water" || grid[py][px]) continue;
            if (!isNearWater(px, py)) continue;
            if (wouldBuildBeStable(px, py)) continue;
            const lim = 6 + (bloomSafe.has(key(px, py)) ? 4 : 0);
            if (nextRd + 2 <= lim) unlockedPiers++;
          }

          if (unlockedPiers >= (nextSteps === 1 && isWater ? 1 : 2)) {
            const sc =
              (isWater ? 3.0 : 0.5) +
              unlockedPiers * 2.2 -
              nextSteps * 2.5 +
              (grid[ny][nx]?.type === "ruins" ? 3 : 0);
            if (sc > bestSc) {
              bestSc = sc;
              bestMove = { type: "place", x: first[0], y: first[1], tool: "road" };
            }
          }
          bq.push([nx, ny, nextSteps, nextRd, first]);
        }
      }
      return bestMove;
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
              hijackBonus = cell.type === "build" ? (cell.bloomed ? 4.2 : 3.5) : 0.8;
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
                    futureBonus += 0.22;
                  }
                }
              }
            }
          }

          const permBonus = res.permCooled * 0.2;
          const sc = res.delta + hijackBonus + permBonus + Math.min(futureBonus, 0.8);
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
                if (inBounds(gx, gy) && terrain[gy][gx] !== "water" && !grid[gy][gx] && !touchesConnected(gx, gy)) {
                  pairsWithFarm += terrain[gy][gx] === "fertile" ? 2.5 : 1;
                  break;
                }
              }
            }
          }

          const nearDecay1Road =
            state.tick <= 6 &&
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
            (nearDecay1Road ? 22 : 0) +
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

    // -------------------------------------------------------------------------
    // PHASE 4: WATERFRONT RUINS SALVAGE (0 CHARGES, +6.25..+9.0 PTS!)
    // -------------------------------------------------------------------------
    if (waterfrontRuins.length > 0) {
      let bestW = null;
      let bestWSc = -1e9;
      for (const r of waterfrontRuins) {
        const { x, y } = r;
        const cooled = bloomCool.has(key(x, y));
        const dormant = dormantBloomActivationBonus(x, y);
        const stableConn =
          wouldBuildBeStable(x, y) && !touchesUnstableFarm(x, y) && !wouldCauseCitadelOverheat(x, y);
        const canUnstable = !touchesConnected(x, y) && !wouldMakeTwoBuilds(x, y);

        if (stableConn) {
          const base = isEndgame || cyclingPool >= 10 || hasGlobalRival ? 220 : 140;
          const sc = base + (cooled ? 30 : 0) + dormant * 40;
          if (sc > bestWSc) {
            bestWSc = sc;
            bestW = { type: "place", x, y, tool: "build" };
          }
        } else if (canUnstable) {
          const eDist = minEnemyDist(x, y);
          const sc = 175 + (cooled ? 30 : 0) + dormant * 35 + (eDist <= 1 ? 25 : 0);
          if (sc > bestWSc) {
            bestWSc = sc;
            bestW = { type: "place", x, y, tool: "build" };
          }
        }
      }
      if (bestW) return bestW;
    }

    // -------------------------------------------------------------------------
    // PHASE 4.8: ENDGAME CHARGE-DUMP SPRINT (neededToWin <= 38 && charges >= 2!)
    // -------------------------------------------------------------------------
    if (neededToWin <= 38 && me.charges >= 2) {
      let bestSprint = null;
      let bestDelta = 3.6;

      for (const r of ruins) {
        const br = evalBloomDelta(r.x, r.y, false);
        if (br.delta > bestDelta) {
          bestDelta = br.delta;
          bestSprint = { type: "place", x: r.x, y: r.y, tool: "bloom" };
        }
      }

      const sb = findBestSuperBloom(bestDelta, true);
      if (sb && sb.gain > bestDelta) {
        bestDelta = sb.gain;
        bestSprint = sb.move;
      }

      const pp = findBestPermanentPier(bestDelta);
      if (pp && pp.permVal > bestDelta) {
        bestDelta = pp.permVal;
        bestSprint = pp.move;
      }

      if (!hasGlobalRival || me.charges >= 3 || neededToWin <= 14) {
        const bwf = findBestWaterfrontSeed(true);
        if (bwf && bwf.immediateGain > bestDelta) {
          bestDelta = bwf.immediateGain;
          bestSprint = bwf.move;
        }
      }

      if (bestSprint) return bestSprint;
    }

    // -------------------------------------------------------------------------
    // PHASE 5: PERMANENT ENGINE, ZERO-NULL POOL RAMP & ZERO-PING-PONG HIJACKS!
    // -------------------------------------------------------------------------
    if (me.charges >= 2) {
      // 5A. Permanent Hijack of Rival Unstable Waterfront Build (STABLE Pier or STABLE Bloom!)
      if (hasGlobalRival) {
        const permPier = findBestPermanentPier(3.2);
        const permBloom = findBestSuperBloom(3.2, false);
        if (
          permPier &&
          permPier.isHijack &&
          (!permBloom || !permBloom.isHijack || permPier.totalScore >= permBloom.totalScore)
        ) {
          return permPier.move;
        }
        if (permBloom && permBloom.isHijack) {
          return permBloom.move;
        }
      }

      // 5A2. Solo Conservation-Law Ramp (T1-T4): Lock in 10 cycling ruins FIRST (adds 2-3 waterfront
      // ruins on T1-T3!) so we have ZERO NULL sub-steps for the entire game!
      if (!hasGlobalRival && state.tick <= 4 && cyclingPool < 10 && me.charges >= 3) {
        const wf = findBestWaterfrontSeed(false);
        if (wf) return wf.move;
      }

      // 5B. Charge-Cap Anti-Waste (charges === 5 -> spend NOW so regen never pauses!)
      if (me.charges >= 5) {
        const sb = findBestSuperBloom(3.15, false);
        const pp = findBestPermanentPier(3.2);
        if (sb && (!pp || sb.totalScore >= pp.totalScore)) return sb.move;
        if (pp) return pp.move;
        const wf = findBestWaterfrontSeed(false);
        if (wf) return wf.move;
        const bridge = findSmartRiverBridge(2);
        if (bridge) return bridge;
      }

      // 5C. Super-Blooms (+3.35..+5.5 PERM) & Permanent Connected Waterfront Piers (+3.25..+4.0 PERM)!
      const minChForPerm = hasGlobalRival && dryRuins.length > 0 ? 3 : 2;
      if (me.charges >= minChForPerm) {
        const sb = findBestSuperBloom(3.35, false);
        const pp = findBestPermanentPier(3.2);

        if (sb && (!pp || sb.gain >= pp.permVal)) return sb.move;
        if (pp) return pp.move;

        if (me.charges >= 3 && myPermanentPiers.length < 7 && state.tick <= 8) {
          const bridge = findSmartRiverBridge(myPermanentPiers.length < 2 ? 2 : 1);
          if (bridge) return bridge;
        }

        if (me.charges >= 4) {
          const bwf = findBestWaterfrontSeed(true);
          if (bwf && bwf.immediateGain >= 3.95) return bwf.move;
          if (!hasGlobalRival) {
            const wf = findBestWaterfrontSeed(false);
            if (wf) return wf.move;
          }
        }
      }

      // 5D. Controlled Unstable Hijack ONLY when surplus charges (>= 4) OR rival near lethal (>= 132)!
      if (hasGlobalRival && (me.charges >= 4 || maxEnemyScore >= 132)) {
        let bestHijack = null;
        let bestSwing = 0;
        for (const et of enemyTiles) {
          if (et.stable || et.type !== "build" || !isNearWater(et.x, et.y)) continue;
          if (touchesConnected(et.x, et.y) || wouldMakeTwoBuilds(et.x, et.y)) continue;
          const es = scoreByOwner.get(et.ownerId) || 0;
          if (es < 132 && (et.decay || 0) >= 3) continue;
          const swing = (et.bloomed ? 8.0 : 6.5) + (es >= 132 ? 10 : 0) + (3 - (et.decay || 0)) * 0.5;
          if (swing > bestSwing) {
            bestSwing = swing;
            bestHijack = { type: "place", x: et.x, y: et.y, tool: "build" };
          }
        }
        if (bestHijack) return bestHijack;
      }
    }

    // -------------------------------------------------------------------------
    // PHASE 6: DRY RUINS SALVAGE (0 CHARGES — WITH ENDGAME BLOOM CASCADE!)
    // -------------------------------------------------------------------------
    if (dryRuins.length > 0) {
      if (isEndgame || cyclingPool >= 10) {
        let bestCascade = null;
        let bestCascadeVal = isEndgame ? 4.8 : 6.2;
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
        const cooled = bloomCool.has(key(x, y));
        const eDist = minEnemyDist(x, y);
        const threatened = eDist <= 1 ? 25 : 0;

        let tool = "road";
        let sc = 85 + threatened + Math.min(eDist, 6);

        if (conn) {
          tool = "build";
          sc = (isEndgame ? 100 : cyclingPool >= 10 ? 65 : 35) + (cooled ? 15 : 0) + threatened;
        }
        if (sc > bestDrySc) {
          bestDrySc = sc;
          bestDryRuin = { type: "place", x, y, tool };
        }
      }
      if (bestDryRuin) return bestDryRuin;
    }

    // -------------------------------------------------------------------------
    // PHASE 7: NO RUINS READY — MAINTAIN POOL & BUILD PERMANENT ENGINE (ch >= 2!)
    // -------------------------------------------------------------------------
    if (me.charges >= 2) {
      if (!hasGlobalRival && cyclingPool < 10 && !isEndgame) {
        const wf = findBestWaterfrontSeed(false);
        if (wf) return wf.move;
      }

      const sb = findBestSuperBloom(2.7, false);
      const pp = findBestPermanentPier(3.2);
      if (sb && (!pp || sb.gain >= pp.permVal)) return sb.move;
      if (pp) return pp.move;

      const bridge = findSmartRiverBridge(2);
      if (bridge) return bridge;

      const wf = findBestWaterfrontSeed(false);
      if (wf) return wf.move;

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
                nt.type === "road" &&
                nt.decay === 1
              );
            });
            const sc = Math.min(eDist, 10) * 3 + (nearDecay1 ? 18 : 0) + rng() * 0.05;
            if (sc > bestDrySc) {
              bestDrySc = sc;
              bestDry = { type: "place", x, y, tool: "road" };
            }
          }
        }
        if (bestDry) return bestDry;
      }

      // Fallback: connected bloomed build (+2.5 perm) or water bridge (+2.0 perm)
      let bestFallback = null;
      let bestFbVal = 1.9;
      for (let y = 0; y < GRID_H; y++) {
        for (let x = 0; x < GRID_W; x++) {
          if (grid[y][x]) continue;
          if (terrain[y][x] === "water") {
            if (touchesConnected(x, y) && !touchesUnstableFarm(x, y) && 2.0 > bestFbVal) {
              bestFbVal = 2.0;
              bestFallback = { type: "place", x, y, tool: "road" };
            }
          } else if (
            wouldBuildBeStable(x, y) &&
            !touchesUnstableFarm(x, y) &&
            !wouldCauseCitadelOverheat(x, y)
          ) {
            const nearRoad = neighbors(x, y).some(
              ([nx, ny]) =>
                grid[ny][nx]?.ownerId === myId &&
                (grid[ny][nx]?.type === "road" || grid[ny][nx]?.type === "hall")
            );
            if (nearRoad) {
              const val = (bloomCool.has(key(x, y)) ? 2.5 : 1.75) + dormantBloomActivationBonus(x, y);
              if (val > bestFbVal) {
                bestFbVal = val;
                bestFallback = { type: "place", x, y, tool: "build" };
              }
            }
          }
        }
      }
      if (bestFallback) return bestFallback;
    }

    return null;
  },
};
