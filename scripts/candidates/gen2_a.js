// Gen 2 Candidate A — Anti-RuinSiphon Hijacker & Predator: "RuinParasite" (v3)
// Strategic Thesis:
// 1. Exact Sim-Clock Charge Tracking: mirrors syncCharges() between sub-steps to know true charges & msToNextCharge.
// 2. Trade-Link Asymmetry & Turn-1 Geometry:
//    - Zero-false-positive behavioral detection of rival ruin-siphoners (unstable tiles >= 1 or salvaged >= 2).
//    - When rival siphoner is detected at Hall placement, snuggle the non-siphoner Hall on the OPPOSITE side from
//      the siphoner to starve them at 1 Trade Link!
//    - When 2 halls exist at sub=0 before detection, pick a shared-corner spot (1 road to the 2nd Hall) so we NEVER
//      suffer a 1-vs-2 Trade-Link deficit.
// 3. Complete 1-Move Lethal Solver (all tools: ruins, blooms, waterfront builds, connected builds, water bridges)
//    + High-ROI Macro BFS (1-3 step Stars, Free Towns, Safe Non-Siphoner Trade Links) preempting dry ruins!
// 4. Zero-Leakage Ruin Denial: against a rival siphoner, NEVER skip ANY ruin for low-value plays — every skipped
//    ruin is a permanent -6 pt swing. Even stagger-blocked waterfront ruins are denied via bloom/road!
// 5. Predator Hijacking + Bloom-Hijack + Rival-Charge Awareness + Emergency Stop-Win:
//    - Overwrite enemy unstable waterfront builds down to 2 charges (out-hijacking RuinSiphon's >= 3 gate), prioritizing
//      bloom-orphaning targets (+9.5..+12 pt swing) and low-charge rivals who cannot counter-hijack!
//    - If a rival unstable build touches our decay<=1 build, hijack it with permanent un-hijackable `bloom` (+6..+10.75)!
//    - Emergency stop-win hijack preempts dry ruins when rival >= 150!
// 6. Staggered Waterfront Density (decay>=2) & Judo Shielding + Late Endgame Horizon Sprint.

const simTracker = new WeakMap();

