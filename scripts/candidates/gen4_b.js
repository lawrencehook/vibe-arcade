// Gen 4 Candidate B — "ApexChameleon v3.1":
// True-Clock Ruin-Control + Zero-FP Confirmed-Reaper Bait + 100% Star Lockdown +
// Weaponized Overheat + Reach-10 Inland/Waterfront Citadel Fortress + Same-Tick Lethal Blitz

const tracker = new WeakMap();

export default {
  name: "ApexChameleon",

  chooseMove(state, agent, rng, api) {
    const { GRID_W, GRID_H, inBounds, neighbors, key } = api;
    const { grid, terrain } = state;
    const myId = agent.id;
    const me = state.builders[myId];
    if (!me || state.phase !== "playing") return null;

    // =========================================================================
    // 0. EXACT SIM-CLOCK, SUBSTEP, SEAT-ORDER & ZERO-FP OPPONENT CLASSIFIER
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
        reapers: new Set(),
        everUnstable: new Set(),
        passives: new Set(),
        prevGridTypes: null,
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
    const firstMoverNextTick = seatIds[(state.tick + 2) % nSeats];

    // =========================================================================
    // 1. SINGLE-PASS BOARD SCAN & STRICT BEHAVIORAL CLASSIFICATION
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
          if (!t.stable) {
            mem.teleporters.add(t.ownerId);
            mem.everUnstable.add(t.ownerId);
            mem.reapers.delete(t.ownerId);
          }
          if (t.overdense && (t.heat || 0) >= 1) anyEnemyOverdense = true;
        } else {
          if (t.type === "ruins") ruins.push(t);
          else if (t.type === "star") stars.push(t);
          else if (t.type === "freetown") freeTowns.push(t);
        }
      }
    }

    // Detect Reaper-class behavior via grid diffs ONLY for rivals who have NEVER created unstable tiles
    if (mem.prevGridTypes) {
      for (let y = 0; y < GRID_H; y++) {
        for (let x = 0; x < GRID_W; x++) {
          const prev = mem.prevGridTypes[y * GRID_W + x];
          const cur = grid[y][x];
          if (
            cur &&
            cur.ownerId &&
            cur.ownerId !== myId &&
            cur.type === "bloom" &&
            !mem.everUnstable.has(cur.ownerId)
          ) {
            const adjOwn = neighbors(x, y).some(([nx, ny]) => grid[ny][nx]?.ownerId === cur.ownerId);
            if ((prev === "ruins" && !adjOwn) || prev === "unstable") {
              mem.reapers.add(cur.ownerId);
              mem.teleporters.add(cur.ownerId);
            }
          }
        }
      }
    }
    const snap = new Array(GRID_W * GRID_H);
    for (let y = 0; y < GRID_H; y++) {
      for (let x = 0; x < GRID_W; x++) {
        const t = grid[y][x];
        if (!t) snap[y * GRID_W + x] = null;
        else if (t.type === "ruins") snap[y * GRID_W + x] = "ruins";
        else if (t.ownerId && !t.stable) snap[y * GRID_W + x] = "unstable";
        else snap[y * GRID_W + x] = t.type;
      }
    }
    mem.prevGridTypes = snap;

    // Sub 0 / Sub 1 teleporter & passive detection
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

    // Ongoing behavioral classification (zero false positives on Siphons!)
    for (const [oid, tiles] of enemyTilesByOwner.entries()) {
      const b = state.builders[oid];
      if (!mem.teleporters.has(oid)) {
        if ((b?.salvaged || 0) >= 3 && tiles.length <= 8) {
          mem.teleporters.add(oid);
        } else if (tiles.length >= 2) {
          for (const t of tiles) {
            const adjOwn = neighbors(t.x, t.y).some(([nx, ny]) => grid[ny][nx]?.ownerId === oid);
            if (!adjOwn) {
              mem.teleporters.add(oid);
              break;
            }
          }
        }
      }
      if (mem.everUnstable.has(oid)) {
        mem.reapers.delete(oid);
        continue;
      }
      if (tiles.length === 1 && (b?.salvaged || 0) >= 1 && mem.teleporters.has(oid)) {
        mem.reapers.add(oid);
      }
      if (
        mem.teleporters.has(oid) &&
        !mem.reapers.has(oid) &&
        (b?.salvaged || 0) >= 1 &&
        tiles.some(
          (t) =>
            t.type === "bloom" &&
            !neighbors(t.x, t.y).some(([nx, ny]) => grid[ny][nx]?.ownerId === oid)
        )
      ) {
        mem.reapers.add(oid);
      }
    }

    const siphons = new Set([...mem.teleporters].filter((oid) => !mem.reapers.has(oid)));
    const hasReaper = mem.reapers.size > 0;
    const hasSiphon = siphons.size > 0;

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
    const siphonUnstableDry = enemyUnstableDry.filter((et) => !mem.reapers.has(et.ownerId));

    const isSiphonFrozen = (oid) => {
      if (!siphons.has(oid)) return false;
      const b = state.builders[oid];
      if (!b || (b.charges ?? 5) > 1) return false;
      if (ruins.length > 0) return false;
      if (siphonUnstableDry.length > 0) return false;
      const es = scoreByOwner.get(oid) || 0;
      return es < 120;
    };

    const allSiphonsFrozen =
      hasSiphon && [...siphons].every((sid) => isSiphonFrozen(sid));

    // =========================================================================
    // PHASE 0: MASTER TURN-1 HALL PLACEMENT
    // =========================================================================
    if (!myHall) {
      if (enemyHalls.length === 0 && !mem.waitedForHall) {
        mem.waitedForHall = true;
        return null;
      }

      const passiveHalls = enemyHalls.filter((h) => !mem.teleporters.has(h.ownerId));
      const reaperHalls = enemyHalls.filter((h) => mem.reapers.has(h.ownerId));
      const siphonHalls = enemyHalls.filter(
        (h) => mem.teleporters.has(h.ownerId) && !mem.reapers.has(h.ownerId)
      );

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
          const adjReaper = adjEnemyHalls.filter((h) => mem.reapers.has(h.ownerId));
          const adjSiphon = adjEnemyHalls.filter(
            (h) => mem.teleporters.has(h.ownerId) && !mem.reapers.has(h.ownerId)
          );

          const onRuin = cell?.type === "ruins" ? 1 : 0;
          const nearW = isNearWater(x, y) ? 1 : 0;

          let openPassable = 0;
          for (const [nx, ny] of adj) {
            if (isRoadPassable(nx, ny)) openPassable++;
          }
          const wallPenalty = openPassable <= 1 ? -750 : openPassable === 2 ? -55 : 0;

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
            linkScore = adjPassive.length * 1400 - (adjReaper.length + adjSiphon.length) * 850;
            if (adjPassive.length === 1 && adjReaper.length === 0 && adjSiphon.length === 0) {
              const ph = adjPassive[0];
              for (const sh of siphonHalls) {
                if (Math.abs(x - sh.x) === 1 && Math.abs(y - sh.y) === 1) {
                  const cx = x + sh.x - ph.x;
                  const cy = y + sh.y - ph.y;
                  if (isRoadPassable(cx, cy)) diagCornerBonus = 150;
                }
              }
              // Against a confirmed Reaper adjacent to EcoGardener, prefer the OPPOSITE side so Reaper can't easily touch our roads!
              for (const rh of reaperHalls) {
                const mdR = Math.abs(x - rh.x) + Math.abs(y - rh.y);
                if (mdR === 2 && (x === rh.x || y === rh.y)) diagCornerBonus += 70;
              }
            }
          } else if (siphonHalls.length > 0) {
            linkScore = adjSiphon.length === 1 ? 1100 : adjSiphon.length >= 2 ? 450 : 0;
            linkScore -= adjReaper.length * 800;
            if (adjSiphon.length === 1 && adjReaper.length === 0 && siphonHalls.length >= 2) {
              const hA = adjSiphon[0];
              const hB = siphonHalls.find((h) => h.ownerId !== hA.ownerId);
              if (hB && Math.abs(x - hB.x) === 1 && Math.abs(y - hB.y) === 1) {
                const cx = x + hB.x - hA.x;
                const cy = y + hB.y - hA.y;
                if (isRoadPassable(cx, cy)) diagCornerBonus = 140;
              }
            }
          } else if (reaperHalls.length === 1 && enemyHalls.length === 1) {
            linkScore = adjReaper.length * 900;
          }

          const ruinScore = -onRuin * 15;
          const distCenter = Math.abs(x - 14) + Math.abs(y - 9);

          const sc =
            linkScore +
            diagCornerBonus +
            wallPenalty +
            openPassable * 28 +
            ruinScore +
            nearW * 65 +
            Math.min(nearbyWaterfront, 12) * 13 +
            Math.min(nearbyFertile, 8) * 5 -
            distCenter * 1.4 +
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

    // Precompute Reaper stable reach so we NEVER bait where Reaper can overwrite stably!
    const reaperReachMaps = new Map();
    for (const rid of mem.reapers) {
      const rHall = enemyHallByOwner.get(rid);
      if (!rHall) continue;
      const rDist = new Map();
      const dq = [{ x: rHall.x, y: rHall.y, d: 0 }];
      rDist.set(key(rHall.x, rHall.y), 0);
      for (const t of enemyTilesByOwner.get(rid) || []) {
        if (t.isOutpost) {
          rDist.set(key(t.x, t.y), 2);
          dq.push({ x: t.x, y: t.y, d: 2 });
        }
      }
      while (dq.length > 0) {
        dq.sort((a, b) => a.d - b.d);
        const cur = dq.shift();
        if (cur.d > (rDist.get(key(cur.x, cur.y)) ?? Infinity)) continue;
        if (cur.d >= 12) continue;
        for (const [nx, ny] of neighbors(cur.x, cur.y)) {
          const nt = grid[ny][nx];
          if (!nt || nt.ownerId !== rid) continue;
          const step = nt.type === "road" || nt.type === "hall" ? 1 : 2;
          const nd = cur.d + step;
          const nk = key(nx, ny);
          if (nd < (rDist.get(nk) ?? Infinity)) {
            rDist.set(nk, nd);
            dq.push({ x: nx, y: ny, d: nd });
          }
        }
      }
      reaperReachMaps.set(rid, rDist);
    }

    const isReaperStableAt = (x, y) => {
      const lim = 6 + (bloomSafe.has(key(x, y)) ? 4 : 0);
      for (const [, rDist] of reaperReachMaps.entries()) {
        for (const [nx, ny] of neighbors(x, y)) {
          const d = rDist.get(key(nx, ny));
          if (d !== undefined && d + 2 <= lim) return true;
        }
      }
      return false;
    };

    const reaperBloomGainAt = (x, y) => {
      let maxG = 0;
      for (const rid of mem.reapers) {
        const adjB = neighbors(x, y).some(
          ([nx, ny]) =>
            grid[ny][nx]?.ownerId === rid &&
            (grid[ny][nx]?.type === "build" || grid[ny][nx]?.type === "hall")
        );
        if (adjB) maxG = Math.max(maxG, terrain[y][x] === "fertile" ? 2.5 : 2.0);
      }
      return maxG;
    };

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

    const wouldLinkUnlinkedReaper = (x, y) =>
      neighbors(x, y).some(([nx, ny]) => {
        const nt = grid[ny][nx];
        return (
          nt &&
          nt.ownerId &&
          mem.reapers.has(nt.ownerId) &&
          !linkedOwners.has(nt.ownerId) &&
          nt.stable &&
          (nt.type === "road" || nt.type === "hall")
        );
      });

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
        let waterCells = 0;

        for (const [cx, cy] of coords) {
          if (terrain[cy][cx] === "water") {
            blocked = true;
            break;
          }
          if (isNearWater(cx, cy)) waterCells++;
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
          setupBonus = Math.max(setupBonus, 1.4 + waterCells * 0.2);
        } else if (ownCount === 1) {
          setupBonus = Math.max(setupBonus, 0.55 + waterCells * 0.1);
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

    let tileScoreFloat = 0;
    let myUnsupportedBuilds = 0;
    for (const t of myTiles) {
      if (t.type === "hall") tileScoreFloat += 5;
      else if (t.type === "build") {
        if (t.citadelId) tileScoreFloat += t.bloomed ? 3 : 2.5;
        else if (t.supported) tileScoreFloat += t.bloomed ? 2.5 : 1.75;
        else {
          tileScoreFloat += 0.5;
          myUnsupportedBuilds += 1;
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

    const evalBloomDelta = (x, y) => {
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
        const fert = terrain[by][bx] === "fertile";
        delta += adjOwnBuild ? (fert ? 2.5 : 2.0) : 0.5;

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

    const canSafelyLink = (ownerId, allowReaperForLethal = false) => {
      const eScore = scoreByOwner.get(ownerId) || 0;
      if (allowReaperForLethal && myExactScore + 15.5 >= 159.5 && myExactScore + 15.5 > eScore + 15.5) {
        return true;
      }
      if (mem.reapers.has(ownerId)) return false;
      if (siphons.has(ownerId)) return isSiphonFrozen(ownerId);
      return eScore < 135;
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

    const minActiveEnemyFrontierDistTo = (tx, ty) => {
      let best = 99;
      for (const et of enemyTiles) {
        if (!et.stable) continue;
        if (isSiphonFrozen(et.ownerId)) continue;
        const d = Math.abs(et.x - tx) + Math.abs(et.y - ty);
        if (d < best) best = d;
      }
      return best;
    };

    const minReaperRoadDistTo = (tx, ty) => {
      let best = 99;
      for (const et of enemyTiles) {
        if (!mem.reapers.has(et.ownerId)) continue;
        if (!et.stable || (et.type !== "road" && et.type !== "hall")) continue;
        const d = Math.abs(et.x - tx) + Math.abs(et.y - ty);
        if (d < best) best = d;
      }
      return best;
    };

    const ownUnstableTiles = myTiles.filter((t) => !t.stable);
    const ownDecay3 = ownUnstableTiles.filter((t) => (t.decay || 0) >= 3);
    const allowSafeOwnPop =
      ownDecay3.length === 1 &&
      firstMoverNextTick === myId &&
      (!hasSiphon || allSiphonsFrozen);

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

    // 100% STRICT STAR RESERVE: ALWAYS reserve 1 charge at ticksLeft <= 2 if we don't already touch it!
    const starNeedsCancelReserve =
      Boolean(state.pendingStar) &&
      state.pendingStar.ticksLeft <= 2 &&
      minMyRoadDistTo(state.pendingStar.x, state.pendingStar.y) > 1;

    const mustKeepSalvageReserve =
      ruins.length > 0 ||
      allowSafeOwnPop ||
      (!hasReaper && siphonUnstableDry.length > 0) ||
      (hasReaper && siphonUnstableDry.some((et) => (et.decay || 0) >= 2)) ||
      anyEnemyOverdense ||
      starNeedsCancelReserve;
    const minSpendCharges = mustKeepSalvageReserve ? 2 : 1;

    // =========================================================================
    // PHASE 1: EXACT FULL-SPECTRUM LETHAL SOLVER (neededToWin <= 24)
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
        const bloomRes = evalBloomDelta(x, y);
        if (bloomRes.delta >= neededToWin && bloomRes.delta > bestLethalGain) {
          bestLethalGain = bloomRes.delta;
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

            const ownRoadPenalty = cell?.ownerId === myId && cell.type === "road" ? 0.5 : 0;
            const gb = evalBuildGain(x, y, false) - ownRoadPenalty;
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
    // PHASE 1.1: TURN-ORDER-SYNCHRONIZED ZERO-LEAK 0-CHARGE SELF-DEMOLISH
    // =========================================================================
    if (ownDecay3.length > 0) {
      const allowedPop = allowSafeOwnPop && myTrueCharges >= 1 ? 1 : 0;
      const mustDemolish = ownDecay3.length - allowedPop;
      if (mustDemolish > 0 && mustDemolish >= 3 - curSub) {
        return { type: "place", x: ownDecay3[0].x, y: ownDecay3[0].y, tool: "demolish" };
      }
    }

    // =========================================================================
    // PHASE 1.2: EMERGENCY SELF-OVERHEAT COOLING (NEVER SUFFER -3 OVERHEAT!)
    // =========================================================================
    if (myTrueCharges >= 1) {
      const hotOwn = myTiles.find((t) => t.overdense && (t.heat || 0) >= 1);
      if (hotOwn) {
        let bestCool = null;
        let bestCoolSc = -1e9;
        for (const [nx, ny] of neighbors(hotOwn.x, hotOwn.y)) {
          if (!canPlaceAt(nx, ny, "bloom")) continue;
          const sc = evalBloomDelta(nx, ny).delta + (terrain[ny][nx] === "fertile" ? 1 : 0);
          if (sc > bestCoolSc) {
            bestCoolSc = sc;
            bestCool = { type: "place", x: nx, y: ny, tool: "bloom" };
          }
        }
        if (bestCool) return bestCool;
      }
    }

    // =========================================================================
    // PHASE 1.3: ANTI-WALL-IN EMERGENCY ESCAPE HATCH (connected.size <= 8)
    // =========================================================================
    if (connected.size <= 8 && myTrueCharges >= 2) {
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
          const linkPen = tool === "road" && wouldLinkUnlinkedReaper(ex, ey) ? -45 : 0;
          const sc =
            onwardOpen * 30 +
            onwardWaterfront * 18 +
            (isW ? 25 : 0) +
            (useBuild ? 15 : 0) +
            (grid[ey][ex]?.type === "ruins" ? 20 : 0) +
            linkPen;
          if (sc > bestEscSc) {
            bestEscSc = sc;
            bestEsc = { type: "place", x: ex, y: ey, tool };
          }
        }
        if (bestEsc) return bestEsc;
      }
    }

    // =========================================================================
    // PHASE 2: 0-CHARGE RUIN CONTROL + CONFIRMED-REAPER CHARGE-DRAIN BAIT!
    // =========================================================================
    if (ruins.length > 0 && myTrueCharges >= 1) {
      let bestEx = null;
      let bestExSc = -1e9;

      for (const r of ruins) {
        const { x, y } = r;
        const nearW = isNearWater(x, y);
        const stableBuild = wouldBuildBeStable(x, y) && !wouldOverheatAt(x, y);
        const buildG = stableBuild ? 3.0 + evalBuildGain(x, y, true) : -99;
        const bloomRes = evalBloomDelta(x, y);
        const bloomG = bloomRes.delta;
        const multiRuin = bloomRes.newBloomsCount;

        if (stableBuild && (nearW || buildG >= 5.5)) {
          const sc = 300 + buildG * 20 + (nearW ? 40 : 0);
          if (sc > bestExSc) {
            bestExSc = sc;
            bestEx = { type: "place", x, y, tool: "build" };
          }
          continue;
        }
        if (bloomG >= 5.2 && multiRuin === 1) {
          const sc = 260 + bloomG * 20;
          if (sc > bestExSc) {
            bestExSc = sc;
            bestEx = { type: "place", x, y, tool: "bloom" };
          }
          continue;
        }

        const safeForBait =
          hasReaper &&
          !touchesConnected(x, y) &&
          !isReaperStableAt(x, y) &&
          reaperBloomGainAt(x, y) < 1.5 &&
          ownUnstableTiles.length < 5;

        if (safeForBait) {
          let baitTool = "road";
          let baitBonus = 25;
          if (nearW && !wouldMakeTwoBuilds(x, y) && (!hasSiphon || allSiphonsFrozen)) {
            baitTool = "build";
            baitBonus = 48;
          } else if (!nearW && myUnsupportedBuilds < 2 && !wouldMakeTwoBuilds(x, y)) {
            baitTool = "build";
            baitBonus = 40;
          }
          const sc = 200 + baitBonus + (minEnemyDist(x, y) <= 2 ? 15 : 0);
          if (sc > bestExSc) {
            bestExSc = sc;
            bestEx = { type: "place", x, y, tool: baitTool };
          }
          continue;
        }

        let tool = "bloom";
        let sc = 120 + bloomG * 15 + (hasSiphon && !hasReaper ? (multiRuin - 1) * 80 : 0) + (nearW ? 25 : 0);
        if (stableBuild && multiRuin === 1 && buildG > bloomG + 0.5) {
          tool = "build";
          sc = 120 + buildG * 15 + 20;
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
          let badReaperLink = false;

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
              !linkedOwners.has(tt.ownerId)
            ) {
              if (canSafelyLink(tt.ownerId, false)) {
                val += 15 + (state.tick < 10 ? 7 : 3);
                hasBigTarget = true;
              } else if (mem.reapers.has(tt.ownerId)) {
                badReaperLink = true;
              }
            }
          }
          if (hasBigTarget && !badReaperLink && val > bestVal) {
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
    // PHASE 2.6: 100% STRICT LAST-SUBSTEP PENDING-STAR LOCKDOWN (ZERO STARS FOR REAPER!)
    // =========================================================================
    if (state.pendingStar && state.pendingStar.ticksLeft <= 1 && myTrueCharges >= 1) {
      const { x: sx, y: sy } = state.pendingStar;
      const cell = grid[sy][sx];
      if (!cell || !cell.ownerId) {
        const ourD = minMyRoadDistTo(sx, sy);
        const enemyD = minActiveEnemyFrontierDistTo(sx, sy);
        const reaperD = minReaperRoadDistTo(sx, sy);
        // Let Reaper burn its charge on sub 0/1 if far, then UNCONDITIONALLY cancel on curSub === 2!
        const waitForReaperToPay = hasReaper && curSub < 2 && reaperD > 2;
        const shouldCancel =
          !waitForReaperToPay &&
          canPlaceAt(sx, sy, "bloom") &&
          ((ourD > 1 && enemyD <= 18) ||
            (ourD === 1 && reaperD === 1 && firstMoverNextTick !== myId));

        if (shouldCancel) {
          return { type: "place", x: sx, y: sy, tool: "bloom" };
        }
      }
    }

    // =========================================================================
    // PHASE 2.7: WEAPONIZED ENEMY OVERHEAT (UNSTOPPABLE STABLE CITADEL KILLER!)
    // =========================================================================
    if (myTrueCharges >= minSpendCharges) {
      let bestHeatStrike = null;
      let bestHeatSc = 0;

      for (const et of enemyTiles) {
        if (et.type !== "build") continue;
        if (isSiphonFrozen(et.ownerId)) continue;
        if (isNearWater(et.x, et.y) || bloomCool.has(key(et.x, et.y))) continue;
        const adjBuilds = neighbors(et.x, et.y).filter(
          ([nx, ny]) => grid[ny][nx]?.type === "build" || grid[ny][nx]?.type === "hall"
        ).length;
        if (adjBuilds !== 2) continue;

        const isReaperTile = mem.reapers.has(et.ownerId);
        const isCitadel = Boolean(et.citadelId);
        if (!isReaperTile && !isCitadel && (scoreByOwner.get(et.ownerId) || 0) < 90) continue;

        for (const [nx, ny] of neighbors(et.x, et.y)) {
          if (terrain[ny][nx] === "water" || !canPlaceAt(nx, ny, "build")) continue;
          if (grid[ny][nx]?.ownerId === myId) continue;
          const stableForUs = wouldBuildBeStable(nx, ny);
          const nearW = isNearWater(nx, ny);
          if (!stableForUs && !nearW) continue;
          if (wouldOverheatAt(nx, ny)) continue;
          if (!stableForUs && wouldMakeTwoBuilds(nx, ny)) continue;

          const myGain = evalBuildGain(nx, ny, false);
          const enemyDmg = (isCitadel ? 7.5 : 4.5) + (isReaperTile ? 2.5 : 0);
          const sc = (stableForUs ? 20 : 6) + myGain + enemyDmg;
          if (sc > bestHeatSc && (stableForUs || myGain >= 3.25)) {
            bestHeatSc = sc;
            bestHeatStrike = { type: "place", x: nx, y: ny, tool: "build" };
          }
        }
      }
      if (bestHeatStrike) return bestHeatStrike;
    }

    // =========================================================================
    // PHASE 2.8: SMART ANTI-SIPHON FREEZE-LOCK (DELEGATED WHEN REAPER PRESENT!)
    // =========================================================================
    if (enemyUnstableDry.length > 0 && myTrueCharges >= 1) {
      if (!hasReaper) {
        const manageable = enemyUnstableDry.length <= 7 && mem.dryRoadOverwrites < 9;
        if (manageable) {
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
            let bestUrg = null;
            let bestUrgSc = -1e9;
            let isDryRoad = false;
            for (const et of urgent) {
              const { x, y } = et;
              const popsNow = willPopThisTick(et);
              if (!popsNow && myTrueCharges < 2) continue;
              const nearW = isNearWater(x, y);
              const stableB = wouldBuildBeStable(x, y) && !wouldOverheatAt(x, y);
              const buildG = stableB ? evalBuildGain(x, y, true) : -99;
              const bloomG = evalBloomDelta(x, y).delta;
              const enemyLoss = et.type === "build" ? (et.isPier ? (et.bloomed ? 4.0 : 3.25) : 1.5) : 0.5;
              const useBuild = stableB && (nearW || buildG >= bloomG + 0.5);
              const sc =
                (popsNow ? 500 : 200) +
                (et.decay || 0) * 45 +
                ((useBuild ? buildG : bloomG) + enemyLoss) * 12 +
                (nearW ? 15 : 0);
              if (sc > bestUrgSc) {
                bestUrgSc = sc;
                bestUrg = { type: "place", x, y, tool: useBuild ? "build" : "bloom" };
                isDryRoad = et.type === "road" && !useBuild && bloomG < 2.0;
              }
            }
            if (bestUrg) {
              if (isDryRoad) mem.dryRoadOverwrites += 1;
              return bestUrg;
            }
          }
        }
      } else {
        const poppingNow = enemyUnstableDry.filter((et) => willPopThisTick(et));
        if (poppingNow.length > 0 && (curSub === 2 || poppingNow.length >= 3 - curSub)) {
          let bestPop = null;
          let bestPopSc = -1e9;
          for (const et of poppingNow) {
            const stableB = wouldBuildBeStable(et.x, et.y) && !wouldOverheatAt(et.x, et.y);
            const buildG = stableB ? evalBuildGain(et.x, et.y, true) : -99;
            const bloomG = evalBloomDelta(et.x, et.y).delta;
            const useBuild = stableB && buildG >= bloomG;
            const sc = (useBuild ? buildG : bloomG) + (et.type === "build" ? 4 : 0);
            if (sc > bestPopSc) {
              bestPopSc = sc;
              bestPop = { type: "place", x: et.x, y: et.y, tool: useBuild ? "build" : "bloom" };
            }
          }
          if (bestPop) return bestPop;
        }
      }

      if (myTrueCharges >= 2) {
        let bestStrike = null;
        let bestStrikeSc = hasReaper ? 6.5 : 5.5;
        for (const et of enemyUnstableDry) {
          if (et.type !== "build") continue;
          const { x, y } = et;
          const nearW = isNearWater(x, y);
          const stableB = wouldBuildBeStable(x, y) && !wouldOverheatAt(x, y);
          const buildG = stableB ? evalBuildGain(x, y, true) : -99;
          const bloomG = evalBloomDelta(x, y).delta;
          const enemyLoss = et.isPier ? (et.bloomed ? 4.0 : 3.25) : 1.75;
          const isReaperTile = mem.reapers.has(et.ownerId);

          if (stableB && (nearW || buildG >= 2.75)) {
            const sc = buildG + enemyLoss + 2.5 + (isReaperTile ? 3.0 : 0);
            if (sc > bestStrikeSc) {
              bestStrikeSc = sc;
              bestStrike = { type: "place", x, y, tool: "build" };
            }
          }
          if (!hasReaper || isReaperTile || bloomG >= 3.25) {
            const sc = bloomG + enemyLoss + (isReaperTile ? 2.5 : 0);
            if (sc > bestStrikeSc && (bloomG >= 2.5 || isReaperTile)) {
              bestStrikeSc = sc;
              bestStrike = { type: "place", x, y, tool: "bloom" };
            }
          }
        }
        if (bestStrike) return bestStrike;
      }
    }

    // =========================================================================
    // PHASE 3: MULTI-STEP ROAD TO STAR / FREETOWN / SAFE OR FROZEN TRADE LINK
    // =========================================================================
    const estActionsLeft = Math.max(1, Math.ceil(neededToWin / 3.9));
    const maxRoadSteps = Math.min(10, Math.max(1, estActionsLeft - 1));
    if (myTrueCharges >= minSpendCharges && maxRoadSteps >= 2 && neededToWin > 12) {
      const goals = new Map();
      for (const s of stars) goals.set(key(s.x, s.y), { val: 25.0, maxSteps: Math.min(10, maxRoadSteps) });

      if (!hasReaper && state.pendingStar && state.pendingStar.ticksLeft <= 3) {
        const ourD = minMyRoadDistTo(state.pendingStar.x, state.pendingStar.y);
        const enemyD = minActiveEnemyFrontierDistTo(state.pendingStar.x, state.pendingStar.y);
        if (ourD <= enemyD) {
          goals.set(key(state.pendingStar.x, state.pendingStar.y), {
            val: 24.0,
            maxSteps: Math.min(7, maxRoadSteps),
          });
        }
      }
      for (const ft of freeTowns) {
        if (ft.prevOwnerId !== myId) {
          goals.set(key(ft.x, ft.y), { val: 18.0, maxSteps: Math.min(7, maxRoadSteps) });
        }
      }
      const tradeVal = state.tick < 12 ? 29.0 : state.tick < 22 ? 23.0 : 17.5;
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
        let bestRatio = 2.65;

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
            if (wouldLinkUnlinkedReaper(nx, ny)) continue;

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
    // SHARED PERMANENT ECONOMY HELPERS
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
          if (wouldOverheatAt(x, y)) continue;

          const myGain = evalBuildGain(x, y, true);
          if (myGain < minGain) continue;

          let hijackBonus = 0;
          if (cell && cell.ownerId && cell.ownerId !== myId && !cell.stable) {
            hijackBonus = cell.type === "build" ? (cell.bloomed ? 4.5 : 3.5) : 1.0;
          }

          let fertileAdj = 0;
          for (const [nx, ny] of neighbors(x, y)) {
            if (terrain[ny][nx] === "fertile" && !grid[ny][nx]) fertileAdj = 0.28;
          }

          const reachBonus = (10 - minNeighborReach(x, y)) * 0.03;
          const sc = myGain + hijackBonus + fertileAdj + reachBonus;
          if (sc > bestSc) {
            bestSc = sc;
            best = {
              move: { type: "place", x, y, tool: "build" },
              permVal: evalBuildGain(x, y, false),
              totalScore: sc,
            };
          }
        }
      }
      return best;
    };

    const findBestSuperBloom = (minGain) => {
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

          const adj = neighbors(x, y);
          const adjActiveOwnB = adj.filter(
            ([nx, ny]) =>
              grid[ny][nx]?.ownerId === myId &&
              (grid[ny][nx]?.type === "build" || grid[ny][nx]?.type === "hall")
          ).length;
          if (adjActiveOwnB === 0) continue;

          const res = evalBloomDelta(x, y);

          const citHere = wouldBuildBeStable(x, y) ? citadelBonusAt(x, y).complete : 0;
          const citPenalty = citHere >= 1.5 ? 2.5 : 0;

          let futureBonus = 0;
          const fert = terrain[y][x] === "fertile";
          const rad = fert ? 2 : 1;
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
                  futureBonus += 0.32;
                }
              }
            }
          }

          const permBonus = res.permCooled * 0.22;
          const sc = res.delta + hijackBonus + permBonus + Math.min(futureBonus, 1.4) - citPenalty;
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

    const findBestGlobalWaterfrontBlitz = (minGain = 3.2, avoidReaperStable = false) => {
      let best = null;
      let bestGain = minGain;
      for (let y = 0; y < GRID_H; y++) {
        for (let x = 0; x < GRID_W; x++) {
          if (terrain[y][x] === "water" || grid[y][x]) continue;
          if (!isNearWater(x, y)) continue;
          if (touchesConnected(x, y)) continue;
          if (wouldMakeTwoBuilds(x, y)) continue;
          if (avoidReaperStable && isReaperStableAt(x, y)) continue;
          const g = (bloomCool.has(key(x, y)) ? 4.0 : 3.25) + dormantBloomActivationBonus(x, y);
          if (g > bestGain) {
            bestGain = g;
            best = { move: { type: "place", x, y, tool: "build" }, gain: g };
          }
        }
      }
      return best;
    };

    // Exact multi-step greedy burst estimator for Endgame Blitz
    const estimateTopBlitzGain = (maxMoves, avoidReaperStable) => {
      if (maxMoves <= 0) return 0;
      const cands = [];
      for (let y = 0; y < GRID_H; y++) {
        for (let x = 0; x < GRID_W; x++) {
          if (terrain[y][x] === "water" || grid[y][x]) continue;
          if (wouldBuildBeStable(x, y) && !wouldOverheatAt(x, y)) {
            const g = evalBuildGain(x, y, false);
            if (g >= 2.0) cands.push({ x, y, g, perm: true });
          } else if (
            isNearWater(x, y) &&
            !touchesConnected(x, y) &&
            !wouldMakeTwoBuilds(x, y) &&
            (!avoidReaperStable || !isReaperStableAt(x, y))
          ) {
            const g = (bloomCool.has(key(x, y)) ? 4.0 : 3.25) + dormantBloomActivationBonus(x, y);
            if (g >= 3.2) cands.push({ x, y, g, perm: false });
          }
        }
      }
      cands.sort((a, b) => b.g - a.g);
      const picked = [];
      let sum = 0;
      for (const c of cands) {
        if (picked.length >= maxMoves) break;
        if (!c.perm && picked.some((p) => !p.perm && Math.abs(p.x - c.x) + Math.abs(p.y - c.y) === 1)) {
          continue;
        }
        picked.push(c);
        sum += c.g;
      }
      return sum;
    };

    // Reach-10-Unlocking Bloom: unlocks BOTH riverfront piers AND inland road-backed builds at rd=5..8!
    const findReachUnlockingBloom = (inlandMode = false) => {
      let best = null;
      let bestSc = inlandMode ? 1.8 : 2.4;
      for (let y = 0; y < GRID_H; y++) {
        for (let x = 0; x < GRID_W; x++) {
          if (terrain[y][x] === "water" || grid[y][x]) continue;
          const fert = terrain[y][x] === "fertile";
          const reachR = fert ? 3 : 2;
          let unlockedPiers = 0;
          let unlockedBuilds = 0;
          for (let dy = -reachR; dy <= reachR; dy++) {
            for (let dx = -reachR; dx <= reachR; dx++) {
              const md = Math.abs(dx) + Math.abs(dy);
              if (md === 0 || md > reachR) continue;
              const tx = x + dx;
              const ty = y + dy;
              if (!inBounds(tx, ty) || terrain[ty][tx] === "water" || grid[ty][tx]) continue;
              if (bloomSafe.has(key(tx, ty))) continue;
              const nrd = minNeighborReach(tx, ty);
              if (nrd >= 5 && nrd <= 8) {
                if (isNearWater(tx, ty)) unlockedPiers++;
                else unlockedBuilds++;
              }
            }
          }
          const qualifies = inlandMode
            ? unlockedPiers >= 1 || unlockedBuilds >= 3
            : unlockedPiers >= 2 || (unlockedPiers >= 1 && unlockedBuilds >= 2);
          if (qualifies) {
            const res = evalBloomDelta(x, y);
            const sc = res.delta + unlockedPiers * 1.45 + unlockedBuilds * 0.45 + (fert ? 0.6 : 0);
            if (sc > bestSc) {
              bestSc = sc;
              best = { type: "place", x, y, tool: "bloom" };
            }
          }
        }
      }
      return best;
    };

    const findSmartRiverBridge = (maxSteps = 4, maxBaseReach = 15, allowBloomSafeHorizon = false) => {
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
          if (wouldLinkUnlinkedReaper(nx, ny)) continue;
          visited.add(nk);

          const nextSteps = steps + 1;
          const nextRd = rd + 1;
          const first = s1 || [nx, ny];
          const isWater = terrain[ny][nx] === "water";
          const nextWB = waterBonus + (isWater ? 2.4 : 0.4);

          let unlockedPiers = 0;
          let unlockedBloomed = 0;
          for (const [px, py] of neighbors(nx, ny)) {
            if (terrain[py][px] === "water" || grid[py][px]) continue;
            if (!isNearWater(px, py)) continue;
            if (wouldBuildBeStable(px, py)) continue;
            const lim =
              6 + (bloomSafe.has(key(px, py)) || allowBloomSafeHorizon ? 4 : 0);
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
              nextWB * 1.25 +
              unlockedPiers * 2.6 +
              unlockedBloomed * 0.9 +
              Math.min(bankCluster, 6) * 0.65 -
              nextSteps * 2.2 +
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
    // PHASE 4: ZERO-THROW SAME-TICK LETHAL BLITZ (NO EARLY LEAKS, NO STALLS!)
    // =========================================================================
    {
      const maxReaperCharges = hasReaper
        ? Math.max(...[...mem.reapers].map((rid) => getTrueCharges(state.builders[rid])))
        : 0;
      const ticksToPulse = 6 - (state.tick % 6);

      // Against Reaper: ONLY commit unstable global blitz when we can finish in <= 1.0–1.5 ticks
      // so Reaper NEVER overwrites our unstable tiles before we cross 160!
      const safeBurstCharges = hasReaper
        ? myTrueCharges + (maxReaperCharges <= 2 ? 1 : 0)
        : myTrueCharges + Math.floor(4500 / Math.max(1050, me.rechargeMs));
      const pulseInBurst =
        linkedOwners.size > 0 && ticksToPulse <= (hasReaper ? 1 : 3) ? linkedOwners.size * 3 : 0;

      const exactBurstSum = estimateTopBlitzGain(safeBurstCharges, hasReaper) + pulseInBurst;

      if (
        (!hasSiphon || allSiphonsFrozen) &&
        myTrueCharges >= (starNeedsCancelReserve || anyEnemyOverdense ? 2 : 1) &&
        neededToWin <= exactBurstSum
      ) {
        let bestMove = null;
        let bestVal = 0;

        const topSB = findBestSuperBloom(1.8);
        const topPB = findBestPermanentBuild(1.75, false);
        const topBlitz = findBestGlobalWaterfrontBlitz(3.2, hasReaper);

        if (topSB && topSB.gain > bestVal) {
          bestVal = topSB.gain;
          bestMove = topSB.move;
        }
        if (topPB && topPB.permVal > bestVal) {
          bestVal = topPB.permVal;
          bestMove = topPB.move;
        }
        if (topBlitz && topBlitz.gain > bestVal) {
          bestVal = topBlitz.gain;
          bestMove = topBlitz.move;
        }
        if (bestMove) return bestMove;
      }
    }

    // =========================================================================
    // PHASE 5: SUPERIOR PERMANENT FORTRESS (PIERS + BRIDGES + REACH-10 + CITADELS)
    // =========================================================================
    if (myTrueCharges >= minSpendCharges) {
      const myPermanentPiers = myTiles.filter(
        (t) => t.stable && t.type === "build" && isNearWater(t.x, t.y)
      );

      // 5A. Permanent Pier / 2x2 Citadel Completion (>= 3.2) vs High-Yield Super-Bloom (>= 3.5)
      const sb = findBestSuperBloom(3.5);
      const pp = findBestPermanentBuild(3.2, false);
      if (pp && (!sb || pp.permVal >= sb.gain)) return pp.move;
      if (sb) return sb.move;

      // 5B. Smart Water-Bridge Highway (unlocks fresh +4.0 permanent piers!)
      const bridgeDepth = myPermanentPiers.length < 3 ? 6 : 3;
      const bridge = findSmartRiverBridge(bridgeDepth, 16, false);
      if (bridge) return bridge;

      // 5B2. Reach-10 River Unlocking Bloom
      const unlockBloom = findReachUnlockingBloom(false);
      if (unlockBloom) return unlockBloom;

      // 5B3. Long-range river quest when Hall spawned far from river (< 2 piers so far)
      if (myPermanentPiers.length < 2) {
        const longBridge = findSmartRiverBridge(8, 12, true);
        if (longBridge) return longBridge;
      }

      // 5C. Bloomed Road-Backed Build / 2x2 Citadel Setup (>= 2.35) vs Mid Super-Bloom (>= 2.95)
      const cbMid = findBestPermanentBuild(2.35, false);
      const sbMid = findBestSuperBloom(2.95);
      if (cbMid && (!sbMid || cbMid.permVal + 0.4 >= sbMid.gain)) return cbMid.move;
      if (sbMid) return sbMid.move;

      // 5D. Water-Walking Road (+2.0 perm!) along the river (avoiding unlinked Reaper!)
      {
        let bestWaterRoad = null;
        let bestWrSc = -1e9;
        for (let y = 0; y < GRID_H; y++) {
          for (let x = 0; x < GRID_W; x++) {
            if (terrain[y][x] !== "water" || grid[y][x]) continue;
            if (!wouldRoadBeStable(x, y)) continue;
            if (wouldLinkUnlinkedReaper(x, y)) continue;
            const rd = minNeighborReach(x, y);
            if (rd > 15) continue;
            let bankOpen = 0;
            for (const [nx, ny] of neighbors(x, y)) {
              if (terrain[ny][nx] !== "water" && !grid[ny][nx]) bankOpen++;
            }
            const sc = bankOpen * 5.5 - Math.abs(y - 9) * 0.3 - rd * 0.2;
            if (sc > bestWrSc) {
              bestWrSc = sc;
              bestWaterRoad = { type: "place", x, y, tool: "road" };
            }
          }
        }
        if (bestWaterRoad) return bestWaterRoad;
      }

      // 5E. Strategic Fertile/Pier-Cooling Pre-Bloom (preserving 2x2 Citadel completion corners!)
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
            const res = evalBloomDelta(x, y);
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
            const sc = res.delta + Math.min(openNear, 4) * 0.48;
            if (openNear >= 2.0 && sc > bestPreSc) {
              bestPreSc = sc;
              bestPre = { type: "place", x, y, tool: "bloom" };
            }
          }
        }
        if (bestPre) return bestPre;
      }

      // 5F. Road-Backed Build / Citadel Setup (>= 1.65)
      const cbLow = findBestPermanentBuild(1.65, false);
      if (cbLow) return cbLow.move;

      // 5F2. Inland Reach-10 Unlocking Bloom (when stuck inland at rd=5..8!)
      const inlandUnlock = findReachUnlockingBloom(true);
      if (inlandUnlock) return inlandUnlock;

      // 5G. Proactive cleanup of Siphon decay 0-1 unstable tiles ONLY when NO Reaper present
      if (
        !hasReaper &&
        enemyUnstableDry.length > 0 &&
        enemyUnstableDry.length <= 7 &&
        mem.dryRoadOverwrites < 9 &&
        myTrueCharges >= 4
      ) {
        let bestClean = null;
        let bestCleanSc = -1e9;
        let isDryRoad = false;
        for (const et of enemyUnstableDry) {
          const stableB = wouldBuildBeStable(et.x, et.y) && !wouldOverheatAt(et.x, et.y);
          const buildG = stableB ? evalBuildGain(et.x, et.y, true) : -99;
          const bloomG = evalBloomDelta(et.x, et.y).delta;
          const useBuild = stableB && buildG >= bloomG;
          const sc = (et.decay || 0) * 10 + (useBuild ? buildG : bloomG) + (et.type === "build" ? 5 : 0);
          if (sc > bestCleanSc) {
            bestCleanSc = sc;
            bestClean = { type: "place", x: et.x, y: et.y, tool: useBuild ? "build" : "bloom" };
            isDryRoad = et.type === "road" && !useBuild && bloomG < 2.0;
          }
        }
        if (bestClean) {
          if (isDryRoad) mem.dryRoadOverwrites += 1;
          return bestClean;
        }
      }

      // 5H. Road expansion to unlock fresh Citadel/Pier slots (up to rd <= 16 when needed!)
      if (myTrueCharges >= 2) {
        let bestRoad = null;
        let bestRSc = -1e9;
        for (let y = 0; y < GRID_H; y++) {
          for (let x = 0; x < GRID_W; x++) {
            if (grid[y][x]) continue;
            if (!wouldRoadBeStable(x, y)) continue;
            if (wouldLinkUnlinkedReaper(x, y)) continue;
            const rd = minNeighborReach(x, y);
            if (rd > 15) continue;
            let openAdj = 0;
            for (const [nx, ny] of neighbors(x, y)) {
              if (terrain[ny][nx] !== "water" && !grid[ny][nx]) {
                openAdj += isNearWater(nx, ny) ? 4 : 1;
              }
            }
            if (openAdj === 0) continue;
            const sc = (terrain[y][x] === "water" ? 14 : 0) + openAdj * 2 - rd * 0.55;
            if (sc > bestRSc) {
              bestRSc = sc;
              bestRoad = { type: "place", x, y, tool: "road" };
            }
          }
        }
        if (bestRoad) return bestRoad;
      }

      const sbLow = findBestSuperBloom(1.9);
      if (sbLow) return sbLow.move;

      // 5I. Zero-Stall Fallback (NEVER sit idle at ch4! Always invest in best Bloom/Build!)
      if (myTrueCharges >= (neededToWin <= 14 ? 1 : 3)) {
        let bestFb = null;
        let bestFbSc = -1e9;
        for (let y = 0; y < GRID_H; y++) {
          for (let x = 0; x < GRID_W; x++) {
            if (terrain[y][x] !== "water" && !grid[y][x]) {
              const sc = evalBloomDelta(x, y).delta + (terrain[y][x] === "fertile" ? 0.4 : 0);
              if (sc > bestFbSc) {
                bestFbSc = sc;
                bestFb = { type: "place", x, y, tool: "bloom" };
              }
            }
          }
        }
        if (bestFb) return bestFb;
      }
    }

    return null;
  },
};
