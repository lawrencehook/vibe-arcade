// Gen 1 Candidate C — Pathological Exploit Hunter: "RuinSiphon" (Final)
// Pathological Exploits Discovered & Weaponized in server/games/sprawl.js:
// 1. Zero-Adjacency Teleportation (applyPlaceAction L1110-1247): no frontier/adjacency check exists;
//    any legal tile on the 28x18 board can be targeted globally.
// 2. Infinite Zero-Charge Ruins Salvage Loop (L1177-1187 + L766-783): salvaging ruins awards +3 permanent
//    points at 0 charge cost; any disconnected road or single non-adjacent build decays back into ruins
//    every 4 ticks (DECAY_TICKS_TO_EVENT=4), saturating all 3 sub-steps/tick (+9 perm pts/tick, 0 charges!).
// 3. Unstable Waterfront Pier Scoring (L371-392 + L586-601): recomputeWorld awards isPier (+1.5) and
//    supported (+1.75 / +2.5 bloomed) WITHOUT checking t.stable! Checkerboard disconnected waterfront builds
//    score +3.25..+4.0 temporary pts, cause 0 gridlock, cannot overheat, and regenerate into ruins every 4t!
// 4. B-L-B River-Bank Super-Bloom Engine (L432 + L735): permanent Blooms (always stable=true anywhere on
//    the map!) placed in checkerboard gaps between disconnected waterfront builds NEVER merge collapse
//    components (collapse BFS skips stable tiles) and NEVER stabilize the builds, adding +3.5..+4.75 perm pts!
// 5. Instant Turn-1 Trade Link (L1135-1156 + L536-548): no minimum spacing between Town Halls -> spawn
//    orthogonally adjacent to an Enemy Hall (facing Enemy 2) for +20 pts on Move 1 (0 charges), -180ms
//    recharge speed, and +3 trade pulse every 6 ticks! (Waits 1 sub-step if moving first before enemy Halls.)
// 6. Charge-Cap Avoidance & Charge-Floor Guard (L83 + L1169): spend 1 charge on Tick 1 to start regen
//    immediately; keep >= 1 charge in reserve on non-lethal non-salvage moves because L1169 checks
//    charges >= 1 even when salvage skips deducting cost.
// 7. 3-Tick Decay Cascade Pull (L735): collapse BFS pulls adjacent unstable tiles with decay >= 3 into a
//    decay=4 collapse -> seeding adjacent to decay=1 disconnected roads produces ruins 1 tick early!
// 8. PendingStar Pre-building & Rival Star Cancellation (L917): if pendingStar.ticksLeft === 1 and an
//    opponent is poised to harvest it, teleport an owned tile onto pendingStar to cancel the +20 star!
// 9. Unstable Enemy Tile Hijack (L1180-1182): any enemy tile with !stable can be overwritten for 1 charge,
//    yielding a +6.5..+8.0 point swing against rival unstable waterfront tiles in mirror matches!

const waitedForHall = new WeakMap();