export default {
  name: "RuinParasite",

  chooseMove(state, agent, rng, api) {
    const { GRID_W, GRID_H, inBounds, neighbors, key } = api;
    const { grid, terrain } = state;
    const myId = agent.id;
    const me = state.builders[myId];
    if (!me || state.phase !== "playing") return null;

    // Exact sub-step & simulated clock tracking
    let tr = simTracker.get(state);
    if (!tr) {
      tr = { lastTick: -1, subInTick: 0, baseNow: null, waitedHall: false };
      simTracker.set(state, tr);
    }
    if (state.tick !== tr.lastTick) {
      tr.lastTick = state.tick;
      tr.subInTick = 0;
    } else {
      tr.subInTick += 1;
    }
    const stepIndex = state.tick * 3 + tr.subInTick;
    if (tr.baseNow === null && me.lastChargeAt < 1e9) {
      tr.baseNow = me.lastChargeAt - stepIndex * 500;
    }
    const simNow = tr.baseNow !== null ? tr.baseNow + stepIndex * 500 : null;

    let effCharges = me.charges;
    let msToNextCharge = me.rechargeMs || 1650;
    if (effCharges >= 5) {
      effCharges = 5;
      msToNextCharge = 0;
    } else if (simNow !== null && me.lastChargeAt < 1e9) {
      const elapsed = Math.max(0, simNow - me.lastChargeAt);
      const gained = Math.floor(elapsed / me.rechargeMs);
      effCharges = Math.min(5, me.charges + gained);
      msToNextCharge = effCharges >= 5 ? 0 : me.rechargeMs - (elapsed % me.rechargeMs);
    }

    // Single board scan
    let myHall = null;
    const myTiles = [];
    const enemyHalls = [];
    const enemyTiles = [];
    const ruins = [];
    const stars = [];
    const freeTowns = [];
    const bloomCool = new Set();
    const enemyUnstableCount = new Map();
    const enemyConnectedCount = new Map();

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
          if (!t.stable) {
            enemyUnstableCount.set(t.ownerId, (enemyUnstableCount.get(t.ownerId) || 0) + 1);
          } else if (t.type !== "hall") {
            enemyConnectedCount.set(t.ownerId, (enemyConnectedCount.get(t.ownerId) || 0) + 1);
          }
        } else {
          if (t.type === "ruins") ruins.push(t);
          else if (t.type === "star") stars.push(t);
          else if (t.type === "freetown") freeTowns.push(t);
        }
      }
    }

    const isNearWater = (x, y) =>
      neighbors(x, y).some(([nx, ny]) => terrain[ny][nx] === "water");

    const scoreByOwner = new Map();
    for (const entry of state.leaderboard) {
      scoreByOwner.set(entry.id, entry.score || 0);
    }
    const myScore = scoreByOwner.get(myId) || 0;
    let topEnemyScore = 0;
    let topRivalScore = 0;
    const rivalSiphonerIds = new Set();
    for (const [eid, b] of Object.entries(state.builders)) {
      if (eid === myId) continue;
      const sc = scoreByOwner.get(eid) || 0;
      if (sc > topEnemyScore) topEnemyScore = sc;
      const isSiph = (enemyUnstableCount.get(eid) || 0) >= 1 || (b.salvaged || 0) >= 2;
      if (isSiph) {
        rivalSiphonerIds.add(eid);
        if (sc > topRivalScore) topRivalScore = sc;
      }
    }
    const hasRivalSiphoner = rivalSiphonerIds.size > 0;
    const isEndgame = myScore >= 134 || topEnemyScore >= 140;
    const isFinalSprint = myScore >= 146;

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
    // PHASE 0: TURN-1 HALL PLACEMENT (Asymmetric Trade-Link Control)
    // =========================================================================
    if (!myHall) {
      if (enemyHalls.length === 0 && !tr.waitedHall) {
        tr.waitedHall = true;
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
          let adjEnemyHalls = 0;
          let adjNonSiphonerHall = 0;
          let adjSiphonerHall = 0;
          let adjHasConnectedTileHall = 0;
          for (const [nx, ny] of adj) {
            const nt = grid[ny][nx];
            if (nt?.type === "hall" && nt.ownerId !== myId) {
              adjEnemyHalls++;
              if (rivalSiphonerIds.has(nt.ownerId)) adjSiphonerHall++;
              else adjNonSiphonerHall++;
              if ((enemyConnectedCount.get(nt.ownerId) || 0) >= 1) adjHasConnectedTileHall++;
            }
          }

          let hasCornerToOtherNonSiph = 0;
          let hasCornerToOtherAny = 0;
          let distToSiphonerHall = 0;
          let minOtherHallDist = 20;
          for (const eh of enemyHalls) {
            const d = Math.abs(eh.x - x) + Math.abs(eh.y - y);
            if (rivalSiphonerIds.has(eh.ownerId)) distToSiphonerHall = Math.max(distToSiphonerHall, d);
            if (d > 1 && d < minOtherHallDist) minOtherHallDist = d;
            if (d === 2) {
              const cornerOpen = adj.some(([cx, cy]) => {
                if (Math.abs(cx - eh.x) + Math.abs(cy - eh.y) !== 1) return false;
                const cc = grid[cy][cx];
                return !cc || (!cc.ownerId && cc.type !== "star" && cc.type !== "freetown") || (cc.ownerId && !cc.stable);
              });
              if (cornerOpen) {
                hasCornerToOtherAny = 1;
                if (!rivalSiphonerIds.has(eh.ownerId)) hasCornerToOtherNonSiph = 1;
              }
            }
          }

          const onRuin = cell?.type === "ruins" ? 1 : 0;
          const adjRuins = adj.filter(([nx, ny]) => grid[ny][nx]?.type === "ruins").length;
          const adjDryWaterfront = adj.filter(
            ([nx, ny]) => terrain[ny][nx] !== "water" && !grid[ny][nx] && isNearWater(nx, ny)
          ).length;
          const adjFertile = adj.filter(
            ([nx, ny]) => terrain[ny][nx] === "fertile" && !grid[ny][nx]
          ).length;

          let sc =
            adjEnemyHalls * 1000 -
            onRuin * 260 -
            adjRuins * 55 +
            adjDryWaterfront * 14 +
            adjFertile * 4 +
            (isNearWater(x, y) ? 6 : 0) +
            rng() * 0.01;

          if (hasRivalSiphoner) {
            sc += adjNonSiphonerHall * 400 - adjSiphonerHall * 350 + adjHasConnectedTileHall * 80;
            sc += Math.min(distToSiphonerHall, 4) * 45;
            sc += hasCornerToOtherNonSiph * 180;
          } else if (enemyHalls.length >= 2) {
            sc += hasCornerToOtherAny * 320 - minOtherHallDist * 10;
          } else {
            sc -= minOtherHallDist * 6;
          }

          if (sc > bestScore) {
            bestScore = sc;
            bestMove = { type: "place", x, y, tool: "build" };
          }
        }
      }
      return bestMove;
    }

    if (effCharges < 1) return null;

    // =========================================================================
    // CONNECTED COMPONENT & SAFE STAGGER CHECKS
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

    const wouldRiskFreeTown = (x, y) => {
      if (isFinalSprint) return false;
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
            if (nt.type === "build") {
              if ((nt.decay || 0) <= 1) return true;
              continue;
            }
            if ((nt.decay || 0) <= 1) {
              bq.push([nx, ny]);
            }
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
      if (rivalSiphonerIds.has(ownerId)) {
        return myScore >= 145 && myScore > eScore + 5;
      }
      return eScore < 138;
    };

    let ruinsSpawningSoon = 0;
    for (const t of myTiles) {
      if (!t.stable && (t.decay || 0) >= 3) ruinsSpawningSoon++;
    }
    for (const t of enemyTiles) {
      if (!t.stable && (t.decay || 0) >= 3) ruinsSpawningSoon++;
    }

    const chargeSafeToSpend = effCharges >= 2 || (effCharges === 1 && msToNextCharge <= 500 && ruins.length === 0);

    // Helper: Macro BFS to Stars / Free Towns / Safe Trade Links
    const findBestMacroRoad = (minRatio, maxStepsLimit = 6) => {
      const goals = new Map();
      for (const s of stars) goals.set(key(s.x, s.y), { val: 23.0, maxSteps: maxStepsLimit });
      if (state.pendingStar && state.pendingStar.ticksLeft <= 3) {
        goals.set(key(state.pendingStar.x, state.pendingStar.y), { val: 21.5, maxSteps: maxStepsLimit });
      }
      for (const ft of freeTowns) {
        if (ft.prevOwnerId !== myId) goals.set(key(ft.x, ft.y), { val: 18.0, maxSteps: Math.min(5, maxStepsLimit) });
      }
      const pulseBonus = state.tick < 6 ? 7 : 3;
      for (const et of enemyTiles) {
        if (
          et.stable &&
          (et.type === "road" || et.type === "hall") &&
          !linkedOwners.has(et.ownerId) &&
          canSafelyLink(et.ownerId)
        ) {
          const urgency = hasRivalSiphoner && !rivalSiphonerIds.has(et.ownerId) ? 6 : 0;
          goals.set(key(et.x, et.y), { val: 15 + pulseBonus + urgency, maxSteps: maxStepsLimit });
        }
      }
      if (goals.size === 0) return null;

      const bestSteps = new Map();
      const bq = [];
      for (const t of myTiles) {
        if (!t.stable || (t.type !== "road" && t.type !== "hall")) continue;
        bestSteps.set(key(t.x, t.y), 0);
        bq.push([t.x, t.y, 0, 0, null]);
      }

      let bestGoalMove = null;
      let bestRatio = minRatio;

      while (bq.length > 0) {
        const [cx, cy, d, rPts, step1] = bq.shift();
        if (d >= maxStepsLimit) continue;
        for (const [nx, ny] of neighbors(cx, cy)) {
          const nk = key(nx, ny);
          const hit = goals.get(nk);
          if (hit && d >= 1 && d <= hit.maxSteps && step1) {
            if (d <= effCharges + 3) {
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
      return bestGoalMove;
    };

    // Helper: Evaluate hijacking an enemy unstable waterfront build (with `build` OR permanent `bloom`)
    const evaluateHijack = (et) => {
      if (et.stable || et.type !== "build") return null;
      const { x, y } = et;
      if (!isNearWater(x, y)) return null;
      const conn = touchesConnected(x, y);

      const enemyTileLoss = (et.bloomed ? 2.5 : 1.75) + 1.5;

      let enemyBloomLoss = 0;
      for (const [nx, ny] of neighbors(x, y)) {
        const bt = grid[ny][nx];
        if (!bt || bt.ownerId !== et.ownerId || bt.type !== "bloom") continue;
        const otherOwnBuild = neighbors(nx, ny).some(([bx, by]) => {
          if (bx === x && by === y) return false;
          const ot = grid[by][bx];
          return ot && ot.ownerId === et.ownerId && (ot.type === "build" || ot.type === "hall");
        });
        if (!otherOwnBuild) {
          enemyBloomLoss += terrain[ny][nx] === "fertile" ? 2.0 : 1.5;
        }
      }

      const enemyLoss = enemyTileLoss + enemyBloomLoss;
      const enemyBuilder = state.builders[et.ownerId];
      const enemyCharges = enemyBuilder ? enemyBuilder.charges : 3;
      const enemyIsRival = rivalSiphonerIds.has(et.ownerId);
      const enemyThreat = (scoreByOwner.get(et.ownerId) || 0) >= myScore - 15 || enemyIsRival ? 1.15 : 0.7;

      let bestOpt = null;
      if (conn || !wouldRiskFreeTown(x, y)) {
        const cooled = bloomCool.has(key(x, y));
        const myTileGain = (cooled ? 2.5 : 1.75) + 1.5;
        let myBloomGain = 0;
        for (const [nx, ny] of neighbors(x, y)) {
          const bt = grid[ny][nx];
          if (!bt || bt.ownerId !== myId || bt.type !== "bloom") continue;
          const alreadyActive = neighbors(nx, ny).some(([bx, by]) => {
            const ot = grid[by][bx];
            return ot && ot.ownerId === myId && (ot.type === "build" || ot.type === "hall");
          });
          if (!alreadyActive) {
            myBloomGain += terrain[ny][nx] === "fertile" ? 2.0 : 1.5;
          }
        }
        const adjOtherEnemyBuild = neighbors(x, y).some(([nx, ny]) => {
          const nt = grid[ny][nx];
          return nt && nt.ownerId === et.ownerId && !nt.stable && nt.type === "build";
        });

        const myGain = myTileGain + myBloomGain;
        const uncounterableBonus = conn ? 2.8 : adjOtherEnemyBuild ? 2.2 : enemyCharges <= 2 ? 1.7 : -0.5;
        const decayFactor = conn
          ? 1.0
          : (et.decay || 0) >= 3
          ? topRivalScore >= 140
            ? 0.6
            : -2.1
          : (2 - (et.decay || 0)) * 0.45;

        const netSwing = myGain + enemyLoss * enemyThreat + uncounterableBonus + decayFactor;
        bestOpt = { move: { type: "place", x, y, tool: "build" }, myGain, enemyLoss, netSwing, conn, permanent: conn };
      }

      // Option B: Hijack with permanent `bloom`
      const adj = neighbors(x, y);
      const bridgesFarm =
        conn &&
        adj.some(([nx, ny]) => {
          const nt = grid[ny][nx];
          return nt && nt.ownerId === myId && !connected.has(key(nx, ny)) && nt.type !== "bloom";
        });
      if (!bridgesFarm) {
        const adjOwnBuild = adj.some(
          ([nx, ny]) => grid[ny][nx]?.ownerId === myId && (grid[ny][nx]?.type === "build" || grid[ny][nx]?.type === "hall")
        );
        if (adjOwnBuild) {
          const fert = terrain[y][x] === "fertile";
          const rad = fert ? 2 : 1;
          let newlyC = 0;
          let enemyC = 0;
          for (let dy = -rad; dy <= rad; dy++) {
            for (let dx = -rad; dx <= rad; dx++) {
              const md = Math.abs(dx) + Math.abs(dy);
              if (md > 0 && md <= rad && inBounds(x + dx, y + dy)) {
                const tx = x + dx;
                const ty = y + dy;
                if (bloomCool.has(key(tx, ty))) continue;
                const nt = grid[ty][tx];
                if (nt?.ownerId === myId && nt.type === "build") newlyC++;
                else if (nt?.ownerId && rivalSiphonerIds.has(nt.ownerId) && nt.type === "build") enemyC++;
              }
            }
          }
          const myGain = (fert ? 2.5 : 2.0) + newlyC * 0.75 - enemyC * 0.75;
          const netSwing = myGain + enemyLoss * enemyThreat + 1.8;
          if (!bestOpt || netSwing > bestOpt.netSwing + 0.3) {
            bestOpt = { move: { type: "place", x, y, tool: "bloom" }, myGain, enemyLoss, netSwing, conn, permanent: true };
          }
        }
      }

      return bestOpt;
    };

    const isWaterfrontFarmTile = (x, y) => {
      const t = grid[y][x];
      if (!t || !isNearWater(x, y) || touchesConnected(x, y)) return false;
      return (t.ownerId === myId && t.type === "build") || t.type === "ruins";
    };

    const findBestSuperBloom = (minGain, immediateOnly = false) => {
      let best = null;
      let bestGain = minGain;
      for (let y = 0; y < GRID_H; y++) {
        for (let x = 0; x < GRID_W; x++) {
          if (terrain[y][x] === "water" || grid[y][x]) continue;
          const conn = touchesConnected(x, y);
          const adj = neighbors(x, y);

          if (conn) {
            const bridgesFarm = adj.some(([nx, ny]) => {
              const nt = grid[ny][nx];
              return nt && nt.ownerId === myId && !connected.has(key(nx, ny)) && nt.type !== "bloom";
            });
            if (bridgesFarm) continue;
          }

          const adjActiveOwnB = adj.filter(
            ([nx, ny]) =>
              grid[ny][nx]?.ownerId === myId &&
              (grid[ny][nx]?.type === "build" || grid[ny][nx]?.type === "hall")
          ).length;
          const adjFarmSites = adj.filter(([nx, ny]) => isWaterfrontFarmTile(nx, ny)).length;

          if (immediateOnly && adjActiveOwnB === 0) continue;
          if (!immediateOnly && adjActiveOwnB === 0 && adjFarmSites === 0) continue;

          const fert = terrain[y][x] === "fertile";
          const rad = fert ? 2 : 1;
          let newlyCooled = 0;
          let enemyCooled = 0;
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
                if (nt?.ownerId && rivalSiphonerIds.has(nt.ownerId) && nt.type === "build") {
                  enemyCooled++;
                }
              }
            }
          }

          if (newlyCooled === 0 && !immediateOnly) continue;
          const base = adjActiveOwnB > 0 || !immediateOnly ? (fert ? 2.5 : 2.0) : 0.5;
          const gain = base + newlyCooled * 0.75 - enemyCooled * 0.75;
          if (gain > bestGain) {
            bestGain = gain;
            best = { move: { type: "place", x, y, tool: "bloom" }, gain };
          }
        }
      }
      return best;
    };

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
            return ft && ft.ownerId === myId && !connected.has(key(fx, fy)) && ft.type !== "bloom";
          });
          if (touchesFarm && !isFinalSprint) continue;
          const val = (bloomCool.has(nk) ? 4.0 : 3.25) + 0.5;
          if (val > bestVal) {
            bestVal = val;
            best = { move: { type: "place", x: nx, y: ny, tool: "build" }, val };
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
          if (wouldRiskFreeTown(x, y)) continue;

          const cooled = bloomCool.has(key(x, y));
          if (requireBloomed && !cooled) continue;

          const adj = neighbors(x, y);
          const judoShield = adj.some(([nx, ny]) => {
            const nt = grid[ny][nx];
            return nt && rivalSiphonerIds.has(nt.ownerId) && !nt.stable && nt.type === "build";
          });

          const nearNormalEnemy = adj.some(([nx, ny]) => {
            const nt = grid[ny][nx];
            return nt && nt.ownerId && nt.ownerId !== myId && !rivalSiphonerIds.has(nt.ownerId);
          });
          if (nearNormalEnemy && !isFinalSprint) continue;

          const nearDecay1Road = adj.some(([nx, ny]) => {
            const nt = grid[ny][nx];
            return nt && nt.ownerId === myId && !connected.has(key(nx, ny)) && nt.type === "road" && nt.decay === 1;
          });

          const activatesOwnBloom = adj.some(([nx, ny]) => {
            const bt = grid[ny][nx];
            if (!bt || bt.ownerId !== myId || bt.type !== "bloom") return false;
            return !neighbors(nx, ny).some(
              ([bx, by]) =>
                grid[by][bx]?.ownerId === myId &&
                (grid[by][bx]?.type === "build" || grid[by][bx]?.type === "hall")
            );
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
            (cooled ? 60 : 0) +
            (activatesOwnBloom ? 55 : 0) +
            (judoShield ? 52 : 0) +
            (nearDecay1Road ? 18 : 0) +
            Math.min(pairsWithFarm, 3) * 16 +
            ((x + y) % 2 === 0 ? 5 : 0) +
            rng() * 0.05;

          if (sc > bestSc) {
            bestSc = sc;
            best = { type: "place", x, y, tool: "build" };
          }
        }
      }
      return best;
    };

    // =========================================================================
    // PHASE 1: INSTANT 1-STEP SUPER HARVEST (STAR / FREE TOWN / SAFE TRADE LINK)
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
            if (isRuin || chargeSafeToSpend || myScore + val >= 160) {
              bestVal = val;
              bestInstant = { type: "place", x: nx, y: ny, tool: "road" };
            }
          }
        }
      }
      if (bestInstant) return bestInstant;
    }

    // =========================================================================
    // PHASE 1B: COMPLETE EXACT 1-MOVE LETHAL SOLVER (WIN NOW AT >= 160!)
    // Checks ALL legal single moves: ruins, blooms, waterfront/connected builds, bridges!
    // =========================================================================
    if (myScore >= 149) {
      let bestLethal = null;
      let bestGain = 0;

      // 1. All Ruins (build & bloom, including multi-ruin bloom splash!)
      for (const r of ruins) {
        const { x, y } = r;
        const nearW = isNearWater(x, y);
        const cooled = bloomCool.has(key(x, y));
        const conn = touchesConnected(x, y);
        let gBuild = 3 + (nearW ? (cooled ? 4.0 : 3.25) : conn ? (cooled ? 2.5 : 1.75) : 0.5);
        for (const [nx, ny] of neighbors(x, y)) {
          const bt = grid[ny][nx];
          if (bt && bt.ownerId === myId && bt.type === "bloom") {
            const active = neighbors(nx, ny).some(
              ([bx, by]) => grid[by][bx]?.ownerId === myId && (grid[by][bx]?.type === "build" || grid[by][bx]?.type === "hall")
            );
            if (!active) gBuild += terrain[ny][nx] === "fertile" ? 2.0 : 1.5;
          }
        }
        if (gBuild > bestGain) {
          bestGain = gBuild;
          bestLethal = { type: "place", x, y, tool: "build" };
        }

        const adjOwnB = neighbors(x, y).some(
          ([nx, ny]) => grid[ny][nx]?.ownerId === myId && (grid[ny][nx]?.type === "build" || grid[ny][nx]?.type === "hall")
        );
        const rad = terrain[y][x] === "fertile" ? 2 : 1;
        let newlyC = 0;
        for (let dy = -rad; dy <= rad; dy++) {
          for (let dx = -rad; dx <= rad; dx++) {
            const md = Math.abs(dx) + Math.abs(dy);
            if (md > 0 && md <= rad && inBounds(x + dx, y + dy)) {
              if (!bloomCool.has(key(x + dx, y + dy)) && grid[y + dy][x + dx]?.ownerId === myId && grid[y + dy][x + dx]?.type === "build") {
                newlyC++;
              }
            }
          }
        }
        // Adjacent ruins also convert to owned blooms (+0.5..+2.5 each!)
        let splashBonus = 0;
        for (const [nx, ny] of neighbors(x, y)) {
          if (grid[ny][nx]?.type === "ruins") {
            const adjB2 = neighbors(nx, ny).some(
              ([bx, by]) => grid[by][bx]?.ownerId === myId && (grid[by][bx]?.type === "build" || grid[by][bx]?.type === "hall")
            );
            splashBonus += adjB2 ? (terrain[ny][nx] === "fertile" ? 2.5 : 2.0) : 0.5;
          }
        }
        const gBloom = 3 + (adjOwnB ? (terrain[y][x] === "fertile" ? 2.5 : 2.0) : 0.5) + newlyC * 0.75 + splashBonus;
        if (gBloom > bestGain) {
          bestGain = gBloom;
          bestLethal = { type: "place", x, y, tool: "bloom" };
        }
      }
      if (myScore + bestGain >= 160 && bestLethal) return bestLethal;

      // 2. Super-Bloom or Hall-Adjacent Bloom lethal
      const sb = findBestSuperBloom(bestGain, true);
      if (sb && myScore + sb.gain >= 160) return sb.move;

      // 3. Any legal Build (waterfront OR connected!) or Water Bridge lethal
      for (let y = 0; y < GRID_H; y++) {
        for (let x = 0; x < GRID_W; x++) {
          if (terrain[y][x] === "water") {
            if (myScore >= 158 && canPlaceAt(x, y, "road") && 2.0 > bestGain) {
              bestGain = 2.0;
              bestLethal = { type: "place", x, y, tool: "road" };
            }
            continue;
          }
          if (!canPlaceAt(x, y, "build")) continue;
          if (grid[y][x]?.type === "ruins") continue;
          const nearW = isNearWater(x, y);
          const connRoad = neighbors(x, y).some(
            ([nx, ny]) => grid[ny][nx]?.ownerId === myId && (grid[ny][nx]?.type === "road" || grid[ny][nx]?.type === "hall")
          );
          if (!nearW && !connRoad) continue;
          const cooled = bloomCool.has(key(x, y));
          let g = (cooled ? 2.5 : 1.75) + (nearW ? 1.5 : 0);
          for (const [nx, ny] of neighbors(x, y)) {
            const bt = grid[ny][nx];
            if (bt && bt.ownerId === myId && bt.type === "bloom") {
              const active = neighbors(nx, ny).some(
                ([bx, by]) => grid[by][bx]?.ownerId === myId && (grid[by][bx]?.type === "build" || grid[by][bx]?.type === "hall")
              );
              if (!active) g += terrain[ny][nx] === "fertile" ? 2.0 : 1.5;
            }
          }
          if (myScore + g >= 160 && g > bestGain) {
            bestGain = g;
            bestLethal = { type: "place", x, y, tool: "build" };
          }
        }
      }
      if (myScore + bestGain >= 160 && bestLethal) return bestLethal;
    }

    // =========================================================================
    // PHASE 1.5: PENDING-STAR CANCELLATION
    // =========================================================================
    if (state.pendingStar && state.pendingStar.ticksLeft <= 1 && chargeSafeToSpend) {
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
          const tool = isNearWater(sx, sy) && !touchesConnected(sx, sy) && !wouldRiskFreeTown(sx, sy) ? "build" : "road";
          return { type: "place", x: sx, y: sy, tool };
        }
      }
    }

    // Precompute best hijack & ruin status
    let bestHijack = null;
    for (const et of enemyTiles) {
      const h = evaluateHijack(et);
      if (h && (!bestHijack || h.netSwing > bestHijack.netSwing)) {
        bestHijack = h;
      }
    }

    const hasWaterfrontRuin = ruins.some((r) => isNearWater(r.x, r.y));
    const hasWaterfrontOrThreatenedRuin = ruins.some(
      (r) => (!touchesConnected(r.x, r.y) && isNearWater(r.x, r.y)) || minEnemyDist(r.x, r.y) <= 1
    );

    // =========================================================================
    // PHASE 2: EMERGENCY STOP-WIN HIJACK & ULTRA-HIGH-ROI MACRO (PREEMPT DRY RUINS!)
    // =========================================================================
    // 2A. If rival is >= 150 and no waterfront ruin is on board, knock them down NOW!
    if (bestHijack && topRivalScore >= 150 && !hasWaterfrontRuin && (chargeSafeToSpend || topRivalScore >= 154)) {
      return bestHijack.move;
    }

    // 2B. Ultra-high-ROI Macro (1-3 steps to Free Town / Star / Safe 2nd Trade Link):
    //     Preempts dry ruins (not waterfront ruins!) so RuinSiphon never steals Free Towns or beats us to 2nd Trade Link!
    if (chargeSafeToSpend && !hasWaterfrontRuin) {
      const urgentMacro = findBestMacroRoad(6.2, 4);
      if (urgentMacro) return urgentMacro;
    }

    // 2C. Charge-cap anti-waste ONLY when NO rival siphoner is alive
    if (!hasRivalSiphoner && effCharges >= 5 && !hasWaterfrontOrThreatenedRuin) {
      const cp = findBestConnectedPier(3.2);
      if (cp) return cp.move;
      const sb = findBestSuperBloom(3.7, false);
      if (sb) return sb.move;
      const wfSeed = findBestWaterfrontSeed(false);
      if (wfSeed) return wfSeed;
    }

    // =========================================================================
    // PHASE 3: ZERO-LEAKAGE ZERO-CHARGE RUIN SALVAGE!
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

        if (nearW) {
          if (conn || !wouldRiskFreeTown(x, y)) {
            tool = "build";
            const judo = !conn && neighbors(x, y).some(([nx, ny]) => {
              const nt = grid[ny][nx];
              return nt && rivalSiphonerIds.has(nt.ownerId) && !nt.stable && nt.type === "build";
            });
            sc = (conn ? 135 : 160) + (cooled ? 28 : 0) + (judo ? 15 : 0) + threatened + Math.min(eDist, 6);
          } else {
            const adjOwnB = neighbors(x, y).some(
              ([nx, ny]) => grid[ny][nx]?.ownerId === myId && (grid[ny][nx]?.type === "build" || grid[ny][nx]?.type === "hall")
            );
            const adjRuins = neighbors(x, y).filter(([nx, ny]) => grid[ny][nx]?.type === "ruins").length;
            if (adjOwnB && adjRuins === 0 && isEndgame) {
              tool = "bloom";
              sc = 128 + threatened;
            } else {
              tool = "road";
              sc = (hasRivalSiphoner ? 124 : 90) + threatened;
            }
          }
        } else if (isEndgame) {
          const adjOwnB = neighbors(x, y).some(
            ([nx, ny]) => grid[ny][nx]?.ownerId === myId && (grid[ny][nx]?.type === "build" || grid[ny][nx]?.type === "hall")
          );
          const adjRuinCount = neighbors(x, y).filter(([nx, ny]) => grid[ny][nx]?.type === "ruins").length;
          if (adjOwnB && adjRuinCount === 0) {
            tool = "bloom";
            sc = 112 + (terrain[y][x] === "fertile" ? 15 : 8) + threatened;
          } else if (conn) {
            tool = "build";
            sc = 105 + (cooled ? 10 : 0) + threatened;
          } else {
            tool = "road";
            sc = 85 + threatened;
          }
        } else if (!conn) {
          tool = "road";
          sc = 85 + threatened + Math.min(eDist, 6);
        } else {
          tool = "build";
          sc = 65 + (cooled ? 10 : 0) + threatened;
        }

        if (sc > bestRuinScore) {
          bestRuinScore = sc;
          bestRuinMove = { type: "place", x, y, tool };
        }
      }
      if (bestRuinMove) return bestRuinMove;
    }

    // =========================================================================
    // PHASE 4: NO RUINS ON BOARD — MACRO + PREDATOR HIJACK + WATERFRONT ENGINE!
    // =========================================================================
    if (!chargeSafeToSpend) {
      // Allow spending last charge in final sprint if no ruins spawning next tick OR rival is about to win!
      const urgentSpend =
        (myScore >= 148 && ruinsSpawningSoon === 0) ||
        (myScore >= 152 && msToNextCharge <= 1000) ||
        (topRivalScore >= 148 && bestHijack);
      if (!urgentSpend) return null;
    }

    // 4A. Short-Distance Road to Safe 2nd Trade Link / Star / Free Town
    const macroMove = findBestMacroRoad(4.2, 6);
    if (macroMove) return macroMove;

    // 4B. Permanent Connected Waterfront Pier (UN-HIJACKABLE!)
    const cp = findBestConnectedPier(3.2);
    if (cp && (!bestHijack || bestHijack.netSwing < 10.0)) return cp.move;

    // 4C. Permanent High-Yield Super-Bloom (un-hijackable >= 4.0 pts when rival is high-charge!)
    const activeFarmTiles = myTiles.filter(
      (t) => !connected.has(key(t.x, t.y)) && (t.type === "build" || t.type === "road")
    );
    const eliteBloom = findBestSuperBloom(4.15, false);
    if (eliteBloom && (!bestHijack || bestHijack.netSwing < 10.2)) return eliteBloom.move;

    // 4D. Predator Hijack (WE hijack down to effCharges >= 2 — out-hijacking RuinSiphon's >= 3!)
    if (bestHijack && bestHijack.netSwing >= 6.8) {
      return bestHijack.move;
    }

    // 4E. Standard Super-Bloom
    const bloomThresh = hasRivalSiphoner ? 3.85 : activeFarmTiles.length >= 5 ? 3.45 : 3.95;
    const sb = findBestSuperBloom(bloomThresh, false);
    if (sb) return sb.move;

    // 4F. Staggered & Judo-Shielded Waterfront Farm Seed!
    const wfSeed = findBestWaterfrontSeed(false);
    if (wfSeed) return wfSeed;

    // 4G. Any remaining hijack (including decay=3) when no empty waterfront spots remain
    if (bestHijack) return bestHijack.move;

    // 4H. Dry Ruin-Factory Seed
    if (!isEndgame && activeFarmTiles.length < 14) {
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

    // 4I. High-Charge / Endgame Permanent Blooms & Bridges
    if (effCharges >= 4 || isEndgame) {
      const sbFallback = findBestSuperBloom(1.9, true);
      if (sbFallback) return sbFallback.move;
      for (let y = 0; y < GRID_H; y++) {
        for (let x = 0; x < GRID_W; x++) {
          if (terrain[y][x] === "water" && !grid[y][x] && touchesConnected(x, y)) {
            return { type: "place", x, y, tool: "road" };
          }
        }
      }
    }

    return null;
  },
};
