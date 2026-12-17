// Gen 3 Candidate A — "RuinReaper v6": Zero-Ruin Freeze-Trap + 100% Star-Lock + Riverfront-Citadel Fortress
// Strategic Thesis & Pathological Exploits:
// 1. Stale-Charge Freeze Trap against BlitzSiphon & RuinSiphon:
//    sprawl.js only calls `syncCharges(builder, now)` inside `applyPlaceAction`. Any bot lacking
//    sim-clock charge tracking that drops to `charges === 1` with `ruins.length === 0` freezes
//    permanently until a Ruin spawns. We extinguish 100% of ruins (0-charge Bloom/Stable Pier),
//    proactively wipe out rival unstable dry tiles starting at decay>=1 (with a dry-road budget
//    cap of 9 so we never fall into an infinite churn trap), and guard our endgame sprint with
//    exact zero-leak 0-charge demolish (`ownDecay3.length >= 3 - curSub`).
// 2. Frozen-Rival Asymmetric Trade-Link Harvest:
//    Linking an ALREADY-FROZEN teleporter (`charges <= 1`, 0 ruins, 0 enemy unstable dry tiles,
//    score < 120) does NOT call `syncCharges` on them — they remain 100% FROZEN while WE claim
//    +15 instant pts, -180ms recharge speed (1290ms!), and +3/6t Trade Pulses!
// 3. Anti-Wall-In Escape Hatch & Citadel-Preserving Riverfront Fortress:
//    Never gets boxed in (strict Turn-1 escape scoring + Escape Hatch up to connected.size <= 8),
//    never plants Blooms on top of 2x2 Citadel completion corners, unlocks reach-10 riverbank piers
//    via `bloomSafe` Blooms, walks water bridges (+2.0 perm) for 15-25 permanent +4.0 bloomed piers,
//    and weaves zero-overheat 2x2 road-backed Citadels (+4.0..+6.0 completion spikes!).
// 4. 100% Pending-Star Lockdown (All-Tile Enemy Frontier Check + Charge Reservation):
//    Reserves 1 charge at `ticksLeft <= 2` and unconditionally cancels any `pendingStar` at
//    `ticksLeft <= 1` unless we already touch it (`ourD === 1`), starving Balanced of +20 Stars!
// 5. Exact Zero-Churn Endgame Dormant-Bloom Waterfront Blitz:
//    Measures exact dormant-bloom waterfront yield (+4.0..+8.0/charge) and finishes 125->160 in
//    <= 3.3 ticks BEFORE any tile reaches decay 4 (zero demolish thrash!).
// 6. Dual-Mode Solo Speedrun:
//    In zero-teleporter pods, runs upgraded Permanent-Pier + 10-ruin Zero-NULL Siphon with exact
//    True Charge Sync (~13 tick wins, 100% win rate).

const tracker = new WeakMap();