export default {
  name: "RuinSiphon",

  chooseMove(state, agent, rng, api) {
    const { GRID_W, GRID_H, inBounds, neighbors, key } = api;
    const { grid, terrain } = state;
    const myId = agent.id;
    const me = state.builders[myId];
    if (!me || state.phase !== "playing") return null;

    // Scan board once
    let myHall = null;
    const myTiles = [];
    const enemyHalls = [];
    const enemyTiles = [];
    const ruins = [];
    const stars = [];
    const freeTowns = [];
    const bloomCool = new Set();

    for (let y = 0; y < GRID_H; y++) {
      for (let x = 0; x < GRID_W; x++) {
        const t = grid[y][x];
        if (!t) continue;
        if (t.type === "bloom") {
          const r = terrain[y][x] === "fertile" ? 2 : 1;
          for (let dy = -r; dy <= r; dy++) {
            for (let dx = -r; dx <= r; dx++) {
              if (Math.abs(dx) + Math.abs(dy) <= r && inBounds(x + dx, y + dy)) {
                bloomCool.add(key(x + dx, y + dy));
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

    // =========================================================================
    // PHASE 0: TURN-1 INSTANT TRADE LINK HALL PLACEMENT (FACING 2ND ENEMY HALL)
    // =========================================================================
    if (!myHall) {
      if (enemyHalls.length === 0 && !waitedForHall.get(state)) {
        waitedForHall.set(state, true);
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
          const adjEnemyHalls = adj.filter(
            ([nx, ny]) => grid[ny][nx]?.type === "hall" && grid[ny][nx]?.ownerId !== myId
          ).length;

          const onRuin = cell?.type === "ruins" ? 1 : 0;
          const adjRuins = adj.filter(([nx, ny]) => grid[ny][nx]?.type === "ruins").length;
          const nearW = isNearWater(x, y) ? 1 : 0;

          let minOtherHallDist = 20;
          for (const eh of enemyHalls) {
            const d = Math.abs(eh.x - x) + Math.abs(eh.y - y);
            if (d > 1 && d < minOtherHallDist) minOtherHallDist = d;
          }

          const sc =
            adjEnemyHalls * 1000 -
            onRuin * 220 -
            adjRuins * 65 -
            minOtherHallDist * 6 +
            nearW * 8 +
            (terrain[y][x] === "fertile" ? 2 : 0) +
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
    // COMPUTE OUR CONNECTED COMPONENT (never accidentally connect farm tiles to Hall!)
    // =========================================================================
    const connected = new Set();
    const cq = [[myHall.x, myHall.y]];
    connected.add(key(myHall.x, myHall.y));
    for (const t of myTiles) {
      if (t.isOutpost && !connected.has(key(t.x, t.y))) {
        connected.add(key(t.x, t.y));
        cq.push([t.x, t.y]);
      }
    }
    while (cq.length > 0) {
      const [cx, cy] = cq.shift();
      for (const [nx, ny] of neighbors(cx, cy)) {
        const nk = key(nx, ny);
        if (connected.has(nk)) continue;
        const nt = grid[ny][nx];
        if (nt && nt.ownerId === myId) {
          connected.add(nk);
          cq.push([nx, ny]);
        }
      }
    }

    const touchesConnected = (x, y) =>
      neighbors(x, y).some(([nx, ny]) => connected.has(key(nx, ny)));

    // Ensure disconnected component containing a build has <= 1 build (so it becomes Ruins, NOT Free Town!)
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

    const scoreByOwner = new Map();
    for (const entry of state.leaderboard) scoreByOwner.set(entry.id, entry.score || 0);
    const myScore = scoreByOwner.get(myId) || 0;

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
      if (myScore + 15 >= 160 && myScore > eScore) return true;
      return eScore < 135;
    };

    const isWaterfrontFarmTile = (x, y) => {
      const t = grid[y][x];
      if (!t || !isNearWater(x, y) || touchesConnected(x, y)) return false;
      return (t.ownerId === myId && t.type === "build") || t.type === "ruins";
    };

    // Helper: Find Super-Bloom in B-L-B gaps (never connecting farm to Hall!)
    const findBestSuperBloom = (minGain, immediateOnly = false) => {
      let best = null;
      let bestGain = minGain;
      for (let y = 0; y < GRID_H; y++) {
        for (let x = 0; x < GRID_W; x++) {
          if (terrain[y][x] === "water" || grid[y][x]) continue;
          if (touchesConnected(x, y)) continue;
          const adj = neighbors(x, y);
          const adjActiveOwnB = adj.filter(
            ([nx, ny]) => grid[ny][nx]?.ownerId === myId && grid[ny][nx]?.type === "build"
          ).length;
          const adjFarmSites = adj.filter(([nx, ny]) => isWaterfrontFarmTile(nx, ny)).length;

          if (immediateOnly && adjActiveOwnB === 0) continue;
          if (!immediateOnly && adjActiveOwnB === 0 && adjFarmSites === 0) continue;

          const fert = terrain[y][x] === "fertile";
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
                if (immediateOnly) {
                  if (nt?.ownerId === myId && nt.type === "build") newlyCooled++;
                } else {
                  if (
                    (nt?.ownerId === myId && nt.type === "build") ||
                    (nt?.type === "ruins" && isNearWater(tx, ty) && !touchesConnected(tx, ty))
                  ) {
                    newlyCooled++;
                  }
                }
              }
            }
          }

          if (newlyCooled === 0 && !immediateOnly) continue;
          const base = adjActiveOwnB > 0 || !immediateOnly ? (fert ? 2.5 : 2.0) : 0.5;
          const gain = base + newlyCooled * 0.75;
          if (gain > bestGain) {
            bestGain = gain;
            best = { move: { type: "place", x, y, tool: "bloom" }, gain };
          }
        }
      }
      return best;
    };

    // Helper: Find best waterfront checkerboard seed spot (B in B-L-B!)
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

          const nearDecay1Road = neighbors(x, y).some(([nx, ny]) => {
            const nt = grid[ny][nx];
            return nt && nt.ownerId === myId && !connected.has(key(nx, ny)) && nt.type === "road" && nt.decay === 1;
          });

          let pairsWithFarm = 0;
          const pairChecks = [
            [0, -2, 0, -1],
            [0, 2, 0, 1],
            [-2, 0, -1, 0],
            [2, 0, 1, 0],
          ];
          for (const [dx, dy, gx, gy] of pairChecks) {
            const tx = x + dx;
            const ty = y + dy;
            const mx = x + gx;
            const my = y + gy;
            if (
              inBounds(tx, ty) &&
              isWaterfrontFarmTile(tx, ty) &&
              inBounds(mx, my) &&
              terrain[my][mx] !== "water" &&
              !grid[my][mx] &&
              !touchesConnected(mx, my)
            ) {
              pairsWithFarm += terrain[my][mx] === "fertile" ? 2 : 1;
            }
          }

          const sc =
            200 +
            (cooled ? 55 : 0) +
            (nearDecay1Road ? 18 : 0) +
            Math.min(pairsWithFarm, 3) * 18 +
            Math.min(eDist, 8) * 3 +
            ((x + y) % 2 === 0 ? 6 : 0) +
            rng() * 0.05;

          if (sc > bestSc) {
            bestSc = sc;
            best = { type: "place", x, y, tool: "build" };
          }
        }
      }
      return best;
    };

    // Helper: Permanent connected waterfront pier (if Hall/Road happens to be adjacent to water)
    const findBestConnectedPier = (minVal) => {
      let best = null;
      let bestVal = minVal;
      const seen = new Set();
      for (const t of myTiles) {
        if (!t.stable || (t.type !== "road" && t.type !== "hall")) continue;
        for (const [nx, ny] of neighbors(t.x, t.y)) {
          const nk = key(nx, ny);
          if (seen.has(nk)) continue;
          seen.add(nk);
          if (terrain[ny][nx] === "water" || grid[ny][nx]) continue;
          if (!isNearWater(nx, ny)) continue;
          const touchesFarm = neighbors(nx, ny).some(([fx, fy]) => {
            const ft = grid[fy][fx];
            return ft && ft.ownerId === myId && !connected.has(key(fx, fy));
          });
          if (touchesFarm) continue;
          const val = bloomCool.has(nk) ? 4.0 : 3.25;
          if (val > bestVal) {
            bestVal = val;
            best = { move: { type: "place", x: nx, y: ny, tool: "build" }, val };
          }
        }
      }
      return best;
    };

    // =========================================================================
    // PHASE 1: INSTANT 1-STEP SUPER HARVEST & EXACT LETHAL SOLVER (>= 160!)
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
            if (isRuin || me.charges >= 2 || myScore + val >= 160) {
              bestVal = val;
              bestInstant = { type: "place", x: nx, y: ny, tool: "road" };
            }
          }
        }
      }
      if (bestInstant) return bestInstant;
    }

    // 1B. Exact Lethal Solver when myScore >= 151 (can spend last charge to win NOW!)
    if (myScore >= 151) {
      let bestLethal = null;
      let bestGain = 0;

      for (const r of ruins) {
        const nearW = isNearWater(r.x, r.y);
        const cooled = bloomCool.has(key(r.x, r.y));
        const conn = touchesConnected(r.x, r.y);
        let g = 3.5;
        let tool = "road";
        if (nearW) {
          g = 3 + (cooled ? 4.0 : 3.25);
          tool = "build";
        } else if (conn) {
          g = 3 + (cooled ? 2.5 : 1.75);
          tool = "build";
        }
        if (g > bestGain) {
          bestGain = g;
          bestLethal = { type: "place", x: r.x, y: r.y, tool };
        }
      }
      if (myScore + bestGain >= 160 && bestLethal) return bestLethal;

      if (me.charges >= 1) {
        const sb = findBestSuperBloom(bestGain, true);
        if (sb && myScore + sb.gain >= 160) return sb.move;

        for (let y = 0; y < GRID_H; y++) {
          for (let x = 0; x < GRID_W; x++) {
            if (terrain[y][x] === "water" || grid[y][x]) continue;
            if (isNearWater(x, y)) {
              const activatesBloom = neighbors(x, y).some(([nx, ny]) => {
                const bt = grid[ny][nx];
                if (!bt || bt.ownerId !== myId || bt.type !== "bloom") return false;
                return !neighbors(nx, ny).some(
                  ([bx, by]) =>
                    grid[by][bx]?.ownerId === myId &&
                    (grid[by][bx]?.type === "build" || grid[by][bx]?.type === "hall")
                );
              });
              const g = (bloomCool.has(key(x, y)) ? 4.0 : 3.25) + (activatesBloom ? 1.5 : 0);
              if (myScore + g >= 160 && g > bestGain) {
                bestGain = g;
                bestLethal = { type: "place", x, y, tool: "build" };
              }
            }
          }
        }
        if (myScore + bestGain >= 160 && bestLethal) return bestLethal;
      }
    }

    // =========================================================================
    // PHASE 1.5: RIVAL PENDING-STAR CANCELLATION (EXPLOIT #8!)
    // =========================================================================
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
            isNearWater(sx, sy) && !touchesConnected(sx, sy) && !wouldMakeTwoBuilds(sx, sy) ? "build" : "road";
          return { type: "place", x: sx, y: sy, tool };
        }
      }
    }

    // =========================================================================
    // PHASE 1.8: UNSTABLE ENEMY WATERFRONT HIJACK (MIRROR-MATCH COUNTER, EXPLOIT #9!)
    // Overwriting a rival's unstable waterfront build is a +6.5..+8.0 point swing!
    // =========================================================================
    if (me.charges >= 3) {
      let bestHijack = null;
      let bestHijackVal = 0;
      for (const et of enemyTiles) {
        if (et.stable || et.type !== "build") continue;
        if (!isNearWater(et.x, et.y) || touchesConnected(et.x, et.y) || wouldMakeTwoBuilds(et.x, et.y)) continue;
        const val = (et.bloomed ? 8.0 : 6.5) + (et.decay || 0);
        if (val > bestHijackVal) {
          bestHijackVal = val;
          bestHijack = { type: "place", x: et.x, y: et.y, tool: "build" };
        }
      }
      if (bestHijack) return bestHijack;
    }

    // =========================================================================
    // PHASE 2: CHARGE-CAP ANTI-WASTE (Tick 1 & anytime charges === 5!)
    // =========================================================================
    const hasWaterfrontOrThreatenedRuin = ruins.some(
      (r) => (!touchesConnected(r.x, r.y) && isNearWater(r.x, r.y)) || minEnemyDist(r.x, r.y) <= 1
    );
    if (me.charges >= 5 && !hasWaterfrontOrThreatenedRuin) {
      const sb = findBestSuperBloom(3.7, false);
      if (sb) return sb.move;
      const cp = findBestConnectedPier(3.2);
      if (cp) return cp.move;
      const wfSeed = findBestWaterfrontSeed(false);
      if (wfSeed) return wfSeed;
    }

    // =========================================================================
    // PHASE 3: SHORT-DISTANCE ROAD TO 2ND TRADE LINK / STAR / FREE TOWN (UP TO 6 STEPS)
    // =========================================================================
    if (me.charges >= 2) {
      const goals = new Map();
      for (const s of stars) goals.set(key(s.x, s.y), { val: 22.5, maxSteps: 6 });
      if (state.pendingStar && state.pendingStar.ticksLeft <= 3) {
        goals.set(key(state.pendingStar.x, state.pendingStar.y), { val: 21.5, maxSteps: 6 });
      }
      for (const ft of freeTowns) {
        if (ft.prevOwnerId !== myId) goals.set(key(ft.x, ft.y), { val: 16.5, maxSteps: 5 });
      }
      const pulseBonus = state.tick < 6 ? 6 : 3;
      for (const et of enemyTiles) {
        if (
          et.stable &&
          (et.type === "road" || et.type === "hall") &&
          !linkedOwners.has(et.ownerId) &&
          canSafelyLink(et.ownerId)
        ) {
          goals.set(key(et.x, et.y), { val: 15 + pulseBonus, maxSteps: 6 });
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
        let bestRatio = hasWaterfrontOrThreatenedRuin ? 6.8 : ruins.length > 0 ? 3.55 : 3.2;

        while (bq.length > 0) {
          const [cx, cy, d, rPts, step1] = bq.shift();
          if (d >= 6) continue;
          for (const [nx, ny] of neighbors(cx, cy)) {
            const nk = key(nx, ny);
            const hit = goals.get(nk);
            if (hit && d >= 1 && d <= hit.maxSteps && step1) {
              if (d <= me.charges + 3) {
                const ratio = (hit.val + rPts) / d;
                if (ratio > bestRatio) {
                  bestRatio = ratio;
                  bestGoalMove = { type: "place", x: step1[0], y: step1[1], tool: "road" };
                }
              }
            }
            if (bestSteps.has(nk)) continue;
            if (!canPlaceAt(nx, ny, "road")) continue;
            const connectsFarm = neighbors(nx, ny).some(([fx, fy]) => {
              const ft = grid[fy][fx];
              return ft && ft.ownerId === myId && !connected.has(key(fx, fy)) && ft.type === "build";
            });
            if (connectsFarm) continue;

            bestSteps.set(nk, d + 1);
            const tilePts = (terrain[ny][nx] === "water" ? 2.0 : 0.5) + (grid[ny][nx]?.type === "ruins" ? 3.0 : 0);
            const s1 = step1 || [nx, ny];
            bq.push([nx, ny, d + 1, rPts + tilePts, s1]);
          }
        }
        if (bestGoalMove) return bestGoalMove;
      }
    }

    // =========================================================================
    // PHASE 4: HIGH-EFFICIENCY SUPER-BLOOM & BLOOMED WATERFRONT OVERRIDE vs DRY RUINS
    // Only skip a dry ruin when gain >= 3.95 (fertile bloom >= +4.0, 3-target bloom >= +4.25,
    // or endgame bloomed waterfront build +4.0 >= +3.5 dry ruin)!
    // =========================================================================
    if (me.charges >= 3 && !hasWaterfrontOrThreatenedRuin) {
      const sb = findBestSuperBloom(3.9, false);
      if (sb) return sb.move;

      const cp = findBestConnectedPier(3.9);
      if (cp) return cp.move;

      if (myScore >= 122) {
        const bwf = findBestWaterfrontSeed(true);
        if (bwf) return bwf;
      }
    }

    // =========================================================================
    // PHASE 5: ZERO-CHARGE INFINITE RUINS SALVAGE!
    // =========================================================================
    if (ruins.length > 0) {
      let bestRuinMove = null;
      let bestRuinScore = -1e9;

      for (const r of ruins) {
        const { x, y } = r;
        const conn = touchesConnected(x, y);
        const nearW = isNearWater(x, y);
        const cooled = bloomCool.has(key(x, y));
        const eDist = minEnemyDist(x, y);
        const threatened = eDist <= 1 ? 25 : 0;

        let tool = "road";
        let sc = 0;

        if (!conn) {
          if (nearW && !wouldMakeTwoBuilds(x, y)) {
            tool = "build";
            sc = 135 + (cooled ? 25 : 0) + threatened + Math.min(eDist, 6);
          } else {
            tool = "road";
            sc = 80 + threatened + Math.min(eDist, 6);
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
    // PHASE 6: NO RUINS READY RIGHT NOW — BUILD OUT THE B-L-B WATERFRONT ENGINE!
    // Keep me.charges >= 2 so we NEVER block free salvage on the next sub-step!
    // =========================================================================
    if (me.charges >= 2) {
      const activeFarmTiles = myTiles.filter(
        (t) => !connected.has(key(t.x, t.y)) && (t.type === "build" || t.type === "road")
      );

      if (activeFarmTiles.length >= 6) {
        const sb = findBestSuperBloom(3.45, false);
        if (sb) return sb.move;
      }

      const cp = findBestConnectedPier(3.2);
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
            const sc = Math.min(eDist, 10) * 3 + (nearDecay1 ? 15 : 0) + rng() * 0.05;
            if (sc > bestDrySc) {
              bestDrySc = sc;
              bestDry = { type: "place", x, y, tool: "road" };
            }
          }
        }
        if (bestDry) return bestDry;
      }

      if (me.charges >= 4) {
        for (let y = 0; y < GRID_H; y++) {
          for (let x = 0; x < GRID_W; x++) {
            if (terrain[y][x] === "water" && !grid[y][x] && touchesConnected(x, y)) {
              return { type: "place", x, y, tool: "road" };
            }
          }
        }
      }
    }

    return null;
  },
};