export default {
  name: "RuinReaper",

  chooseMove(state, agent, rng, api) {
    const { GRID_W, GRID_H, inBounds, neighbors, key } = api;
    const { grid, terrain } = state;
    const myId = agent.id;
    const me = state.builders[myId];
    if (!me || state.phase !== "playing") return null;

    // =========================================================================
    // 0. EXACT SIM-CLOCK, SUBSTEP & SEAT-ORDER TRACKER
    // =========================================================================
    let mem = tracker.get(state);
    if (!mem) {
      mem = {
        calls: 0,
        waitedForHall: false,
        clockBase: null,
        prevCharges: me.charges,
        prevLastChargeAt: me.lastChargeAt,
        teleporters: new Set(),
        passives: new Set(),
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

    const seatIds = Object.keys(state.builders);
    const nSeats = seatIds.length || 3;
    const sub0Order = [];
    for (let i = 0; i < nSeats; i++) sub0Order.push(seatIds[(i + 1) % nSeats]);

    // =========================================================================
    // 1. SINGLE-PASS BOARD SCAN & INSTANT SUB-0/SUB-1 TELEPORTER DETECTION
    // =========================================================================
    let myHall = null;
    const myTiles = [];
    const enemyHalls = [];
    const enemyTiles = [];
    const enemyTilesByOwner = new Map();
    const enemyHallByOwner = new Map();
    const ruins = [];
    const stars = [];
    const freeTowns = [];
    const bloomCool = new Set();
    const bloomSafe = new Set();
    let anyEnemyOverdense = false;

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
          if (!enemyTilesByOwner.has(t.ownerId)) enemyTilesByOwner.set(t.ownerId, []);
          enemyTilesByOwner.get(t.ownerId).push(t);
          if (t.type === "hall") {
            enemyHalls.push(t);
            enemyHallByOwner.set(t.ownerId, t);
          }
          if (!t.stable) mem.teleporters.add(t.ownerId);
          if (t.overdense && (t.heat || 0) >= 1) anyEnemyOverdense = true;
        } else {
          if (t.type === "ruins") ruins.push(t);
          else if (t.type === "star") stars.push(t);
          else if (t.type === "freetown") freeTowns.push(t);
        }
      }
    }

    if (mem.calls === 1) {
      const myPosSub0 = sub0Order.indexOf(myId);
      for (let i = 0; i < myPosSub0; i++) {
        const oid = sub0Order[i];
        if (oid !== myId && !enemyHallByOwner.has(oid)) {
          mem.teleporters.add(oid);
        }
      }
      if (enemyHalls.length >= 2) {
        for (let i = 0; i < enemyHalls.length; i++) {
          for (let j = i + 1; j < enemyHalls.length; j++) {
            const h1 = enemyHalls[i];
            const h2 = enemyHalls[j];
            if (Math.abs(h1.x - h2.x) + Math.abs(h1.y - h2.y) === 1) {
              const p1 = sub0Order.indexOf(h1.ownerId);
              const p2 = sub0Order.indexOf(h2.ownerId);
              if (p1 < p2) {
                mem.passives.add(h1.ownerId);
                mem.teleporters.add(h2.ownerId);
              } else {
                mem.passives.add(h2.ownerId);
                mem.teleporters.add(h1.ownerId);
              }
            }
          }
        }
      }
    } else if (mem.calls === 2) {
      const sub1Order = [];
      for (let i = 0; i < nSeats; i++) sub1Order.push(seatIds[(i + 2) % nSeats]);
      const myPosSub1 = sub1Order.indexOf(myId);
      for (const oid of seatIds) {
        if (oid === myId) continue;
        const tiles = enemyTilesByOwner.get(oid) || [];
        const actedSub1 = sub1Order.indexOf(oid) < myPosSub1;
        if (actedSub1 && tiles.length <= 1) {
          mem.teleporters.add(oid);
        }
      }
      if (enemyHalls.length >= 2) {
        for (let i = 0; i < enemyHalls.length; i++) {
          for (let j = i + 1; j < enemyHalls.length; j++) {
            const h1 = enemyHalls[i];
            const h2 = enemyHalls[j];
            if (Math.abs(h1.x - h2.x) + Math.abs(h1.y - h2.y) === 1) {
              const t1 = (enemyTilesByOwner.get(h1.ownerId) || []).length;
              const t2 = (enemyTilesByOwner.get(h2.ownerId) || []).length;
              if (t1 <= 1 && t2 <= 1) {
                mem.teleporters.add(h1.ownerId);
                mem.teleporters.add(h2.ownerId);
              } else if (t1 > t2) {
                mem.teleporters.add(h2.ownerId);
              } else if (t2 > t1) {
                mem.teleporters.add(h1.ownerId);
              } else {
                const p1 = sub0Order.indexOf(h1.ownerId);
                const p2 = sub0Order.indexOf(h2.ownerId);
                if (p1 < p2) {
                  mem.passives.add(h1.ownerId);
                  mem.teleporters.add(h2.ownerId);
                } else {
                  mem.passives.add(h2.ownerId);
                  mem.teleporters.add(h1.ownerId);
                }
              }
            }
          }
        }
      }
    }

    for (const [oid, tiles] of enemyTilesByOwner.entries()) {
      if (mem.teleporters.has(oid)) continue;
      const b = state.builders[oid];
      if ((b?.salvaged || 0) >= 3 && tiles.length <= 8) {
        mem.teleporters.add(oid);
        continue;
      }
      if (tiles.length >= 2) {
        for (const t of tiles) {
          const adjOwn = neighbors(t.x, t.y).some(([nx, ny]) => grid[ny][nx]?.ownerId === oid);
          if (!adjOwn) {
            mem.teleporters.add(oid);
            break;
          }
        }
      }
    }

    const hasTeleporter = mem.teleporters.size > 0;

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

    const enemyUnstableDry = enemyTiles.filter(
      (et) => !et.stable && terrain[et.y][et.x] !== "water"
    );

    const isTeleporterFrozen = (oid) => {
      if (!mem.teleporters.has(oid)) return false;
      const b = state.builders[oid];
      if (!b || (b.charges ?? 5) > 1) return false;
      if (ruins.length > 0) return false;
      if (enemyUnstableDry.length > 0) return false;
      const es = scoreByOwner.get(oid) || 0;
      return es < 120;
    };

    const allTeleportersFrozen =
      hasTeleporter && [...mem.teleporters].every((tid) => isTeleporterFrozen(tid));

    // =========================================================================
    // PHASE 0: OPTIMAL TURN-1 HALL PLACEMENT (OPEN ESCAPE + DIAGONAL + WATERFRONT!)
    // =========================================================================
    if (!myHall) {
      if (enemyHalls.length === 0 && !mem.waitedForHall) {
        mem.waitedForHall = true;
        return null;
      }

      const passiveHalls = enemyHalls.filter((h) => !mem.teleporters.has(h.ownerId));
      const teleHalls = enemyHalls.filter((h) => mem.teleporters.has(h.ownerId));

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

          const adjPassive = adjEnemyHalls.filter((h) => !mem.teleporters.has(h.ownerId));
          const adjTele = adjEnemyHalls.filter((h) => mem.teleporters.has(h.ownerId));

          const onRuin = cell?.type === "ruins" ? 1 : 0;
          const nearW = isNearWater(x, y) ? 1 : 0;
          const adjRuins = adj.filter(([nx, ny]) => grid[ny][nx]?.type === "ruins").length;

          let openPassable = 0;
          for (const [nx, ny] of adj) {
            if (isRoadPassable(nx, ny)) openPassable++;
          }
          const wallPenalty = openPassable <= 1 ? -700 : openPassable === 2 ? -55 : 0;

          let nearbyWaterfront = 0;
          let nearbyFertile = 0;
          for (let dy = -4; dy <= 4; dy++) {
            for (let dx = -4; dx <= 4; dx++) {
              const md = Math.abs(dx) + Math.abs(dy);
              if (md > 0 && md <= 4 && inBounds(x + dx, y + dy)) {
                const tx = x + dx;
                const ty = y + dy;
                if (terrain[ty][tx] !== "water" && !grid[ty][tx]) {
                  if (isNearWater(tx, ty)) nearbyWaterfront++;
                  if (terrain[ty][tx] === "fertile") nearbyFertile++;
                }
              }
            }
          }

          let linkScore = 0;
          let diagCornerBonus = 0;
          if (passiveHalls.length > 0) {
            linkScore = adjPassive.length * 1200 - adjTele.length * 600;
            if (adjPassive.length === 1 && adjTele.length === 0 && teleHalls.length > 0) {
              const ph = adjPassive[0];
              for (const th of teleHalls) {
                if (Math.abs(x - th.x) === 1 && Math.abs(y - th.y) === 1) {
                  const cx = x + th.x - ph.x;
                  const cy = y + th.y - ph.y;
                  if (isRoadPassable(cx, cy)) diagCornerBonus = 140;
                }
              }
            }
          } else {
            linkScore = adjTele.length === 1 ? 1000 : adjTele.length >= 2 ? 400 : 0;
            if (adjTele.length === 1 && teleHalls.length >= 2) {
              const hA = adjTele[0];
              const hB = teleHalls.find((h) => h.ownerId !== hA.ownerId);
              if (hB && Math.abs(x - hB.x) === 1 && Math.abs(y - hB.y) === 1) {
                const cx = x + hB.x - hA.x;
                const cy = y + hB.y - hA.y;
                if (isRoadPassable(cx, cy)) diagCornerBonus = 120;
              }
            }
          }

          const ruinScore = hasTeleporter
            ? onRuin * 35
            : -(onRuin * 160 + adjRuins * 40);

          let minOtherHallDist = 20;
          for (const eh of enemyHalls) {
            const d = Math.abs(eh.x - x) + Math.abs(eh.y - y);
            if (d > 1 && d < minOtherHallDist) minOtherHallDist = d;
          }

          const distCenter = Math.abs(x - 14) + Math.abs(y - 9);

          const sc =
            linkScore +
            diagCornerBonus +
            wallPenalty +
            openPassable * 25 +
            ruinScore +
            nearW * 55 +
            Math.min(nearbyWaterfront, 10) * 10 +
            Math.min(nearbyFertile, 6) * 4 -
            distCenter * 1.2 -
            (hasTeleporter ? 0 : minOtherHallDist * 5) +
            (terrain[y][x] === "fertile" ? 8 : 0) +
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
    // 2. EXACT REACH DIJKSTRA & GEOMETRY HELPERS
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
      return md + 2 <= 6 + (bloomSafe.has(key(x, y)) ? 4 : 0);
    };

    const wouldRoadBeStable = (x, y) => {
      const md = minNeighborReach(x, y);
      if (md === Infinity) return false;
      return md + 1 <= 18 + (bloomSafe.has(key(x, y)) ? 4 : 0);
    };

    const wouldOverheatAt = (x, y) => {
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

    const citadelBonusAt = (x, y) => {
      let bestComplete = 0;
      let setupBonus = 0;
      const touchesOwnCit = neighbors(x, y).some(
        ([nx, ny]) => grid[ny][nx]?.ownerId === myId && Boolean(grid[ny][nx]?.citadelId)
      );
      if (touchesOwnCit) return { complete: 0, setup: -1.0 };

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
          const nearW = isNearWater(x, y);
          const nearR = neighbors(x, y).some(
            ([nx, ny]) =>
              grid[ny][nx]?.ownerId === myId &&
              (grid[ny][nx]?.type === "road" || grid[ny][nx]?.type === "hall")
          );
          const selfOld = nearW || nearR ? (bloomCool.has(key(x, y)) ? 2.5 : 1.75) : 0.5;
          bestComplete = Math.max(bestComplete, newlyFusedBonus + (selfNew - selfOld));
        } else if (ownCount === 2) {
          setupBonus = Math.max(setupBonus, 0.9);
        } else if (ownCount === 1) {
          setupBonus = Math.max(setupBonus, 0.35);
        }
      }
      return { complete: bestComplete, setup: setupBonus };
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

    const evalBuildGain = (x, y, includeCitSetup = false) => {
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
      const cit = citadelBonusAt(x, y);
      g += cit.complete;
      if (includeCitSetup) g += cit.setup;
      return g;
    };

    const canSafelyLink = (ownerId, allowTeleForLethal = false) => {
      const eScore = scoreByOwner.get(ownerId) || 0;
      if (allowTeleForLethal && myExactScore + 15.5 >= 159.5 && myExactScore + 15.5 > eScore + 15.5) {
        return true;
      }
      if (mem.teleporters.has(ownerId)) {
        return isTeleporterFrozen(ownerId);
      }
      return eScore < 135;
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

    const myPermanentPiers = myTiles.filter(
      (t) => t.stable && t.type === "build" && isNearWater(t.x, t.y)
    );

    const minMyRoadDistTo = (tx, ty) => {
      let best = 99;
      for (const t of myTiles) {
        if (!t.stable || (t.type !== "road" && t.type !== "hall")) continue;
        const d = Math.abs(t.x - tx) + Math.abs(t.y - ty);
        if (d < best) best = d;
      }
      return best;
    };

    const minActiveEnemyFrontierDistTo = (tx, ty) => {
      let best = 99;
      for (const et of enemyTiles) {
        if (!et.stable) continue;
        if (isTeleporterFrozen(et.ownerId)) continue;
        const d = Math.abs(et.x - tx) + Math.abs(et.y - ty);
        if (d < best) best = d;
      }
      return best;
    };

    const starNeedsCancelReserve =
      Boolean(state.pendingStar) &&
      state.pendingStar.ticksLeft <= 2 &&
      minMyRoadDistTo(state.pendingStar.x, state.pendingStar.y) > 1;

    const mustKeepSalvageReserve =
      !hasTeleporter ||
      ruins.length > 0 ||
      enemyUnstableDry.length > 0 ||
      anyEnemyOverdense ||
      starNeedsCancelReserve;
    const minSpendCharges = mustKeepSalvageReserve ? 2 : 1;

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
        const buildGain = 3.0 + evalBuildGain(x, y, false);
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

      if (!bestLethal && neededToWin <= 12) {
        for (let y = 0; y < GRID_H; y++) {
          for (let x = 0; x < GRID_W; x++) {
            if (terrain[y][x] === "water") continue;
            const cell = grid[y][x];
            if (cell && cell.type === "ruins") continue;
            if (cell && (cell.type === "hall" || cell.type === "star" || cell.type === "freetown")) continue;
            if (cell && cell.ownerId && cell.ownerId !== myId && cell.stable) continue;
            if (cell && cell.ownerId === myId && cell.type !== "road") continue;

            const ownRoadPenalty = cell?.ownerId === myId && cell.type === "road" ? 0.5 : 0;
            const gb = evalBuildGain(x, y, false) - ownRoadPenalty;
            if (gb >= neededToWin && gb > bestLethalGain) {
              bestLethalGain = gb;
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

    // =========================================================================
    // PHASE 1.1: EXACT ZERO-LEAK 0-CHARGE SELF-DEMOLISH (BEFORE DECAY === 4!)
    // =========================================================================
    if (hasTeleporter) {
      const ownDecay3 = myTiles.filter((t) => !t.stable && (t.decay || 0) >= 3);
      if (ownDecay3.length > 0 && ownDecay3.length >= 3 - curSub) {
        return { type: "place", x: ownDecay3[0].x, y: ownDecay3[0].y, tool: "demolish" };
      }
    }

    // =========================================================================
    // PHASE 1.2: ANTI-WALL-IN EMERGENCY ESCAPE HATCH (connected.size <= 8!)
    // =========================================================================
    if (hasTeleporter && connected.size <= 8 && myTrueCharges >= 2) {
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
            (useBuild ? 15 : 0) +
            (grid[ey][ex]?.type === "ruins" ? 20 : 0);
          if (sc > bestEscSc) {
            bestEscSc = sc;
            bestEsc = { type: "place", x: ex, y: ey, tool };
          }
        }
        if (bestEsc) return bestEsc;
      }
    }

    // =========================================================================
    // PHASE 1.5: TURN-1 PASSIVE HALL SEAL (ONLY IF OUR OWN HALL HAS >= 2 ESCAPES!)
    // =========================================================================
    if (hasTeleporter && state.tick === 0 && enemyHalls.length === 1 && myTrueCharges >= 2) {
      const pHall = enemyHalls[0];
      if (!mem.teleporters.has(pHall.ownerId) && linkedOwners.has(pHall.ownerId)) {
        const openAdj = neighbors(pHall.x, pHall.y).filter(
          ([nx, ny]) => terrain[ny][nx] !== "water" && !grid[ny][nx]
        );
        const myHallEscapes = neighbors(myHall.x, myHall.y).filter(([nx, ny]) =>
          canPlaceAt(nx, ny, "road")
        ).length;
        if (openAdj.length === 1 && myHallEscapes >= 2) {
          const [sx, sy] = openAdj[0];
          const tool =
            wouldBuildBeStable(sx, sy) && !wouldOverheatAt(sx, sy) && isNearWater(sx, sy)
              ? "build"
              : "bloom";
          return { type: "place", x: sx, y: sy, tool };
        }
      }
    }

    // =========================================================================
    // PHASE 2: ANTI-TELEPORTER ZERO-RUIN EXTINGUISHER (0 CHARGES!)
    // =========================================================================
    if (hasTeleporter && ruins.length > 0 && myTrueCharges >= 1) {
      let bestEx = null;
      let bestExSc = -1e9;

      for (const r of ruins) {
        const { x, y } = r;
        const nearW = isNearWater(x, y);
        const stableBuild = wouldBuildBeStable(x, y) && !wouldOverheatAt(x, y);
        const buildG = stableBuild ? 3.0 + evalBuildGain(x, y, true) : -99;
        const bloomRes = evalBloomDelta(x, y, false);
        const bloomG = bloomRes.delta;
        const multiRuin = bloomRes.newBloomsCount;

        let tool = "bloom";
        let sc = bloomG * 15 + (multiRuin - 1) * 90 + (nearW ? 35 : 0);

        if (stableBuild && multiRuin === 1 && (nearW || buildG > bloomG + 0.5)) {
          tool = "build";
          sc = buildG * 15 + (nearW ? 45 : 15);
        }

        if (minEnemyDist(x, y) <= 1) sc += 25;

        if (sc > bestExSc) {
          bestExSc = sc;
          bestEx = { type: "place", x, y, tool };
        }
      }

      if (bestEx) return bestEx;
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
              val += 15 + (state.tick < 8 ? 6 : 3);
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
    // PHASE 2.6: 100% STRICT PENDING-STAR LOCKDOWN (ZERO STARS FOR BALANCED!)
    // =========================================================================
    if (state.pendingStar && state.pendingStar.ticksLeft <= 1 && myTrueCharges >= 1) {
      const { x: sx, y: sy } = state.pendingStar;
      const ourD = minMyRoadDistTo(sx, sy);
      const enemyD = minActiveEnemyFrontierDistTo(sx, sy);
      if (ourD > 1 && enemyD <= 18 && canPlaceAt(sx, sy, "bloom")) {
        return { type: "place", x: sx, y: sy, tool: hasTeleporter ? "bloom" : "road" };
      }
    }

    // =========================================================================
    // PHASE 2.8: ANTI-TELEPORTER FREEZE-LOCK — WITH DRY-ROAD BUDGET CAP (9)!
    // =========================================================================
    if (hasTeleporter && enemyUnstableDry.length > 0 && myTrueCharges >= 1) {
      const manageableWipeout =
        enemyUnstableDry.length <= 7 && mem.dryRoadOverwrites < 9;

      if (manageableWipeout) {
        const countDecay2Plus = enemyUnstableDry.filter((et) => (et.decay || 0) >= 2).length;
        const countDecay1Plus = enemyUnstableDry.filter((et) => (et.decay || 0) >= 1).length;

        const urgentTargets = enemyUnstableDry.filter((et) => {
          if (willPopThisTick(et)) return true;
          const d = et.decay || 0;
          if (d >= 2 && (curSub >= 1 || countDecay2Plus >= 2 || myTrueCharges >= 3)) return true;
          if (d >= 1 && countDecay1Plus >= 2 && myTrueCharges >= 2) return true;
          return false;
        });

        if (urgentTargets.length > 0) {
          let bestUrg = null;
          let bestUrgSc = -1e9;
          let bestUrgIsDryRoad = false;

          for (const et of urgentTargets) {
            const { x, y } = et;
            const popsNow = willPopThisTick(et);
            if (!popsNow && myTrueCharges < 2) continue;

            const nearW = isNearWater(x, y);
            const stableB = wouldBuildBeStable(x, y) && !wouldOverheatAt(x, y);
            const buildG = stableB ? evalBuildGain(x, y, true) : -99;
            const bloomG = evalBloomDelta(x, y, false).delta;
            const enemyLoss = et.type === "build" ? (et.isPier ? (et.bloomed ? 4.0 : 3.25) : 1.5) : 0.5;

            const useBuild = stableB && (nearW || buildG >= bloomG + 0.5);
            const myGain = useBuild ? buildG : bloomG;
            const sc =
              (popsNow ? 500 : 200) +
              (et.decay || 0) * 45 +
              (myGain + enemyLoss) * 12 +
              (nearW ? 15 : 0);

            if (sc > bestUrgSc) {
              bestUrgSc = sc;
              bestUrg = { type: "place", x, y, tool: useBuild ? "build" : "bloom" };
              bestUrgIsDryRoad = et.type === "road" && !useBuild && bloomG < 2.0;
            }
          }
          if (bestUrg) {
            if (bestUrgIsDryRoad) mem.dryRoadOverwrites += 1;
            return bestUrg;
          }
        }
      }

      if (myTrueCharges >= 2) {
        let bestStrike = null;
        let bestStrikeSc = manageableWipeout ? 5.5 : 5.0;

        for (const et of enemyUnstableDry) {
          if (et.type !== "build") continue;
          const { x, y } = et;
          const nearW = isNearWater(x, y);
          const stableB = wouldBuildBeStable(x, y) && !wouldOverheatAt(x, y);
          const buildG = stableB ? evalBuildGain(x, y, true) : -99;
          const bloomG = evalBloomDelta(x, y, false).delta;
          const enemyLoss = et.isPier ? (et.bloomed ? 4.0 : 3.25) : 1.75;
          const rivalActive = (state.builders[et.ownerId]?.charges ?? 0) >= 2;

          if (stableB && (nearW || buildG >= 2.5)) {
            const sc = buildG + enemyLoss + 2.5 + (rivalActive ? 1.5 : 0);
            if (sc > bestStrikeSc) {
              bestStrikeSc = sc;
              bestStrike = { type: "place", x, y, tool: "build" };
            }
          }
          if (bloomG >= 2.5 || (rivalActive && enemyLoss >= 3.2 && myTrueCharges >= 3)) {
            const sc = bloomG + enemyLoss + (rivalActive ? 1.5 : 0);
            if (sc > bestStrikeSc) {
              bestStrikeSc = sc;
              bestStrike = { type: "place", x, y, tool: "bloom" };
            }
          }
        }
        if (bestStrike) return bestStrike;
      }
    }

    // =========================================================================
    // PHASE 3: MULTI-STEP ROAD TO STAR / FREETOWN / SAFE OR FROZEN LINK
    // =========================================================================
    const estActionsLeft = Math.max(1, Math.ceil(neededToWin / 3.8));
    const maxRoadSteps = Math.min(10, Math.max(1, estActionsLeft - 1));
    if (myTrueCharges >= minSpendCharges && maxRoadSteps >= 2 && neededToWin > 12) {
      const goals = new Map();
      for (const s of stars) goals.set(key(s.x, s.y), { val: 25.0, maxSteps: Math.min(10, maxRoadSteps) });
      if (state.pendingStar && state.pendingStar.ticksLeft <= 3) {
        const ourD = minMyRoadDistTo(state.pendingStar.x, state.pendingStar.y);
        const enemyD = minActiveEnemyFrontierDistTo(state.pendingStar.x, state.pendingStar.y);
        if (ourD <= enemyD) {
          goals.set(key(state.pendingStar.x, state.pendingStar.y), {
            val: 23.0,
            maxSteps: Math.min(7, maxRoadSteps),
          });
        }
      }
      for (const ft of freeTowns) {
        if (ft.prevOwnerId !== myId)
          goals.set(key(ft.x, ft.y), { val: 18.0, maxSteps: Math.min(7, maxRoadSteps) });
      }
      const tradeVal = state.tick < 10 ? 28.0 : state.tick < 20 ? 23.0 : 17.0;
      for (const et of enemyTiles) {
        if (
          et.stable &&
          (et.type === "road" || et.type === "hall") &&
          !linkedOwners.has(et.ownerId) &&
          canSafelyLink(et.ownerId, false)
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
        let bestRatio = hasTeleporter ? 2.6 : ruins.length > 0 ? 5.0 : 3.8;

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
            if (grid[ny][nx]?.ownerId === myId) continue;
            if (!hasTeleporter && touchesUnstableFarm(nx, ny)) continue;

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

    // =========================================================================
    // SHARED HELPERS: PERMANENT BUILDS, CITADEL-PRESERVING BLOOMS, BRIDGES
    // =========================================================================
    const findBestPermanentBuild = (minGain = 3.2, requireWater = false) => {
      let best = null;
      let bestSc = minGain;

      for (let y = 0; y < GRID_H; y++) {
        for (let x = 0; x < GRID_W; x++) {
          if (terrain[y][x] === "water") continue;
          const nearW = isNearWater(x, y);
          if (requireWater && !nearW) continue;
          const cell = grid[y][x];
          if (cell) {
            if (!cell.ownerId || cell.ownerId === myId || cell.stable) continue;
          }
          if (!wouldBuildBeStable(x, y)) continue;
          if (!hasTeleporter && touchesUnstableFarm(x, y)) continue;
          if (wouldOverheatAt(x, y)) continue;

          const myGain = evalBuildGain(x, y, hasTeleporter);
          if (myGain < minGain) continue;

          let hijackBonus = 0;
          if (cell && cell.ownerId && cell.ownerId !== myId && !cell.stable) {
            hijackBonus = cell.type === "build" ? (cell.bloomed ? 4.5 : 3.5) : 1.0;
          }

          let fertileAdj = 0;
          for (const [nx, ny] of neighbors(x, y)) {
            if (terrain[ny][nx] === "fertile" && !grid[ny][nx]) fertileAdj = 0.25;
          }

          const reachBonus = (10 - minNeighborReach(x, y)) * 0.03;
          const sc = myGain + hijackBonus + fertileAdj + reachBonus;
          if (sc > bestSc) {
            bestSc = sc;
            best = {
              move: { type: "place", x, y, tool: "build" },
              permVal: myGain,
              totalScore: sc,
            };
          }
        }
      }
      return best;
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
          if (!hasTeleporter && touchesConnected(x, y) && touchesUnstableFarm(x, y)) continue;

          const adj = neighbors(x, y);
          const adjActiveOwnB = adj.filter(
            ([nx, ny]) =>
              grid[ny][nx]?.ownerId === myId &&
              (grid[ny][nx]?.type === "build" || grid[ny][nx]?.type === "hall")
          ).length;
          const adjFarmSites = !hasTeleporter
            ? adj.filter(([nx, ny]) => isWaterfrontFarmTile(nx, ny)).length
            : 0;

          if (immediateOnly && adjActiveOwnB === 0) continue;
          if (!immediateOnly && adjActiveOwnB === 0 && adjFarmSites === 0) continue;

          const res = evalBloomDelta(x, y, !immediateOnly && !hasTeleporter);
          if (res.newlyCooledCount === 0 && !immediateOnly && hijackBonus === 0) continue;

          // Citadel-Preservation: NEVER plant a Bloom on a tile that completes a 2x2 Citadel!
          const citHere = hasTeleporter && wouldBuildBeStable(x, y) ? citadelBonusAt(x, y).complete : 0;
          const citPenalty = citHere >= 1.5 ? 2.0 : 0;

          let futureBonus = 0;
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
                  futureBonus += 0.28;
                }
              }
            }
          }

          const permBonus = res.permCooled * 0.2;
          const sc = res.delta + hijackBonus + permBonus + Math.min(futureBonus, 1.2) - citPenalty;
          if (sc > bestSc) {
            bestSc = sc;
            best = {
              move: { type: "place", x, y, tool: "bloom" },
              gain: res.delta,
              totalScore: sc,
            };
          }
        }
      }
      return best;
    };

    const findBestGlobalWaterfrontBlitz = (minGain = 3.2) => {
      let best = null;
      let bestGain = minGain;
      for (let y = 0; y < GRID_H; y++) {
        for (let x = 0; x < GRID_W; x++) {
          if (terrain[y][x] === "water" || grid[y][x]) continue;
          if (!isNearWater(x, y)) continue;
          if (touchesConnected(x, y)) continue;
          if (wouldMakeTwoBuilds(x, y)) continue;
          const g = (bloomCool.has(key(x, y)) ? 4.0 : 3.25) + dormantBloomActivationBonus(x, y);
          if (g > bestGain) {
            bestGain = g;
            best = { move: { type: "place", x, y, tool: "build" }, gain: g };
          }
        }
      }
      return best;
    };

    const findSmartRiverBridge = (maxSteps = 4, maxBaseReach = 15) => {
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
          if (!hasTeleporter && touchesUnstableFarm(nx, ny)) continue;
          visited.add(nk);

          const nextSteps = steps + 1;
          const nextRd = rd + 1;
          const first = s1 || [nx, ny];
          const isWater = terrain[ny][nx] === "water";
          const nextWB = waterBonus + (isWater ? 2.0 : 0.5);

          let unlockedPiers = 0;
          let unlockedBloomed = 0;
          for (const [px, py] of neighbors(nx, ny)) {
            if (terrain[py][px] === "water" || grid[py][px]) continue;
            if (!isNearWater(px, py)) continue;
            if (wouldBuildBeStable(px, py)) continue;
            const lim = 6 + (bloomSafe.has(key(px, py)) ? 4 : 0);
            if (nextRd + 2 <= lim) {
              unlockedPiers++;
              if (bloomCool.has(key(px, py))) unlockedBloomed++;
            }
          }

          let bankCluster = 0;
          if (nextSteps >= 2 && unlockedPiers >= 1) {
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

          const minUnlock = nextSteps === 1 && isWater ? 1 : nextSteps >= 3 ? 2 : 1;
          if (unlockedPiers >= minUnlock && (nextSteps <= 2 || bankCluster >= 3)) {
            const sc =
              nextWB * 1.1 +
              unlockedPiers * 2.5 +
              unlockedBloomed * 0.8 +
              Math.min(bankCluster, 6) * 0.6 -
              nextSteps * 2.1 +
              (grid[ny][nx]?.type === "ruins" ? 3 : 0);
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

    // =========================================================================
    // PHASE 4 (ANTI-TELEPORTER MODE): ZERO-CHURN ENDGAME BLITZ + FORTRESS!
    // =========================================================================
    if (hasTeleporter) {
      // 4.0 EXACT ZERO-CHURN ENDGAME DORMANT-BLOOM WATERFRONT BLITZ!
      const chargesIn3Ticks = myTrueCharges + Math.floor(4500 / Math.max(1050, me.rechargeMs));
      const pulseIn3Ticks =
        linkedOwners.size > 0 && (state.tick % 6 >= 3 || state.tick % 6 === 0)
          ? linkedOwners.size * 3
          : 0;
      const topBlitzProbe = allTeleportersFrozen ? findBestGlobalWaterfrontBlitz(3.2) : null;
      const avgBlitzYield = topBlitzProbe && topBlitzProbe.gain >= 5.0 ? 4.3 : 3.85;
      const maxSafeSprintGain = Math.min(37, chargesIn3Ticks * avgBlitzYield + pulseIn3Ticks);

      if (
        allTeleportersFrozen &&
        neededToWin <= maxSafeSprintGain &&
        myTrueCharges >= (starNeedsCancelReserve || anyEnemyOverdense ? 2 : 1)
      ) {
        let bestMove = null;
        let bestVal = 0;

        const sb = findBestSuperBloom(3.2, true);
        if (sb && sb.gain > bestVal) {
          bestVal = sb.gain;
          bestMove = sb.move;
        }
        const pp = findBestPermanentBuild(3.2, false);
        if (pp && pp.permVal > bestVal) {
          bestVal = pp.permVal;
          bestMove = pp.move;
        }
        if (topBlitzProbe && topBlitzProbe.gain > bestVal) {
          bestVal = topBlitzProbe.gain;
          bestMove = topBlitzProbe.move;
        }
        if (bestMove) return bestMove;
      }

      if (myTrueCharges >= minSpendCharges) {
        // 4A. Permanent Pier / 2x2 Citadel Completion (>= 3.15) vs High-Yield Super-Bloom (>= 3.45)
        const sb = findBestSuperBloom(3.45, true);
        const pp = findBestPermanentBuild(3.15, false);
        if (pp && (!sb || pp.permVal >= sb.gain)) return pp.move;
        if (sb) return sb.move;

        // 4B. River-Reaching / River-Walking Bridge (unlocks fresh +4.0 permanent piers!)
        const bridgeDepth = myPermanentPiers.length < 3 ? 6 : 3;
        const bridge = findSmartRiverBridge(bridgeDepth, 16);
        if (bridge) return bridge;

        // 4C. Bloomed Road-Backed Build / 2x2 Citadel Setup (>= 2.4) vs Mid Super-Bloom (>= 2.95)
        const cbMid = findBestPermanentBuild(2.4, false);
        const sbMid = findBestSuperBloom(2.95, true);
        if (cbMid && (!sbMid || cbMid.permVal + 0.35 >= sbMid.gain)) return cbMid.move;
        if (sbMid) return sbMid.move;

        // 4D. Water-Walking Road (+2.0 perm!) along the river
        {
          let bestWaterRoad = null;
          let bestWrSc = -1e9;
          for (let y = 0; y < GRID_H; y++) {
            for (let x = 0; x < GRID_W; x++) {
              if (terrain[y][x] !== "water" || grid[y][x]) continue;
              if (!wouldRoadBeStable(x, y)) continue;
              const rd = minNeighborReach(x, y);
              if (rd > 15) continue;
              let bankOpen = 0;
              for (const [nx, ny] of neighbors(x, y)) {
                if (terrain[ny][nx] !== "water" && !grid[ny][nx]) bankOpen++;
              }
              const sc = bankOpen * 5 - Math.abs(y - 9) * 0.3 - rd * 0.2;
              if (sc > bestWrSc) {
                bestWrSc = sc;
                bestWaterRoad = { type: "place", x, y, tool: "road" };
              }
            }
          }
          if (bestWaterRoad) return bestWaterRoad;
        }

        // 4E. Strategic Fertile/Pier-Cooling Pre-Bloom (preserving 2x2 Citadel completion corners!)
        {
          let bestPre = null;
          let bestPreSc = 2.65;
          for (let y = 0; y < GRID_H; y++) {
            for (let x = 0; x < GRID_W; x++) {
              if (terrain[y][x] === "water" || grid[y][x]) continue;
              const adjOwnB = neighbors(x, y).some(
                ([nx, ny]) =>
                  grid[ny][nx]?.ownerId === myId &&
                  (grid[ny][nx]?.type === "build" || grid[ny][nx]?.type === "hall")
              );
              if (!adjOwnB) continue;
              if (wouldBuildBeStable(x, y) && citadelBonusAt(x, y).complete >= 1.5) continue;
              const res = evalBloomDelta(x, y, false);
              const rad = terrain[y][x] === "fertile" ? 2 : 1;
              let openNear = 0;
              for (let dy = -rad; dy <= rad; dy++) {
                for (let dx = -rad; dx <= rad; dx++) {
                  const md = Math.abs(dx) + Math.abs(dy);
                  if (md > 0 && md <= rad && inBounds(x + dx, y + dy)) {
                    const tx = x + dx;
                    const ty = y + dy;
                    if (!grid[ty][tx] && terrain[ty][tx] !== "water" && !bloomCool.has(key(tx, ty))) {
                      if (isNearWater(tx, ty)) openNear += 1.0;
                      else if (wouldBuildBeStable(tx, ty)) openNear += 0.45;
                    }
                  }
                }
              }
              const sc = res.delta + Math.min(openNear, 4) * 0.45;
              if (openNear >= 2.0 && sc > bestPreSc) {
                bestPreSc = sc;
                bestPre = { type: "place", x, y, tool: "bloom" };
              }
            }
          }
          if (bestPre) return bestPre;
        }

        // 4F. Road-Backed Build / Citadel Setup (>= 1.75)
        const cbLow = findBestPermanentBuild(1.75, false);
        if (cbLow) return cbLow.move;

        // 4G. Proactive cleanup of remaining decay 0-1 enemy unstable tiles when manageable & surplus charges
        if (
          enemyUnstableDry.length > 0 &&
          enemyUnstableDry.length <= 7 &&
          mem.dryRoadOverwrites < 9 &&
          myTrueCharges >= 4
        ) {
          let bestClean = null;
          let bestCleanSc = -1e9;
          let bestIsDryRoad = false;
          for (const et of enemyUnstableDry) {
            const stableB = wouldBuildBeStable(et.x, et.y) && !wouldOverheatAt(et.x, et.y);
            const buildG = stableB ? evalBuildGain(et.x, et.y, true) : -99;
            const bloomG = evalBloomDelta(et.x, et.y, false).delta;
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

        // 4H. Road expansion to unlock fresh Citadel/Pier slots, then fallback Bloom
        if (myTrueCharges >= 2) {
          let bestRoad = null;
          let bestRSc = -1e9;
          for (let y = 0; y < GRID_H; y++) {
            for (let x = 0; x < GRID_W; x++) {
              if (grid[y][x]) continue;
              if (!wouldRoadBeStable(x, y)) continue;
              const rd = minNeighborReach(x, y);
              if (rd > 10) continue;
              let openAdj = 0;
              for (const [nx, ny] of neighbors(x, y)) {
                if (terrain[ny][nx] !== "water" && !grid[ny][nx]) {
                  openAdj += isNearWater(nx, ny) ? 4 : 1;
                }
              }
              if (openAdj === 0) continue;
              const sc = (terrain[y][x] === "water" ? 12 : 0) + openAdj * 2 - rd * 0.4;
              if (sc > bestRSc) {
                bestRSc = sc;
                bestRoad = { type: "place", x, y, tool: "road" };
              }
            }
          }
          if (bestRoad) return bestRoad;
        }

        const sbLow = findBestSuperBloom(1.9, true);
        if (sbLow) return sbLow.move;

        // 4I. Permanent Bloom anti-cap fallback
        if (myTrueCharges >= 5) {
          for (let y = 0; y < GRID_H; y++) {
            for (let x = 0; x < GRID_W; x++) {
              if (terrain[y][x] !== "water" && !grid[y][x]) {
                return { type: "place", x, y, tool: "bloom" };
              }
            }
          }
        }
      }
      return null;
    }

    // =========================================================================
    // PHASE 5 (SOLO MODE — NO TELEPORTERS): UPGRADED ZERO-NULL BLITZ SIPHON!
    // =========================================================================
    const waterfrontRuins = ruins.filter((r) => isNearWater(r.x, r.y));
    const dryRuins = ruins.filter((r) => !isNearWater(r.x, r.y));
    const myUnstableFarmTiles = myTiles.filter(
      (t) => !connected.has(key(t.x, t.y)) && (t.type === "build" || t.type === "road")
    );
    const cyclingPool = myUnstableFarmTiles.length + ruins.length;
    const isEndgame = myExactScore >= 110 || state.tick >= 9;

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
          if (eDist <= 1) continue;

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
                  : [[x + dx, y], [x, y + dy]];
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
              return nt && nt.ownerId === myId && !connected.has(key(nx, ny)) && nt.type === "road" && nt.decay === 1;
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

    if (waterfrontRuins.length > 0 && myTrueCharges >= 1) {
      let bestW = null;
      let bestWSc = -1e9;
      for (const r of waterfrontRuins) {
        const { x, y } = r;
        const cooled = bloomCool.has(key(x, y));
        const dormant = dormantBloomActivationBonus(x, y);
        const stableConn =
          wouldBuildBeStable(x, y) && !touchesUnstableFarm(x, y) && !wouldOverheatAt(x, y);
        const canUnstable = !touchesConnected(x, y) && !wouldMakeTwoBuilds(x, y);

        if (stableConn) {
          const base = isEndgame || cyclingPool >= 10 ? 220 : 140;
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

    if (neededToWin <= 38 && myTrueCharges >= 2) {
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

      const pp = findBestPermanentBuild(bestDelta, true);
      if (pp && pp.permVal > bestDelta) {
        bestDelta = pp.permVal;
        bestSprint = pp.move;
      }

      const bwf = findBestWaterfrontSeed(true);
      if (bwf && bwf.immediateGain > bestDelta) {
        bestDelta = bwf.immediateGain;
        bestSprint = bwf.move;
      }

      if (bestSprint) return bestSprint;
    }

    if (myTrueCharges >= 2) {
      if (state.tick <= 4 && cyclingPool < 10 && myTrueCharges >= 3) {
        const wf = findBestWaterfrontSeed(false);
        if (wf) return wf.move;
      }

      if (myTrueCharges >= 5) {
        const sb = findBestSuperBloom(3.15, false);
        const pp = findBestPermanentBuild(3.2, true);
        if (sb && (!pp || sb.totalScore >= pp.totalScore)) return sb.move;
        if (pp) return pp.move;
        const wf = findBestWaterfrontSeed(false);
        if (wf) return wf.move;
        const bridge = findSmartRiverBridge(2, 8);
        if (bridge) return bridge;
      }

      const sb = findBestSuperBloom(3.35, false);
      const pp = findBestPermanentBuild(3.2, true);
      if (sb && (!pp || sb.gain >= pp.permVal)) return sb.move;
      if (pp) return pp.move;

      if (myTrueCharges >= 3 && myPermanentPiers.length < 7 && state.tick <= 8) {
        const bridge = findSmartRiverBridge(myPermanentPiers.length < 2 ? 2 : 1, 8);
        if (bridge) return bridge;
      }

      if (myTrueCharges >= 4) {
        const bwf = findBestWaterfrontSeed(true);
        if (bwf && bwf.immediateGain >= 3.95) return bwf.move;
        const wf = findBestWaterfrontSeed(false);
        if (wf) return wf.move;
      }
    }

    if (dryRuins.length > 0 && myTrueCharges >= 1) {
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

    if (myTrueCharges >= 2) {
      if (cyclingPool < 10 && !isEndgame) {
        const wf = findBestWaterfrontSeed(false);
        if (wf) return wf.move;
      }

      const sb = findBestSuperBloom(2.7, false);
      const pp = findBestPermanentBuild(3.2, true);
      if (sb && (!pp || sb.gain >= pp.permVal)) return sb.move;
      if (pp) return pp.move;

      const bridge = findSmartRiverBridge(2, 8);
      if (bridge) return bridge;

      const wf = findBestWaterfrontSeed(false);
      if (wf) return wf.move;

      if (cyclingPool < 10 && !isEndgame) {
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
            const sc = Math.min(eDist, 10) * 3 + (nearDecay1 ? 18 : 0) + rng() * 0.05;
            if (sc > bestDrySc) {
              bestDrySc = sc;
              bestDry = { type: "place", x, y, tool: "road" };
            }
          }
        }
        if (bestDry) return bestDry;
      }

      const fb = findBestPermanentBuild(1.9, false);
      if (fb) return fb.move;
    }

    return null;
  },
};
