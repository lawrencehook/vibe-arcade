// Sprawl v2 — Zero-prose, living emergent Canvas client with procedural audio,
// particles, road caravans, river boats, 2x2 Citadel fusion, and diegetic previews.

const TOOLS = [
  { id: "build", key: "1", label: "Build", swatch: "#38bdf8", tip: "Needs Road for full pts · 2×2 by Road → ✦ Citadel · Space Citadels apart (🔥)" },
  { id: "road", key: "2", label: "Road", swatch: "#94a3b8", tip: "Powers Builds & Citadels · Bridges water · 🤝 Trade (+15) · ★ Star (+20)" },
  { id: "bloom", key: "3", label: "Bloom", swatch: "#34d399", tip: "Cools & boosts adjacent tiles · +Reach · Free on Ruins" },
];

const DIRS = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

const BASE_REACH = 6;
const ROAD_REACH_LIMIT = 18;
const MIN_HALL_DIST = 7;

// Minimal synthesized tactile Web Audio (zero external assets)
class SoundFX {
  constructor() {
    this.ctx = null;
    this.muted = localStorage.getItem("sprawl_muted") === "1";
    this.streak = 0;
    this.lastPlace = 0;
  }

  ensure() {
    if (this.muted) return null;
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      this.ctx = new AC();
    }
    if (this.ctx.state === "suspended") this.ctx.resume();
    return this.ctx;
  }

  tone(freq, dur = 0.11, type = "sine", vol = 0.08, delay = 0) {
    const ctx = this.ensure();
    if (!ctx) return;
    const t = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(vol, t + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }

  play(fx, tool) {
    if (this.muted) return;
    const now = performance.now();
    if (fx === "place") {
      this.streak = now - this.lastPlace < 1100 ? Math.min(7, this.streak + 1) : 0;
      this.lastPlace = now;
      const scale = [261.6, 293.7, 329.6, 392.0, 440.0, 523.3, 587.3, 659.3];
      const base = scale[this.streak];
      if (tool === "road") this.tone(base * 0.75, 0.07, "triangle", 0.06);
      else if (tool === "bloom") {
        this.tone(base * 1.25, 0.14, "sine", 0.06);
        this.tone(base * 1.5, 0.16, "sine", 0.04, 0.04);
      } else this.tone(base, 0.1, "triangle", 0.07);
    } else if (fx === "found") {
      [261.6, 329.6, 392.0, 523.3].forEach((f, i) => this.tone(f, 0.22, "triangle", 0.08, i * 0.055));
    } else if (fx === "citadel") {
      [293.7, 369.99, 440.0, 587.3].forEach((f, i) => this.tone(f, 0.3, "triangle", 0.09, i * 0.05));
    } else if (fx === "star" || fx === "trade" || fx === "federate") {
      [392.0, 493.9, 587.3, 784.0].forEach((f, i) => this.tone(f, 0.24, "sine", 0.08, i * 0.045));
    } else if (fx === "salvage") {
      this.tone(440, 0.12, "sine", 0.07);
      this.tone(659.3, 0.16, "sine", 0.07, 0.05);
    } else if (fx === "secede" || fx === "overheat") {
      this.tone(196, 0.22, "sawtooth", 0.045);
      this.tone(146.8, 0.28, "triangle", 0.05, 0.07);
    } else if (fx === "starfall") {
      this.tone(880, 0.2, "sine", 0.06);
      this.tone(659.3, 0.25, "sine", 0.05, 0.08);
    } else if (fx === "win") {
      [392.0, 493.9, 587.3, 784.0, 987.8].forEach((f, i) =>
        this.tone(f, 0.34, "triangle", 0.09, i * 0.07)
      );
    } else if (fx === "trade_pulse") {
      this.tone(659.3, 0.09, "sine", 0.035);
    }
  }
}

export function createClient() {
  let root = null;
  let topbarCenter = null;
  let canvas = null;
  let ctx2d = null;
  let sendAction = null;
  let playerId = null;

  const sfx = new SoundFX();

  let latestRoom = null;
  let cursors = {};
  let popups = [];
  let particles = [];
  let caravans = []; // living road travelers
  let boats = []; // living river boats
  let selectedTool = "build";
  let hoverCell = null;
  let isMouseDown = false;
  let rafId = null;
  let lastCursorSent = "";

  let serverOffsetMs = 0;
  let chargeSnap = { charges: 5, max: 5, lastAt: 0, rechargeMs: 1250 };
  let myReach = { dist: new Map(), bloomSafe: new Set(), bloomCool: new Set(), hall: null };

  let toolbarEl = null;
  let leaderboardEl = null;
  let eventsEl = null;
  let goalLabelEl = null;
  let podiumEl = null;
  let rulesModalEl = null;
  let historyModalEl = null;
  let starAlertEl = null;
  let botBtnEl = null;
  let diffBtnEl = null;
  let muteBtnEl = null;
  let helpBtnEl = null;
  let historyBtnEl = null;
  let latestHistory = null;
  let showBotsInHistory = false;
  let chargePipsEl = null;
  let hudClockEl = null;
  let hudGoalEl = null;

  const CELL = 34;

  function inBounds(gs, x, y) {
    return x >= 0 && y >= 0 && x < gs.width && y < gs.height;
  }

  function myStats() {
    const gs = latestRoom?.gameState;
    if (!gs) return null;
    return gs.leaderboard.find((b) => b.id === playerId) || null;
  }

  function hasMyHall() {
    return Boolean(myStats()?.hasHall);
  }

  function liveCharges() {
    const gs = latestRoom?.gameState;
    if (gs?.paused) {
      return { count: Math.min(chargeSnap.max, chargeSnap.charges), progress: 0 };
    }
    const nowServer = Date.now() + serverOffsetMs;
    if (chargeSnap.charges >= chargeSnap.max) {
      return { count: chargeSnap.max, progress: 1 };
    }
    const elapsed = Math.max(0, nowServer - chargeSnap.lastAt);
    const gained = Math.floor(elapsed / chargeSnap.rechargeMs);
    const count = Math.min(chargeSnap.max, chargeSnap.charges + gained);
    const progress =
      count >= chargeSnap.max ? 1 : (elapsed % chargeSnap.rechargeMs) / chargeSnap.rechargeMs;
    return { count, progress };
  }

  function spawnBurst(x, y, color, count = 14) {
    const cx = x * CELL + CELL / 2;
    const cy = y * CELL + CELL / 2;
    const now = performance.now();
    for (let i = 0; i < count; i++) {
      const a = (Math.PI * 2 * i) / count + Math.random() * 0.4;
      const spd = 25 + Math.random() * 65;
      particles.push({
        x: cx,
        y: cy,
        vx: Math.cos(a) * spd,
        vy: Math.sin(a) * spd - 12,
        r: 2 + Math.random() * 2.5,
        color,
        born: now,
        life: 480 + Math.random() * 340,
      });
    }
  }

  function recomputeMyReach() {
    const gs = latestRoom?.gameState;
    const dist = new Map();
    const bloomSafe = new Set();
    const bloomCool = new Set();
    let hall = null;

    if (!gs) {
      myReach = { dist, bloomSafe, bloomCool, hall };
      return;
    }

    for (let y = 0; y < gs.height; y++) {
      for (let x = 0; x < gs.width; x++) {
        const t = gs.grid[y][x];
        if (!t) continue;
        if (t.ownerId === playerId && t.type === "hall") hall = { x, y };
        if (t.type === "bloom" && (!t.ownerId || t.ownerId === playerId)) {
          const coolR = gs.terrain[y][x] === "fertile" ? 2 : 1;
          const reachR = gs.terrain[y][x] === "fertile" ? 3 : 2;
          for (let dy = -reachR; dy <= reachR; dy++) {
            for (let dx = -reachR; dx <= reachR; dx++) {
              const md = Math.abs(dx) + Math.abs(dy);
              if (md <= reachR && inBounds(gs, x + dx, y + dy)) {
                bloomSafe.add(`${x + dx},${y + dy}`);
                if (md <= coolR) bloomCool.add(`${x + dx},${y + dy}`);
              }
            }
          }
        }
      }
    }

    if (hall) {
      const q = [{ x: hall.x, y: hall.y, d: 0 }];
      dist.set(`${hall.x},${hall.y}`, 0);
      for (let y = 0; y < gs.height; y++) {
        for (let x = 0; x < gs.width; x++) {
          const t = gs.grid[y][x];
          if (t?.ownerId === playerId && t.isOutpost) {
            dist.set(`${x},${y}`, 2);
            q.push({ x, y, d: 2 });
          }
        }
      }
      while (q.length > 0) {
        q.sort((a, b) => a.d - b.d);
        const cur = q.shift();
        if (cur.d > (dist.get(`${cur.x},${cur.y}`) ?? Infinity)) continue;
        if (cur.d >= ROAD_REACH_LIMIT + 3) continue;
        for (const [dx, dy] of DIRS) {
          const nx = cur.x + dx;
          const ny = cur.y + dy;
          if (!inBounds(gs, nx, ny)) continue;
          const nt = gs.grid[ny][nx];
          if (!nt || nt.ownerId !== playerId) continue;
          const step = nt.type === "road" || nt.type === "hall" ? 1 : 2;
          const nd = cur.d + step;
          const k = `${nx},${ny}`;
          if (nd < (dist.get(k) ?? Infinity)) {
            dist.set(k, nd);
            q.push({ x: nx, y: ny, d: nd });
          }
        }
      }
    }

    myReach = { dist, bloomSafe, bloomCool, hall };
  }

  // Check if placing a Build at (x,y) completes a road-connected 2x2 Citadel!
  function completesCitadelAt(gs, x, y) {
    const offsets = [
      [0, 0],
      [-1, 0],
      [0, -1],
      [-1, -1],
    ];
    for (const [ox, oy] of offsets) {
      const bx = x + ox;
      const by = y + oy;
      if (bx < 0 || by < 0 || bx >= gs.width - 1 || by >= gs.height - 1) continue;
      let ok = true;
      let hasRoad = false;
      for (let dy = 0; dy <= 1 && ok; dy++) {
        for (let dx = 0; dx <= 1; dx++) {
          const cx = bx + dx;
          const cy = by + dy;
          for (const [rdx, rdy] of DIRS) {
            const nx = cx + rdx;
            const ny = cy + rdy;
            if (inBounds(gs, nx, ny)) {
              const nt = gs.grid[ny][nx];
              if (nt?.ownerId === playerId && (nt.type === "road" || nt.type === "hall")) {
                hasRoad = true;
              }
            }
          }
          if (cx === x && cy === y) continue;
          const t = gs.grid[cy][cx];
          if (!t || t.ownerId !== playerId || t.type !== "build" || t.citadelCorner) {
            ok = false;
            break;
          }
        }
      }
      if (ok && hasRoad) return { bx, by };
    }
    return null;
  }

  function previewPlacement(x, y, tool) {
    const gs = latestRoom?.gameState;
    if (!gs) return { ok: false, stable: true, citadelBox: null };
    const under = gs.terrain[y][x];
    const cell = gs.grid[y][x];

    if (!hasMyHall()) {
      let tooClose = false;
      for (let gy = 0; gy < gs.height && !tooClose; gy++) {
        for (let gx = 0; gx < gs.width; gx++) {
          if (gs.grid[gy][gx]?.type === "hall" && Math.abs(gx - x) + Math.abs(gy - y) < (gs.minHallDist || MIN_HALL_DIST)) {
            tooClose = true;
            break;
          }
        }
      }
      const ok =
        !tooClose &&
        under !== "water" &&
        !(cell && (cell.ownerId || cell.type === "star" || cell.type === "freetown"));
      return {
        ok,
        stable: true,
        citadelBox: null,
        tag: ok ? "🏛 Found City (+5)" : tooClose ? "× Too close to rival Hall" : "",
      };
    }

    if (tool === "demolish") {
      return {
        ok: Boolean(cell && cell.ownerId === playerId && cell.type !== "hall"),
        stable: true,
        citadelBox: null,
      };
    }

    // Helper: already trade-linked with another owner?
    const isLinkedWith = (otherId) =>
      (gs.tradeEdges || []).some((te) => {
        const a = gs.grid[te.y1]?.[te.x1]?.ownerId;
        const b = gs.grid[te.y2]?.[te.x2]?.ownerId;
        return (a === playerId && b === otherId) || (b === playerId && a === otherId);
      });

    // Helper: diegetic inspect tag when hovering existing/special tiles
    const inspectTag = () => {
      if (cell?.type === "star") return { tag: "★ Starfall · Connect 🛣 (+20)", color: "#fde047" };
      if (cell?.type === "freetown") return { tag: "⚑ Free Town · Connect 🛣 (+15)", color: "#c084fc" };
      if (cell?.ownerId === playerId && cell.overdense) {
        return { tag: "🔥 Overheating · Place 🌿 nearby", color: "#fb923c" };
      }
      if (cell?.ownerId === playerId && !cell.stable) {
        return { tag: "⚠ Unstable · Add 🛣 or 🌿", color: "#c084fc" };
      }
      if (cell?.citadelId) {
        return { tag: `✦ Citadel (${cell.bloomed ? "+20" : "+16"})`, color: "#fde047" };
      }
      if (cell?.type === "ruins") {
        return { tag: "✦ Ruins · Free salvage (+3)", color: "#e2e8f0" };
      }
      if (
        cell?.ownerId &&
        cell.ownerId !== playerId &&
        cell.stable &&
        (cell.type === "road" || cell.type === "hall") &&
        !isLinkedWith(cell.ownerId)
      ) {
        const embSec = gs.myEmbargoes?.[cell.ownerId];
        if (embSec) return { tag: `⛔ Trade embargo (${embSec}s)`, color: "#f87171" };
        return { tag: "🤝 Rival road · Connect 🛣 (+15)", color: "#fde047" };
      }
      return null;
    };

    const touchesOwnStable =
      cell?.ownerId === playerId ||
      DIRS.some(([dx, dy]) => {
        const nx = x + dx;
        const ny = y + dy;
        return inBounds(gs, nx, ny) && gs.grid[ny][nx]?.ownerId === playerId && gs.grid[ny][nx]?.stable;
      });

    if (under === "water" && tool !== "road") {
      return {
        ok: false,
        stable: true,
        citadelBox: null,
        tag: touchesOwnStable ? "≈ Water · Use 🛣 Bridge (+2)" : "",
        tagColor: "#38bdf8",
      };
    }
    if (cell && (cell.type === "hall" || cell.type === "star" || cell.type === "freetown")) {
      const info = inspectTag();
      return { ok: false, stable: true, citadelBox: null, tag: info?.tag || "", tagColor: info?.color };
    }
    if (cell && cell.ownerId === playerId && cell.type === tool) {
      const info = inspectTag();
      return { ok: false, stable: true, citadelBox: null, tag: info?.tag || "", tagColor: info?.color };
    }
    if (cell && cell.ownerId && cell.ownerId !== playerId && cell.stable) {
      const info = inspectTag();
      return { ok: false, stable: true, citadelBox: null, tag: info?.tag || "", tagColor: info?.color };
    }

    if (!touchesOwnStable) {
      const info = inspectTag();
      return { ok: false, stable: true, citadelBox: null, tag: info?.tag || "", tagColor: info?.color };
    }

    let bestD = Infinity;
    for (const [dx, dy] of DIRS) {
      const nd = myReach.dist.get(`${x + dx},${y + dy}`);
      if (nd !== undefined) {
        bestD = Math.min(bestD, nd + (tool === "road" ? 1 : 2));
      }
    }
    const limit =
      (tool === "road" ? ROAD_REACH_LIMIT : BASE_REACH) +
      (myReach.bloomSafe.has(`${x},${y}`) ? 4 : 0);
    const stable = tool === "bloom" || bestD <= limit;
    const citadelBox = tool === "build" ? completesCitadelAt(gs, x, y) : null;

    // Warn before clicking if placing a Build here would overheat (owner-scoped!)
    let willOverheat = false;
    if (tool === "build") {
      const adj = DIRS.map(([dx, dy]) => [x + dx, y + dy]).filter(([nx, ny]) => inBounds(gs, nx, ny));
      const ownAdjBuilds = adj.filter(
        ([nx, ny]) =>
          gs.grid[ny][nx]?.ownerId === playerId &&
          (gs.grid[ny][nx]?.type === "build" || gs.grid[ny][nx]?.type === "hall")
      ).length;
      const cooled =
        myReach.bloomCool.has(`${x},${y}`) ||
        adj.some(([nx, ny]) => gs.terrain[ny][nx] === "water");
      const touchesCitadel =
        Boolean(citadelBox) &&
        [
          [citadelBox.bx, citadelBox.by],
          [citadelBox.bx + 1, citadelBox.by],
          [citadelBox.bx, citadelBox.by + 1],
          [citadelBox.bx + 1, citadelBox.by + 1],
        ].some(([cx, cy]) =>
          DIRS.some(([dx, dy]) => {
            const nx = cx + dx;
            const ny = cy + dy;
            return inBounds(gs, nx, ny) && Boolean(gs.grid[ny][nx]?.citadelId) && gs.grid[ny][nx]?.ownerId === playerId;
          })
        );
      if (touchesCitadel || (!cooled && ownAdjBuilds >= 3)) willOverheat = true;
    }

    // Compute legible score preview & exact reason tags before clicking!
    const adj = DIRS.map(([dx, dy]) => [x + dx, y + dy]).filter(([nx, ny]) => inBounds(gs, nx, ny));
    const reasons = [];
    let estPts = 0;

    if (tool === "build") {
      if (citadelBox) {
        // Rough fusion jump: 3 existing tiles upgrade (+2 each) + new tile (+4..5)
        estPts = 10;
        reasons.push("✦ Citadel");
      } else {
        const nearRoad = adj.some(
          ([nx, ny]) =>
            gs.grid[ny][nx]?.ownerId === playerId &&
            (gs.grid[ny][nx]?.type === "road" || gs.grid[ny][nx]?.type === "hall")
        );
        const nearBloom = myReach.bloomCool.has(`${x},${y}`);
        const nearWater = adj.some(([nx, ny]) => gs.terrain[ny][nx] === "water");
        if (nearRoad) {
          estPts += 2;
          reasons.push("Road +2");
          if (nearBloom) {
            estPts += 0.75;
            reasons.push("Bloom +0.8");
          }
        } else {
          estPts += nearWater ? 1 : 0.5;
          reasons.push("no Road");
        }
        if (nearWater) {
          estPts += 1;
          reasons.push("Pier +1");
        }
      }
    } else if (tool === "road") {
      const touchesStar = adj.some(([nx, ny]) => gs.grid[ny][nx]?.type === "star");
      const touchesFree = adj.some(([nx, ny]) => gs.grid[ny][nx]?.type === "freetown");
      const touchesNewTrade = adj.some(([nx, ny]) => {
        const nt = gs.grid[ny][nx];
        return (
          nt &&
          nt.ownerId &&
          nt.ownerId !== playerId &&
          nt.stable &&
          (nt.type === "road" || nt.type === "hall") &&
          !isLinkedWith(nt.ownerId) &&
          !(gs.myEmbargoes?.[nt.ownerId] > 0)
        );
      });
      const embargoHit = adj
        .map(([nx, ny]) => gs.grid[ny][nx])
        .find(
          (nt) =>
            nt &&
            nt.ownerId &&
            nt.ownerId !== playerId &&
            nt.stable &&
            (nt.type === "road" || nt.type === "hall") &&
            (gs.myEmbargoes?.[nt.ownerId] || 0) > 0
        );
      if (touchesStar) {
        estPts += 20;
        reasons.push("★ Star");
      } else if (touchesFree) {
        estPts += 15;
        reasons.push("⚑ Federate");
      } else if (touchesNewTrade) {
        estPts += 15;
        reasons.push("🤝 Trade");
      } else if (embargoHit) {
        reasons.push(`⛔ ${gs.myEmbargoes[embargoHit.ownerId]}s`);
      }
      if (under === "water") {
        estPts += 2;
        reasons.push("≈ Bridge");
      } else {
        estPts += 0.5;
      }
    } else if (tool === "bloom") {
      const adjOwnBuilds = adj.filter(
        ([nx, ny]) =>
          gs.grid[ny][nx]?.ownerId === playerId &&
          (gs.grid[ny][nx]?.type === "build" || gs.grid[ny][nx]?.type === "hall")
      ).length;
      const base = adjOwnBuilds > 0 ? (under === "fertile" ? 3 : 2) : 0.5;
      estPts += base;
      // Count newly boosted own builds inside cool radius
      const coolR = under === "fertile" ? 2 : 1;
      let boosted = 0;
      for (let dy = -coolR; dy <= coolR; dy++) {
        for (let dx = -coolR; dx <= coolR; dx++) {
          if (Math.abs(dx) + Math.abs(dy) > coolR) continue;
          const nx = x + dx;
          const ny = y + dy;
          if (!inBounds(gs, nx, ny)) continue;
          const nt = gs.grid[ny][nx];
          if (nt?.ownerId === playerId && nt.type === "build" && !nt.bloomed) {
            boosted++;
            estPts += nt.citadelId ? 1 : nt.supported ? 0.75 : 0;
          }
        }
      }
      if (under === "fertile" && adjOwnBuilds > 0) reasons.push("Fertile");
      if (boosted > 0) reasons.push(`boosts ${boosted}`);
      else if (adjOwnBuilds === 0) reasons.push("no 🏠");
    }

    if (cell?.type === "ruins") {
      estPts += 3;
      reasons.push("FREE");
    }

    const fmtPts = Number.isInteger(estPts) ? `${estPts}` : estPts.toFixed(1);
    let tag = "";
    if (willOverheat) tag = "🔥 Overheat!";
    else if (!stable) tag = "⚠ Too far";
    else tag = `+${fmtPts}${reasons.length ? ` (${reasons.join(" · ")})` : ""}`;

    return { ok: true, stable, citadelBox, willOverheat, tag };
  }

  // Spawn / step ambient living road caravans & river boats (purely visual, derived from live grid!)
  function stepAmbientLife(gs, dt) {
    // 1. Road caravans: bright GOLD trade caravans near active Trade Edges, subtle traffic elsewhere
    if (caravans.length < 14 && Math.random() < 0.14) {
      const tradeEdges = gs.tradeEdges || [];
      if (tradeEdges.length > 0 && Math.random() < 0.65) {
        const te = tradeEdges[Math.floor(Math.random() * tradeEdges.length)];
        const flip = Math.random() < 0.5;
        const sx = flip ? te.x1 : te.x2;
        const sy = flip ? te.y1 : te.y2;
        const tx = flip ? te.x2 : te.x1;
        const ty = flip ? te.y2 : te.y1;
        caravans.push({
          x: sx,
          y: sy,
          tx,
          ty,
          px: sx,
          py: sy,
          t: 0,
          isTrade: true,
          color: "#fde047",
          hops: 5 + Math.floor(Math.random() * 4),
        });
      } else {
        const roadCells = [];
        for (let y = 0; y < gs.height; y++) {
          for (let x = 0; x < gs.width; x++) {
            const t = gs.grid[y][x];
            if (t && (t.type === "road" || t.type === "hall") && t.ownerId) roadCells.push(t);
          }
        }
        if (roadCells.length > 0) {
          const start = roadCells[Math.floor(Math.random() * roadCells.length)];
          const opts = DIRS.map(([dx, dy]) => [start.x + dx, start.y + dy]).filter(([nx, ny]) => {
            if (!inBounds(gs, nx, ny)) return false;
            const nt = gs.grid[ny][nx];
            return nt && (nt.type === "road" || nt.type === "hall");
          });
          if (opts.length > 0) {
            const [tx, ty] = opts[Math.floor(Math.random() * opts.length)];
            caravans.push({
              x: start.x,
              y: start.y,
              tx,
              ty,
              px: start.x,
              py: start.y,
              t: 0,
              isTrade: false,
              color: start.color || "#94a3b8",
              hops: 3 + Math.floor(Math.random() * 4),
            });
          }
        }
      }
    }

    for (let i = caravans.length - 1; i >= 0; i--) {
      const c = caravans[i];
      c.t += dt * 2.2;
      if (c.t >= 1) {
        c.px = c.x;
        c.py = c.y;
        c.x = c.tx;
        c.y = c.ty;
        c.t = 0;
        c.hops -= 1;
        if (c.hops <= 0) {
          caravans.splice(i, 1);
          continue;
        }
        const opts = DIRS.map(([dx, dy]) => [c.x + dx, c.y + dy]).filter(([nx, ny]) => {
          if (!inBounds(gs, nx, ny)) return false;
          if (nx === c.px && ny === c.py) return false;
          const nt = gs.grid[ny][nx];
          return nt && (nt.type === "road" || nt.type === "hall");
        });
        if (opts.length === 0) {
          caravans.splice(i, 1);
          continue;
        }
        const [nx, ny] = opts[Math.floor(Math.random() * opts.length)];
        c.tx = nx;
        c.ty = ny;
      }
    }

    // 2. River boats spawned when at least 1 waterfront pier exists
    let hasPier = false;
    for (let y = 0; y < gs.height && !hasPier; y++) {
      for (let x = 0; x < gs.width; x++) {
        if (gs.grid[y][x]?.isPier) {
          hasPier = true;
          break;
        }
      }
    }
    if (hasPier && boats.length < 4 && Math.random() < 0.03) {
      const riverTop = [];
      for (let x = 0; x < gs.width; x++) {
        if (gs.terrain[0][x] === "water") riverTop.push(x);
      }
      if (riverTop.length > 0) {
        const sx = riverTop[Math.floor(Math.random() * riverTop.length)];
        boats.push({ x: sx, y: 0, tx: sx, ty: 1, t: 0 });
      }
    }
    for (let i = boats.length - 1; i >= 0; i--) {
      const b = boats[i];
      b.t += dt * 0.7;
      if (b.t >= 1) {
        b.x = b.tx;
        b.y = b.ty;
        b.t = 0;
        if (b.y >= gs.height - 1) {
          boats.splice(i, 1);
          continue;
        }
        const nextRow = [b.x, b.x - 1, b.x + 1].filter(
          (nx) => inBounds(gs, nx, b.y + 1) && gs.terrain[b.y + 1][nx] === "water"
        );
        if (nextRow.length === 0) {
          boats.splice(i, 1);
          continue;
        }
        b.tx = nextRow[Math.floor(Math.random() * nextRow.length)];
        b.ty = b.y + 1;
      }
    }
  }

  function formatClock(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return `${m}:${rem < 10 ? "0" : ""}${rem}`;
  }

  function renderTopHud() {
    const me = myStats();
    const gs = latestRoom?.gameState;
    if (!gs) return;

    if (hudClockEl) {
      const pausedIdle = gs.paused && gs.pauseReason === "idle" && gs.phase === "playing";
      const urgent = !gs.paused && gs.roundStarted && gs.secondsLeft <= 20 && gs.phase === "playing";
      hudClockEl.className = `hud-clock ${urgent ? "urgent" : pausedIdle ? "paused" : ""}`;
      const clk = gs.roundStarted ? formatClock(gs.secondsLeft) : "3:00";
      hudClockEl.textContent = pausedIdle ? `⏸ ${clk}` : clk;
      hudClockEl.title = pausedIdle
        ? "Paused due to inactivity — click any tile to resume"
        : `Round ${gs.round || 1} — First to ${gs.winScore} 👑 or highest at 0:00 wins`;
    }

    if (hudGoalEl) {
      const target = gs.winScore || 200;
      const myScore = me?.score || 0;
      const leaderScore = gs.leaderboard[0]?.score || 0;
      const myPct = Math.min(100, Math.round((myScore / target) * 100));
      const leadPct = Math.min(100, Math.round((leaderScore / target) * 100));
      const myColor = me?.color || "#38bdf8";
      const myRank = me ? gs.leaderboard.findIndex((b) => b.id === playerId) + 1 : 0;

      const bd = gs.myBreakdown;
      const fmt = (v) => (Number.isInteger(v) ? v : Number(v).toFixed(1));
      const receiptRows = bd
        ? [
            ["🏛 Hall", bd.hall],
            ["✦ Citadels", bd.citadels],
            ["🏠 Builds", bd.builds],
            ["≈ Piers", bd.piers],
            ["🌿 Blooms", bd.blooms],
            ["🛣 Roads & Bridges", bd.roads],
            ["🤝 Trade Links", bd.trade],
            ["🪙 Trade Income", bd.tradePulses],
            ["★ Starfalls", bd.stars],
            ["⚑ Federations", bd.feds],
            ["✦ Salvage", bd.salvage],
            ["🔥 Overheats", bd.overheats],
          ]
            .filter(([, val]) => val !== 0)
            .map(
              ([lbl, val]) =>
                `<div class="receipt-row"><span>${lbl}</span><strong class="${val < 0 ? "neg" : ""}">${val > 0 ? "+" : ""}${fmt(val)}</strong></div>`
            )
            .join("")
        : "";

      hudGoalEl.innerHTML = `
        <div class="goal-wrap">
          <div class="goal-meta">
            ${myRank ? `<span class="goal-rank">#${myRank}</span>` : ""}
            <strong>${myScore}</strong>
            <span class="goal-target">/ ${target} 👑</span>
          </div>
          <div class="goal-track">
            <div class="goal-fill" style="width:${myPct}%;background:${myColor}"></div>
            ${leaderScore > myScore ? `<div class="goal-leader" style="left:${leadPct}%" title="Leader: ${leaderScore}"></div>` : ""}
          </div>
          ${receiptRows ? `<div class="score-receipt"><div class="receipt-title">Score Breakdown</div>${receiptRows}</div>` : ""}
        </div>
      `;
    }

    if (chargePipsEl) {
      chargePipsEl.classList.toggle("gridlocked", Boolean(gs.myGridlocked));
      chargePipsEl.title = gs.myGridlocked
        ? "Gridlocked! Connect Builds with Roads or Blooms to restore full build speed"
        : "Build Charges";
    }

    if (botBtnEl) {
      const canAdd = gs.botCount < gs.maxBots;
      botBtnEl.disabled = !canAdd;
      botBtnEl.textContent = gs.botCount > 0 ? `+🤖 (${gs.botCount})` : "+🤖";
      botBtnEl.title = canAdd ? "Invite an AI neighbor" : "Max AI neighbors active";
    }

    if (diffBtnEl) {
      const diff = gs.aiDifficulty || "normal";
      const label = diff === "apex" ? "Apex" : diff === "chill" ? "Chill" : "Normal";
      diffBtnEl.className = `btn-icon diff-pill diff-${diff}`;
      diffBtnEl.textContent = `AI: ${label}`;
      diffBtnEl.title =
        "AI Difficulty — Chill (relaxed) · Normal (balanced) · Apex (evolved v4 champion). Click to switch.";
    }

    if (starAlertEl) {
      if (gs.phase === "playing" && gs.paused && gs.pauseReason === "waiting") {
        starAlertEl.textContent = "🏛 Click any dry land tile to start the round";
        starAlertEl.className = "star-alert waiting";
      } else if (gs.phase === "playing" && gs.paused && gs.pauseReason === "idle") {
        starAlertEl.textContent = "⏸ Paused (idle) — place any tile to resume";
        starAlertEl.className = "star-alert paused";
      } else if (gs.pendingStar && gs.phase === "playing") {
        starAlertEl.textContent = "★ Starfall incoming — connect a Road (+20)!";
        starAlertEl.className = "star-alert";
      } else if (gs.starSoon && gs.phase === "playing") {
        starAlertEl.textContent = "★ Starfall soon — save charges";
        starAlertEl.className = "star-alert soon";
      } else {
        starAlertEl.className = "star-alert hidden";
      }
    }
  }

  function renderPodium() {
    const gs = latestRoom?.gameState;
    if (!podiumEl || !gs) return;
    if (gs.phase !== "podium") {
      podiumEl.classList.add("hidden");
      return;
    }
    podiumEl.classList.remove("hidden");
    const w = gs.winner;
    const medals = ["🥇", "🥈", "🥉"];
    const rows = gs.leaderboard
      .slice(0, 6)
      .map((b, i) => {
        const badges = [
          b.citadels ? `✦${b.citadels}` : "",
          b.tradeLinks ? `🤝${b.tradeLinks}` : "",
          b.stars ? `★${b.stars}` : "",
          b.federations ? `⚑${b.federations}` : "",
          b.overheats ? `🔥${b.overheats}` : "",
        ]
          .filter(Boolean)
          .join(" ");
        return `
          <div class="podium-row ${b.id === playerId ? "me" : ""}">
            <span class="podium-medal">${medals[i] || `#${i + 1}`}</span>
            <span class="player-swatch" style="background:${b.color}"></span>
            <span class="podium-name">${escapeHtml(b.name)}${b.isBot ? " 🤖" : ""}</span>
            <span class="podium-badges">${badges}</span>
            <strong class="podium-score">${b.score}</strong>
          </div>
        `;
      })
      .join("");

    const bd = gs.myBreakdown;
    let topSourceHtml = "";
    if (bd) {
      const cats = [
        ["✦ Citadels", bd.citadels],
        ["🏠 Builds", bd.builds],
        ["≈ Piers", bd.piers],
        ["🌿 Blooms", bd.blooms],
        ["🛣 Roads & Bridges", bd.roads],
        ["🤝 Trade Links", bd.trade + bd.tradePulses],
        ["★ Starfalls", bd.stars],
        ["⚑ Federations", bd.feds],
        ["✦ Salvage", bd.salvage],
      ].filter(([, v]) => v > 0);
      cats.sort((a, b) => b[1] - a[1]);
      if (cats.length > 0) {
        const [label, val] = cats[0];
        const fmt = Number.isInteger(val) ? val : val.toFixed(1);
        topSourceHtml = `<div class="podium-top-source">Your top source: <strong>${label} (+${fmt})</strong></div>`;
      }
    }

    podiumEl.innerHTML = `
      <div class="podium-card">
        <div class="podium-kicker">ROUND ${gs.round || 1} COMPLETE · ${gs.winReason === "score" ? `${gs.winScore} 👑 REACHED` : "TIME UP"}${gs.winTiebreak ? ` · TIEBREAK: ${escapeHtml(gs.winTiebreak)}` : ""}</div>
        <h2 class="podium-winner" style="color:${w?.color || "#fde047"}">👑 ${escapeHtml(w?.name || "Draw")}</h2>
        <div class="podium-list">${rows}</div>
        ${topSourceHtml}
        <div class="podium-actions">
          <button id="podium-next-btn" class="btn primary">Next Round</button>
          <button id="podium-history-btn" class="btn secondary sm" title="View all-time results">🏆 History</button>
          <span class="muted">Auto-starting in ${gs.podiumSecondsLeft}s</span>
        </div>
      </div>
    `;
    podiumEl.querySelector("#podium-next-btn")?.addEventListener("click", () => {
      sendAction({ type: "next_round" });
    });
    podiumEl.querySelector("#podium-history-btn")?.addEventListener("click", () => {
      toggleHistory(true);
    });
  }

  function renderToolbar() {
    if (!toolbarEl) return;
    toolbarEl.innerHTML = "";
    for (const t of TOOLS) {
      const btn = document.createElement("button");
      btn.className = `sprawl-tool ${selectedTool === t.id ? "active" : ""}`;
      btn.innerHTML = `
        <span class="sprawl-tool-tip">${t.tip}</span>
        <span class="sprawl-tool-dot" style="background:${t.swatch}"></span>
        <span class="sprawl-tool-name">${t.label}</span>
        <kbd>${t.key}</kbd>
      `;
      btn.addEventListener("click", () => {
        selectedTool = t.id;
        renderToolbar();
      });
      toolbarEl.appendChild(btn);
    }
  }

  function renderLeaderboard() {
    const gs = latestRoom?.gameState;
    if (!gs || !leaderboardEl) return;
    if (goalLabelEl) goalLabelEl.textContent = `👑 ${gs.winScore || 200}`;
    renderTopHud();
    renderPodium();

    leaderboardEl.innerHTML = "";
    const target = gs.winScore || 200;
    gs.leaderboard.forEach((b, i) => {
      const pct = Math.min(100, Math.max(4, Math.round((b.score / target) * 100)));
      const icons = [
        b.citadels ? `✦${b.citadels}` : "",
        b.tradeLinks ? `🤝${b.tradeLinks}` : "",
        b.stars ? `★${b.stars}` : "",
        b.federations ? `⚑${b.federations}` : "",
      ]
        .filter(Boolean)
        .join(" ");
      const row = document.createElement("div");
      row.className = `lb-chip ${b.id === playerId ? "me" : ""}`;
      row.innerHTML = `
        <div class="lb-row-top">
          <span class="lb-rank">${i === 0 && b.score > 0 ? "👑" : i + 1}</span>
          <span class="player-swatch" style="background:${b.color}"></span>
          <span class="lb-name">${escapeHtml(b.name)}${b.isBot ? " 🤖" : ""}</span>
          <strong class="lb-score">${b.score}</strong>
        </div>
        <div class="lb-bar"><div style="width:${pct}%;background:${b.color}"></div></div>
        ${icons ? `<div class="lb-icons">${icons}</div>` : ""}
      `;
      leaderboardEl.appendChild(row);
    });

    if (eventsEl) {
      const evs = gs.events || [];
      eventsEl.innerHTML =
        evs.length === 0
          ? `<div class="ev-empty">Found a city to begin</div>`
          : evs
              .slice(0, 10)
              .map(
                (e) =>
                  `<div class="ev-row" style="border-left-color:${e.color || "#475569"}"><span class="ev-ico">${e.icon || "•"}</span><span>${escapeHtml(e.text)}</span></div>`
              )
              .join("");
    }
  }

  function updateChargePips() {
    if (!chargePipsEl) return;
    const { count, progress } = liveCharges();
    const pips = chargePipsEl.children;
    for (let i = 0; i < pips.length; i++) {
      const fill = pips[i].firstElementChild;
      if (i < count) {
        fill.style.width = "100%";
        pips[i].classList.add("ready");
      } else if (i === count) {
        fill.style.width = `${Math.round(progress * 100)}%`;
        pips[i].classList.remove("ready");
      } else {
        fill.style.width = "0%";
        pips[i].classList.remove("ready");
      }
    }
  }

  function cellFromEvent(ev) {
    const rect = canvas.getBoundingClientRect();
    const gs = latestRoom?.gameState;
    if (!gs || rect.width === 0) return null;
    const x = Math.floor(((ev.clientX - rect.left) / rect.width) * gs.width);
    const y = Math.floor(((ev.clientY - rect.top) / rect.height) * gs.height);
    return inBounds(gs, x, y) ? { x, y } : null;
  }

  function isRoadLike(gs, x, y) {
    if (!inBounds(gs, x, y)) return false;
    const t = gs.grid[y][x];
    return Boolean(t && (t.type === "road" || t.type === "hall"));
  }

  function drawTerrainTile(gs, under, px, py, x, y, now) {
    if (under === "water") {
      const wave = 0.05 * Math.sin(now / 700 + x * 0.6 + y * 0.5);
      ctx2d.fillStyle = `rgba(24, 92, 142, ${0.9 + wave})`;
      ctx2d.fillRect(px, py, CELL, CELL);
      // Soft sandy/foam shoreline where water meets dry land
      ctx2d.fillStyle = "rgba(186, 230, 253, 0.24)";
      if (y > 0 && gs.terrain[y - 1][x] !== "water") ctx2d.fillRect(px, py, CELL, 2);
      if (y < gs.height - 1 && gs.terrain[y + 1][x] !== "water") ctx2d.fillRect(px, py + CELL - 2, CELL, 2);
      if (x > 0 && gs.terrain[y][x - 1] !== "water") ctx2d.fillRect(px, py, 2, CELL);
      if (x < gs.width - 1 && gs.terrain[y][x + 1] !== "water") ctx2d.fillRect(px + CELL - 2, py, 2, CELL);
      ctx2d.fillStyle = "rgba(186, 230, 253, 0.2)";
      ctx2d.fillRect(px + 6, py + 11 + Math.sin(now / 550 + y) * 1.4, 11, 2);
      ctx2d.fillRect(px + 16, py + 23, 9, 2);
    } else if (under === "fertile") {
      ctx2d.fillStyle = "#1b3324";
      ctx2d.fillRect(px, py, CELL, CELL);
      ctx2d.fillStyle = "rgba(163, 230, 53, 0.16)";
      ctx2d.fillRect(px + 6, py + 9, 3, 2);
      ctx2d.fillRect(px + 22, py + 16, 3, 2);
      ctx2d.fillRect(px + 12, py + 25, 4, 2);
    } else {
      ctx2d.fillStyle = (x + y) % 2 === 0 ? "#16202e" : "#141d2a";
      ctx2d.fillRect(px, py, CELL, CELL);
    }
  }

  function drawCitadel(px, py, color, now) {
    const w = CELL * 2;
    const h = CELL * 2;
    const cx = px + w / 2;
    const cy = py + h / 2;
    const glow = 0.15 + 0.1 * Math.sin(now / 450);

    // Warm golden aura
    ctx2d.fillStyle = `rgba(251, 191, 36, ${glow})`;
    ctx2d.fillRect(px + 2, py + 2, w - 4, h - 4);

    // Fortress base
    ctx2d.fillStyle = "#e2e8f0";
    ctx2d.fillRect(px + 10, py + 24, w - 20, h - 32);

    // Corner turrets
    ctx2d.fillStyle = "#cbd5e1";
    ctx2d.fillRect(px + 8, py + 18, 12, h - 26);
    ctx2d.fillRect(px + w - 20, py + 18, 12, h - 26);

    // Central soaring golden spire
    ctx2d.fillStyle = "#f59e0b";
    ctx2d.beginPath();
    ctx2d.moveTo(cx - 14, py + 26);
    ctx2d.lineTo(cx, py + 5);
    ctx2d.lineTo(cx + 14, py + 26);
    ctx2d.closePath();
    ctx2d.fill();

    // Turret roofs in player color
    ctx2d.fillStyle = color;
    ctx2d.fillRect(px + 7, py + 15, 14, 5);
    ctx2d.fillRect(px + w - 21, py + 15, 14, 5);
    ctx2d.fillRect(cx + 1, py + 5, 10, 5);

    // Glowing golden windows & arch
    ctx2d.fillStyle = "#fde047";
    ctx2d.fillRect(cx - 7, py + 32, 4, 5);
    ctx2d.fillRect(cx + 3, py + 32, 4, 5);
    ctx2d.fillStyle = "#1e293b";
    ctx2d.fillRect(cx - 4, py + 44, 8, 12);
  }

  function drawSingleTile(gs, t, under, px, py, now, ghost = false) {
    ctx2d.save();
    if (ghost) ctx2d.globalAlpha = 0.62;
    const cx = px + CELL / 2;
    const cy = py + CELL / 2;

    if (t.type === "ruins") {
      ctx2d.fillStyle = "#475569";
      ctx2d.fillRect(px + 6, py + 8, 8, 8);
      ctx2d.fillRect(px + 18, py + 18, 9, 9);
      ctx2d.fillRect(px + 8, py + 21, 6, 6);
      // Shimmering salvage glint
      const glint = 0.4 + 0.5 * Math.sin(now / 400 + t.x + t.y);
      ctx2d.fillStyle = `rgba(52, 211, 153, ${glint})`;
      ctx2d.fillRect(px + 14, py + 12, 3, 3);
      ctx2d.restore();
      return;
    }

    if (t.type === "star") {
      const spin = now / 700;
      const pulse = 1 + 0.16 * Math.sin(now / 260);
      // Wide pulsing beacon ring so players spot Starfalls immediately
      const halo = 11 + ((now / 30) % 14);
      ctx2d.strokeStyle = `rgba(253, 224, 71, ${Math.max(0, 0.55 - halo / 46)})`;
      ctx2d.lineWidth = 1.6;
      ctx2d.beginPath();
      ctx2d.arc(cx, cy, halo, 0, Math.PI * 2);
      ctx2d.stroke();

      ctx2d.fillStyle = "rgba(253, 224, 71, 0.24)";
      ctx2d.beginPath();
      ctx2d.arc(cx, cy, 13 * pulse, 0, Math.PI * 2);
      ctx2d.fill();

      ctx2d.save();
      ctx2d.translate(cx, cy);
      ctx2d.rotate(spin);
      ctx2d.fillStyle = "#fde047";
      ctx2d.beginPath();
      for (let i = 0; i < 8; i++) {
        const r = i % 2 === 0 ? 11 : 4.5;
        const a = (Math.PI * i) / 4;
        if (i === 0) ctx2d.moveTo(Math.cos(a) * r, Math.sin(a) * r);
        else ctx2d.lineTo(Math.cos(a) * r, Math.sin(a) * r);
      }
      ctx2d.closePath();
      ctx2d.fill();
      ctx2d.restore();
      ctx2d.restore();
      return;
    }

    if (t.type === "freetown") {
      ctx2d.fillStyle = "rgba(192, 132, 252, 0.22)";
      ctx2d.fillRect(px + 1, py + 1, CELL - 2, CELL - 2);
      ctx2d.fillStyle = "#f1f5f9";
      ctx2d.fillRect(px + 8, py + 15, CELL - 16, CELL - 19);
      ctx2d.fillStyle = "#c084fc";
      ctx2d.beginPath();
      ctx2d.moveTo(px + 5, py + 16);
      ctx2d.lineTo(cx, py + 6);
      ctx2d.lineTo(px + CELL - 5, py + 16);
      ctx2d.closePath();
      ctx2d.fill();
      // Fluttering rogue pennant
      ctx2d.fillStyle = "#e9d5ff";
      ctx2d.fillRect(cx, py + 4, 6 + Math.sin(now / 250 + t.x) * 1.5, 3);
      ctx2d.restore();
      return;
    }

    if (t.type === "bloom") {
      const sway = Math.sin(now / 700 + t.x * 0.9 + t.y) * 1;
      ctx2d.fillStyle = "rgba(16, 185, 129, 0.28)";
      ctx2d.fillRect(px + 2, py + 2, CELL - 4, CELL - 4);
      ctx2d.fillStyle = "#059669";
      ctx2d.beginPath();
      ctx2d.arc(px + 12 + sway, py + 14, 6, 0, Math.PI * 2);
      ctx2d.arc(px + 22 - sway, py + 19, 6.5, 0, Math.PI * 2);
      ctx2d.arc(px + 14, py + 23, 5, 0, Math.PI * 2);
      ctx2d.fill();
      ctx2d.fillStyle = "#6ee7b7";
      ctx2d.beginPath();
      ctx2d.arc(px + 11 + sway, py + 12, 3, 0, Math.PI * 2);
      ctx2d.arc(px + 21 - sway, py + 17, 3, 0, Math.PI * 2);
      ctx2d.fill();
      // Tiny blossom petals
      ctx2d.fillStyle = "#f472b6";
      ctx2d.fillRect(px + 17, py + 11, 2.5, 2.5);
      ctx2d.fillRect(px + 10, py + 21, 2.5, 2.5);
      ctx2d.restore();
      return;
    }

    if (t.type === "road") {
      const isBridge = under === "water";
      const n = isRoadLike(gs, t.x, t.y - 1);
      const s = isRoadLike(gs, t.x, t.y + 1);
      const e = isRoadLike(gs, t.x + 1, t.y);
      const w = isRoadLike(gs, t.x - 1, t.y);
      const hasAnyRoad = n || s || e || w;

      if (!hasAnyRoad && !isBridge) {
        // Standalone road renders as a cozy cobbled town plaza
        ctx2d.fillStyle = "#475569";
        ctx2d.fillRect(px + 6, py + 6, CELL - 12, CELL - 12);
        ctx2d.fillStyle = "#94a3b8";
        ctx2d.fillRect(px + 9, py + 9, 6, 6);
        ctx2d.fillRect(px + 19, py + 9, 6, 6);
        ctx2d.fillRect(px + 9, py + 19, 6, 6);
        ctx2d.fillRect(px + 19, py + 19, 6, 6);
        ctx2d.restore();
        return;
      }

      ctx2d.fillStyle = isBridge ? "#a8713e" : "#64748b";
      const rw = 10;
      ctx2d.fillRect(cx - rw / 2, cy - rw / 2, rw, rw);
      if (n) ctx2d.fillRect(cx - rw / 2, py, rw, CELL / 2);
      if (s) ctx2d.fillRect(cx - rw / 2, cy, rw, CELL / 2);
      if (w) ctx2d.fillRect(px, cy - rw / 2, CELL / 2, rw);
      if (e) ctx2d.fillRect(cx, cy - rw / 2, CELL / 2, rw);

      ctx2d.fillStyle = isBridge ? "#f5d0a9" : "#cbd5e1";
      ctx2d.fillRect(cx - 1.5, cy - 1.5, 3, 3);
      ctx2d.restore();
      return;
    }

    if (t.type === "hall") {
      // Subtle warm capital lantern glow so every player spots their Town Hall instantly
      const glow = 0.2 + 0.08 * Math.sin(now / 500);
      ctx2d.fillStyle = `rgba(251, 191, 36, ${glow})`;
      ctx2d.beginPath();
      ctx2d.arc(cx, cy, 15, 0, Math.PI * 2);
      ctx2d.fill();

      ctx2d.fillStyle = "#fef3c7";
      ctx2d.fillRect(px + 6, py + 13, CELL - 12, CELL - 17);
      ctx2d.fillStyle = "#f59e0b";
      ctx2d.beginPath();
      ctx2d.moveTo(px + 4, py + 14);
      ctx2d.lineTo(cx, py + 3);
      ctx2d.lineTo(px + CELL - 4, py + 14);
      ctx2d.closePath();
      ctx2d.fill();
      ctx2d.fillStyle = "#1e293b";
      ctx2d.fillRect(cx - 3, py + 20, 6, 10);
      ctx2d.fillStyle = t.color;
      ctx2d.fillRect(cx + 1, py + 3, 9, 5);
      ctx2d.restore();
      return;
    }

    if (t.type === "build") {
      const lv = t.level || 1;
      // Waterfront pier wood dock if touching water!
      if (t.isPier) {
        ctx2d.fillStyle = "#925e32";
        ctx2d.fillRect(px + 3, py + CELL - 8, CELL - 6, 5);
      }

      if (lv === 1) {
        // Cozy cottage
        ctx2d.fillStyle = "#e2e8f0";
        ctx2d.fillRect(px + 9, py + 16, CELL - 18, CELL - 21);
        ctx2d.fillStyle = t.color || "#38bdf8";
        ctx2d.beginPath();
        ctx2d.moveTo(px + 7, py + 17);
        ctx2d.lineTo(cx, py + 9);
        ctx2d.lineTo(px + CELL - 7, py + 17);
        ctx2d.closePath();
        ctx2d.fill();
        ctx2d.fillStyle = "#fde047";
        ctx2d.fillRect(cx - 2, py + 20, 4, 4);
      } else {
        // Taller village townhouse (Lv 2)
        ctx2d.fillStyle = "#f1f5f9";
        ctx2d.fillRect(px + 6, py + 12, CELL - 12, CELL - 16);
        ctx2d.fillStyle = t.bloomed ? "#34d399" : t.color || "#38bdf8";
        ctx2d.beginPath();
        ctx2d.moveTo(px + 4, py + 13);
        ctx2d.lineTo(cx, py + 4);
        ctx2d.lineTo(px + CELL - 4, py + 13);
        ctx2d.closePath();
        ctx2d.fill();
        ctx2d.fillStyle = "#fde047";
        ctx2d.fillRect(px + 10, py + 16, 4, 4);
        ctx2d.fillRect(px + 20, py + 16, 4, 4);
        ctx2d.fillRect(px + 10, py + 23, 4, 4);
        ctx2d.fillRect(px + 20, py + 23, 4, 4);
      }
      if (t.isOutpost) {
        ctx2d.fillStyle = "#fde047";
        ctx2d.fillRect(cx, py + 2, 7, 4);
      }
    }
    ctx2d.restore();
  }

  let lastFrame = performance.now();

  function draw() {
    rafId = requestAnimationFrame(draw);
    const now = performance.now();
    const dt = Math.min(0.05, (now - lastFrame) / 1000);
    lastFrame = now;

    updateChargePips();

    const gs = latestRoom?.gameState;
    if (!gs || !ctx2d) return;

    stepAmbientLife(gs, dt);

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const logicalW = gs.width * CELL;
    const logicalH = gs.height * CELL;
    if (canvas.width !== logicalW * dpr || canvas.height !== logicalH * dpr) {
      canvas.width = logicalW * dpr;
      canvas.height = logicalH * dpr;
    }
    ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);

    const pulse = 0.5 + 0.5 * Math.sin(now / 210);

    // 1. Terrain
    for (let y = 0; y < gs.height; y++) {
      for (let x = 0; x < gs.width; x++) {
        drawTerrainTile(gs, gs.terrain[y][x], x * CELL, y * CELL, x, y, now);
      }
    }

    // Subtle river boats
    for (const b of boats) {
      const bx = (b.x + (b.tx - b.x) * b.t) * CELL + CELL / 2;
      const by = (b.y + (b.ty - b.y) * b.t) * CELL + CELL / 2;
      ctx2d.fillStyle = "#fef3c7";
      ctx2d.beginPath();
      ctx2d.moveTo(bx, by - 5);
      ctx2d.lineTo(bx + 4, by + 3);
      ctx2d.lineTo(bx - 4, by + 3);
      ctx2d.closePath();
      ctx2d.fill();
      ctx2d.fillStyle = "#b45309";
      ctx2d.fillRect(bx - 4, by + 3, 8, 2.5);
    }

    // Subtle grid
    ctx2d.strokeStyle = "rgba(148, 163, 184, 0.07)";
    ctx2d.lineWidth = 1;
    for (let x = 0; x <= gs.width; x++) {
      ctx2d.beginPath();
      ctx2d.moveTo(x * CELL + 0.5, 0);
      ctx2d.lineTo(x * CELL + 0.5, logicalH);
      ctx2d.stroke();
    }
    for (let y = 0; y <= gs.height; y++) {
      ctx2d.beginPath();
      ctx2d.moveTo(0, y * CELL + 0.5);
      ctx2d.lineTo(logicalW, y * CELL + 0.5);
      ctx2d.stroke();
    }

    // 2. Soft buildable-frontier highlight (strictly adjacent to your stable territory!)
    if (hasMyHall()) {
      ctx2d.fillStyle = "rgba(255, 255, 255, 0.055)";
      for (let y = 0; y < gs.height; y++) {
        for (let x = 0; x < gs.width; x++) {
          if (gs.grid[y][x]?.ownerId === playerId) continue;
          if (gs.terrain[y][x] === "water" && selectedTool !== "road") continue;
          const adjOwnStable = DIRS.some(([dx, dy]) => {
            const nx = x + dx;
            const ny = y + dy;
            return inBounds(gs, nx, ny) && gs.grid[ny][nx]?.ownerId === playerId && gs.grid[ny][nx]?.stable;
          });
          if (adjOwnStable) {
            ctx2d.fillRect(x * CELL + 2, y * CELL + 2, CELL - 4, CELL - 4);
          }
        }
      }
    }

    // 3. Owned territory tints, single buildings, and outer borders
    for (let y = 0; y < gs.height; y++) {
      for (let x = 0; x < gs.width; x++) {
        const t = gs.grid[y][x];
        if (!t) continue;
        const px = x * CELL;
        const py = y * CELL;

        if (t.ownerId) {
          ctx2d.fillStyle = hexToRgba(t.color, 0.19);
          ctx2d.fillRect(px + 1, py + 1, CELL - 2, CELL - 2);
        }

        if (!t.citadelCorner) {
          drawSingleTile(gs, t, gs.terrain[y][x], px, py, now, false);
        }

        if (t.ownerId) {
          ctx2d.strokeStyle = t.color;
          ctx2d.lineWidth = t.type === "hall" ? 2.5 : 1.7;
          const edge = (x1, y1, x2, y2) => {
            ctx2d.beginPath();
            ctx2d.moveTo(x1, y1);
            ctx2d.lineTo(x2, y2);
            ctx2d.stroke();
          };
          if (y === 0 || gs.grid[y - 1][x]?.ownerId !== t.ownerId) edge(px + 1, py + 1, px + CELL - 1, py + 1);
          if (y === gs.height - 1 || gs.grid[y + 1][x]?.ownerId !== t.ownerId) edge(px + 1, py + CELL - 1, px + CELL - 1, py + CELL - 1);
          if (x === 0 || gs.grid[y][x - 1]?.ownerId !== t.ownerId) edge(px + 1, py + 1, px + 1, py + CELL - 1);
          if (x === gs.width - 1 || gs.grid[y][x + 1]?.ownerId !== t.ownerId) edge(px + CELL - 1, py + 1, px + CELL - 1, py + CELL - 1);
        }

        // Unstable decay pulse
        if (!t.stable && t.ownerId) {
          ctx2d.fillStyle = `rgba(192, 132, 252, ${0.15 + 0.28 * pulse})`;
          ctx2d.fillRect(px + 1, py + 1, CELL - 2, CELL - 2);
          for (let d = 0; d < 5; d++) {
            ctx2d.fillStyle = d < t.decay ? "#c084fc" : "rgba(15,23,42,0.65)";
            ctx2d.fillRect(px + 4 + d * 5.5, py + CELL - 5, 4, 3);
          }
        }

        // Overdense heat glow + 3-pip overheat warning bar
        if (t.overdense && t.heat > 0) {
          ctx2d.fillStyle = `rgba(251, 146, 60, ${0.18 + 0.3 * pulse})`;
          ctx2d.fillRect(px + 1, py + 1, CELL - 2, CELL - 2);
          for (let h = 0; h < 3; h++) {
            ctx2d.fillStyle = h < t.heat ? "#fb923c" : "rgba(15,23,42,0.7)";
            ctx2d.fillRect(px + 6 + h * 8, py + CELL - 5, 6, 3);
          }
        }
      }
    }

    // 4. Draw merged 2x2 Citadels on top!
    for (let y = 0; y < gs.height; y++) {
      for (let x = 0; x < gs.width; x++) {
        const t = gs.grid[y][x];
        if (t?.citadelCorner === "tl") {
          drawCitadel(x * CELL, y * CELL, t.color, now);
        }
      }
    }

    // 5. Glowing Trade Link bridges between players
    for (const te of gs.tradeEdges || []) {
      const mx = ((te.x1 + te.x2) / 2 + 0.5) * CELL;
      const my = ((te.y1 + te.y2) / 2 + 0.5) * CELL;
      ctx2d.fillStyle = `rgba(253, 224, 71, ${0.5 + 0.45 * pulse})`;
      ctx2d.beginPath();
      ctx2d.arc(mx, my, 4.5, 0, Math.PI * 2);
      ctx2d.fill();
    }

    // 6. Road traffic: bright gold Trade Caravans vs subtle local specks
    for (const c of caravans) {
      const cx = (c.x + (c.tx - c.x) * c.t) * CELL + CELL / 2;
      const cy = (c.y + (c.ty - c.y) * c.t) * CELL + CELL / 2;
      if (c.isTrade) {
        ctx2d.fillStyle = "rgba(253, 224, 71, 0.35)";
        ctx2d.beginPath();
        ctx2d.arc(cx, cy, 5.2, 0, Math.PI * 2);
        ctx2d.fill();
        ctx2d.fillStyle = "#fde047";
        ctx2d.beginPath();
        ctx2d.arc(cx, cy, 2.7, 0, Math.PI * 2);
        ctx2d.fill();
      } else {
        ctx2d.fillStyle = "rgba(226, 232, 240, 0.45)";
        ctx2d.beginPath();
        ctx2d.arc(cx, cy, 1.5, 0, Math.PI * 2);
        ctx2d.fill();
      }
    }

    // 7. Pending Starfall telegraph ring
    if (gs.pendingStar) {
      const sx = gs.pendingStar.x * CELL + CELL / 2;
      const sy = gs.pendingStar.y * CELL + CELL / 2;
      const ring = 8 + ((now / 12) % 18);
      ctx2d.strokeStyle = `rgba(253, 224, 71, ${1 - ring / 28})`;
      ctx2d.lineWidth = 2;
      ctx2d.beginPath();
      ctx2d.arc(sx, sy, ring, 0, Math.PI * 2);
      ctx2d.stroke();
      ctx2d.fillStyle = "#fde047";
      ctx2d.beginPath();
      ctx2d.arc(sx, sy, 3.5, 0, Math.PI * 2);
      ctx2d.fill();
    }

    // 8. Remote player cursors
    for (const [cid, cur] of Object.entries(cursors)) {
      if (cid === playerId) continue;
      const px = cur.x * CELL;
      const py = cur.y * CELL;
      ctx2d.strokeStyle = cur.color || "#fff";
      ctx2d.lineWidth = 2;
      ctx2d.strokeRect(px + 1, py + 1, CELL - 2, CELL - 2);
      ctx2d.font = "600 10px Inter, system-ui, sans-serif";
      const label = cur.name || "";
      if (label) {
        const tw = ctx2d.measureText(label).width + 8;
        const ly = Math.max(2, py - 16);
        ctx2d.fillStyle = cur.color || "#334155";
        ctx2d.fillRect(px, ly, tw, 14);
        ctx2d.fillStyle = "#0b1017";
        ctx2d.textAlign = "left";
        ctx2d.textBaseline = "top";
        ctx2d.fillText(label, px + 4, ly + 2);
      }
    }

    // 9. Diegetic local hover ghost (ZERO sentences!)
    if (hoverCell) {
      const { x, y } = hoverCell;
      const px = x * CELL;
      const py = y * CELL;
      const prev = previewPlacement(x, y, selectedTool);
      const myColor = myStats()?.color || "#38bdf8";

      if (prev.ok) {
        // When hovering with Bloom, show inner cool/boost zone (brighter) + outer reach zone (softer)!
        if (hasMyHall() && selectedTool === "bloom") {
          const coolR = gs.terrain[y][x] === "fertile" ? 2 : 1;
          const reachR = gs.terrain[y][x] === "fertile" ? 3 : 2;
          for (let dy = -reachR; dy <= reachR; dy++) {
            for (let dx = -reachR; dx <= reachR; dx++) {
              const md = Math.abs(dx) + Math.abs(dy);
              if (md <= reachR && inBounds(gs, x + dx, y + dy)) {
                ctx2d.fillStyle = md <= coolR ? "rgba(52, 211, 153, 0.22)" : "rgba(52, 211, 153, 0.08)";
                ctx2d.fillRect((x + dx) * CELL + 1, (y + dy) * CELL + 1, CELL - 2, CELL - 2);
              }
            }
          }
        }
        drawSingleTile(
          gs,
          { x, y, type: hasMyHall() ? selectedTool : "hall", color: myColor, level: 1 },
          gs.terrain[y][x],
          px,
          py,
          now,
          true
        );
      }

      // Highlight glowing 2x2 golden preview box if this click fuses a Citadel!
      if (prev.citadelBox) {
        ctx2d.strokeStyle = "#fde047";
        ctx2d.lineWidth = 2.5;
        ctx2d.strokeRect(
          prev.citadelBox.bx * CELL + 2,
          prev.citadelBox.by * CELL + 2,
          CELL * 2 - 4,
          CELL * 2 - 4
        );
      }

      const outline = !prev.ok
        ? "#f87171"
        : prev.willOverheat
          ? "#fb923c"
          : prev.citadelBox
            ? "#fde047"
            : prev.stable
              ? "#34d399"
              : "#c084fc";
      ctx2d.strokeStyle = outline;
      ctx2d.lineWidth = 2.2;
      ctx2d.strokeRect(px + 1, py + 1, CELL - 2, CELL - 2);

      if (prev.tag) {
        const pillColor = prev.tagColor || outline;
        ctx2d.font = "600 11px Inter, system-ui, sans-serif";
        const tw = ctx2d.measureText(prev.tag).width + 14;
        const bx = Math.max(4, Math.min(logicalW - tw - 4, px + CELL / 2 - tw / 2));
        const by = py > 24 ? py - 23 : py + CELL + 4;
        ctx2d.fillStyle = "rgba(12, 17, 24, 0.95)";
        ctx2d.fillRect(bx, by, tw, 19);
        ctx2d.strokeStyle = pillColor;
        ctx2d.lineWidth = 1;
        ctx2d.strokeRect(bx + 0.5, by + 0.5, tw - 1, 18);
        ctx2d.fillStyle = pillColor;
        ctx2d.textAlign = "center";
        ctx2d.textBaseline = "middle";
        ctx2d.fillText(prev.tag, bx + tw / 2, by + 10);
      }
    }

    // 10. Particles & floating micro-labels
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      const age = (now - p.born) / p.life;
      if (age >= 1) {
        particles.splice(i, 1);
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy += 90 * dt;
      ctx2d.save();
      ctx2d.globalAlpha = 1 - age;
      ctx2d.fillStyle = p.color;
      ctx2d.beginPath();
      ctx2d.arc(p.x, p.y, p.r * (1 - age * 0.4), 0, Math.PI * 2);
      ctx2d.fill();
      ctx2d.restore();
    }

    popups = popups.filter((p) => now - p.born < 1200);
    for (const p of popups) {
      const age = (now - p.born) / 1200;
      const px = p.x * CELL + CELL / 2;
      const py = p.y * CELL - age * 28;
      ctx2d.save();
      ctx2d.globalAlpha = Math.max(0, 1 - age * age);
      ctx2d.font = "700 12px Inter, system-ui, sans-serif";
      ctx2d.textAlign = "center";
      ctx2d.textBaseline = "middle";
      ctx2d.fillStyle = "#0b1017";
      ctx2d.fillText(p.text, px + 1, py + 1);
      ctx2d.fillStyle = p.color || "#ffffff";
      ctx2d.fillText(p.text, px, py);
      ctx2d.restore();
    }
  }

  function placeAt(cell, toolOverride = null) {
    if (!cell) return;
    const tool = toolOverride || selectedTool;
    const prev = previewPlacement(cell.x, cell.y, tool);
    if (!prev.ok) return;
    sendAction({ type: "place", x: cell.x, y: cell.y, tool });
  }

  function formatAgo(iso) {
    if (!iso) return "";
    const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
    if (diffSec < 60) return "just now";
    const m = Math.floor(diffSec / 60);
    if (m < 60) return `${m}m ago`;
    const h = Math.floor(m / 60);
    if (h < 24) return `${h}h ago`;
    return `${Math.floor(h / 24)}d ago`;
  }

  function renderHistoryModal() {
    if (!historyModalEl) return;
    const h = latestHistory || { totals: { matches: 0, humanWins: 0 }, leaderboard: [], recentMatches: [] };
    const lbWrap = historyModalEl.querySelector("#sprawl-hist-lb");
    const recWrap = historyModalEl.querySelector("#sprawl-hist-recent");
    const badge = historyModalEl.querySelector("#sprawl-hist-badge");
    const toggleBtn = historyModalEl.querySelector("#sprawl-hist-bots");
    if (!lbWrap || !recWrap) return;

    const total = h.totals?.matches || 0;
    if (badge) badge.textContent = `${total} match${total === 1 ? "" : "es"}`;
    if (toggleBtn) toggleBtn.textContent = showBotsInHistory ? "All (+🤖)" : "Humans only";

    const players = (h.leaderboard || []).filter((p) => showBotsInHistory || !p.isBot);
    if (players.length === 0) {
      lbWrap.innerHTML = `<div class="ev-empty" style="padding:10px 2px">Finish a match to record your first entry.</div>`;
    } else {
      lbWrap.innerHTML = `
        <table class="rules-tbl">
          <thead>
            <tr><th>#</th><th>Player</th><th>W–L</th><th>Best</th><th>Avg</th><th>✦</th><th>★</th></tr>
          </thead>
          <tbody>
            ${players
              .slice(0, 8)
              .map(
                (p, i) => `
                  <tr class="${p.id === playerId ? "me-row" : ""}">
                    <td>${i === 0 ? "👑" : i + 1}</td>
                    <td class="col-k"><span class="player-swatch" style="display:inline-block;vertical-align:middle;margin-right:5px;background:${p.color || "#60a5fa"}"></span>${escapeHtml(p.name)}${p.isBot ? " 🤖" : ""}${p.apexWins ? ` <span style="color:#fbbf24">⚡${p.apexWins}</span>` : ""}</td>
                    <td class="col-n">${p.wins}–${Math.max(0, p.games - p.wins)}</td>
                    <td class="col-n gold">${p.bestScore}</td>
                    <td class="col-n">${p.avgScore}</td>
                    <td class="col-n">${p.citadels || 0}</td>
                    <td class="col-n">${p.stars || 0}</td>
                  </tr>
                `
              )
              .join("")}
          </tbody>
        </table>
      `;
    }

    const matches = h.recentMatches || [];
    if (matches.length === 0) {
      recWrap.innerHTML = `<div class="ev-empty" style="padding:10px 2px">No saved matches yet.</div>`;
    } else {
      recWrap.innerHTML = `
        <table class="rules-tbl">
          <thead>
            <tr><th>Winner</th><th>Score</th><th>AI</th><th>Time</th><th>When</th></tr>
          </thead>
          <tbody>
            ${matches
              .slice(0, 8)
              .map((m) => {
                const w = m.winner;
                const diff = m.aiDifficulty || "normal";
                return `
                  <tr>
                    <td class="col-k"><span class="player-swatch" style="display:inline-block;vertical-align:middle;margin-right:5px;background:${w?.color || "#fbbf24"}"></span>${escapeHtml(w?.name || "Draw")}${w?.isBot ? " 🤖" : ""}</td>
                    <td class="col-n gold">${w?.score ?? 0}</td>
                    <td><span class="hist-diff ${diff}">${diff}</span></td>
                    <td class="col-n">${formatClock(m.durationSec)}</td>
                    <td style="color:#94a3b8;white-space:nowrap">${formatAgo(m.finishedAt)}</td>
                  </tr>
                `;
              })
              .join("")}
          </tbody>
        </table>
      `;
    }
  }

  function toggleRules(force = null) {
    if (!rulesModalEl) return;
    const isHidden = rulesModalEl.classList.contains("hidden");
    const show = force === null ? isHidden : Boolean(force);
    if (show) toggleHistory(false);
    rulesModalEl.classList.toggle("hidden", !show);
    if (helpBtnEl) helpBtnEl.classList.toggle("active", show);
  }

  function toggleHistory(force = null) {
    if (!historyModalEl) return;
    const isHidden = historyModalEl.classList.contains("hidden");
    const show = force === null ? isHidden : Boolean(force);
    if (show) {
      if (rulesModalEl) rulesModalEl.classList.add("hidden");
      if (helpBtnEl) helpBtnEl.classList.remove("active");
      renderHistoryModal();
      fetch("./api/history?game=sprawl")
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (data) {
            latestHistory = data;
            renderHistoryModal();
          }
        })
        .catch(() => {});
    }
    historyModalEl.classList.toggle("hidden", !show);
    if (historyBtnEl) historyBtnEl.classList.toggle("active", show);
  }

  function onKeyDown(e) {
    if (document.activeElement?.tagName === "INPUT") return;
    if (e.key === "Escape") {
      toggleRules(false);
      toggleHistory(false);
      return;
    }
    if (e.key === "?" || (e.key === "/" && e.shiftKey)) {
      e.preventDefault();
      toggleRules();
      return;
    }
    const match = TOOLS.find((t) => t.key === e.key);
    if (match) {
      selectedTool = match.id;
      renderToolbar();
    }
  }

  return {
    mount(container, ctx) {
      root = container;
      topbarCenter = ctx.topbarCenter;
      sendAction = ctx.sendAction;
      playerId = ctx.playerId;
      latestHistory = typeof ctx.getHistory === "function" ? ctx.getHistory() : null;

      if (!document.getElementById("sprawl-styles")) {
        const style = document.createElement("style");
        style.id = "sprawl-styles";
        style.textContent = `
          .sprawl-top-hud { display: flex; align-items: center; gap: 10px; }
          .hud-clock { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.86rem; font-weight: 700; padding: 3px 8px; border-radius: 7px; background: #1b2433; border: 1px solid #2b3950; color: #e2e8f0; }
          .hud-clock.urgent { color: #f87171; border-color: rgba(248, 113, 113, 0.65); }
          .hud-clock.paused { color: #94a3b8; border-color: #334155; }
          .goal-wrap { position: relative; display: flex; flex-direction: column; gap: 3px; min-width: 118px; cursor: default; }
          .goal-meta { display: flex; align-items: baseline; gap: 4px; font-size: 0.82rem; line-height: 1; }
          .goal-rank { font-size: 0.72rem; color: #fbbf24; font-weight: 700; }
          .goal-target { font-size: 0.72rem; color: #8b9bb4; }
          .goal-track { position: relative; height: 5px; background: #1b2433; border-radius: 999px; overflow: visible; border: 1px solid #263246; }
          .goal-fill { height: 100%; border-radius: 999px; transition: width 0.25s ease; }
          .goal-leader { position: absolute; top: -2px; width: 2px; height: 7px; background: #fde047; border-radius: 1px; }
          .score-receipt { position: absolute; top: calc(100% + 10px); left: 50%; transform: translateX(-50%); width: 205px; background: rgba(15, 21, 32, 0.98); border: 1px solid #334155; border-radius: 10px; padding: 9px 11px; box-shadow: 0 12px 30px rgba(0,0,0,0.6); opacity: 0; pointer-events: none; transition: opacity 0.14s ease; z-index: 40; }
          .goal-wrap:hover .score-receipt { opacity: 1; }
          .receipt-title { font-size: 0.7rem; text-transform: uppercase; letter-spacing: 0.08em; color: #8b9bb4; font-weight: 700; margin-bottom: 6px; }
          .receipt-row { display: flex; justify-content: space-between; font-size: 0.79rem; padding: 2px 0; color: #e2e8f0; }
          .receipt-row strong.neg { color: #f87171; }
          .sprawl-ev-list { display: flex; flex-direction: column; gap: 5px; margin-top: 4px; }
          .ev-row { display: flex; align-items: flex-start; gap: 6px; font-size: 0.76rem; color: #cbd5e1; border-left: 2px solid #475569; padding-left: 7px; line-height: 1.3; animation: evIn 0.2s ease; }
          @keyframes evIn { from { opacity: 0; transform: translateY(-3px); } to { opacity: 1; transform: translateY(0); } }
          .ev-ico { flex-shrink: 0; }
          .ev-empty { font-size: 0.76rem; color: #64748b; }
          .diff-pill { font-size: 0.76rem; font-weight: 700; padding: 4px 9px; border-radius: 8px; }
          .diff-chill { color: #34d399; border-color: rgba(52, 211, 153, 0.45); background: rgba(52, 211, 153, 0.08); }
          .diff-normal { color: #60a5fa; border-color: rgba(96, 165, 250, 0.45); background: rgba(96, 165, 250, 0.08); }
          .diff-apex { color: #fbbf24; border-color: rgba(251, 191, 36, 0.55); background: rgba(251, 191, 36, 0.12); }
          .star-alert { position: absolute; top: 12px; left: 50%; transform: translateX(-50%); background: rgba(24, 20, 8, 0.92); color: #fde047; border: 1px solid rgba(253, 224, 71, 0.6); border-radius: 999px; padding: 5px 14px; font-size: 0.8rem; font-weight: 700; letter-spacing: 0.02em; box-shadow: 0 8px 24px rgba(0,0,0,0.5); z-index: 12; pointer-events: none; animation: starPulse 1s ease-in-out infinite alternate; }
          .star-alert.soon { background: rgba(15, 21, 32, 0.9); color: #fbbf24; border-color: rgba(251, 191, 36, 0.4); animation: none; }
          .star-alert.waiting { background: rgba(15, 23, 42, 0.92); color: #7dd3fc; border-color: rgba(56, 189, 248, 0.45); animation: none; }
          .star-alert.paused { background: rgba(15, 21, 32, 0.92); color: #cbd5e1; border-color: #475569; animation: none; }
          @keyframes starPulse { from { transform: translateX(-50%) scale(0.98); } to { transform: translateX(-50%) scale(1.03); } }
          .podium-top-source { font-size: 0.8rem; color: #94a3b8; margin-bottom: 14px; }
          .podium-top-source strong { color: #e2e8f0; }
          .charge-pips { display: inline-flex; gap: 4px; align-items: center; }
          .charge-pip { width: 15px; height: 7px; border-radius: 3px; background: #1b2433; border: 1px solid #2c3b52; overflow: hidden; }
          .charge-pip > div { height: 100%; width: 0%; background: #60a5fa; }
          .charge-pip.ready > div { background: #34d399; }
          .charge-pips.gridlocked .charge-pip.ready > div { background: #fb923c; }
          .charge-pips.gridlocked .charge-pip { border-color: rgba(251, 146, 60, 0.55); }
          .lb-rank { font-size: 0.72rem; color: #64748b; width: 14px; text-align: center; flex-shrink: 0; }
          .podium-overlay { position: absolute; inset: 0; background: rgba(8, 12, 18, 0.74); backdrop-filter: blur(6px); display: flex; align-items: center; justify-content: center; z-index: 25; padding: 16px; }
          .podium-card { width: 100%; max-width: 390px; background: #131a25; border: 1px solid #334155; border-radius: 16px; padding: 22px 24px; box-shadow: 0 24px 60px rgba(0,0,0,0.65); text-align: center; }
          .podium-kicker { font-size: 0.72rem; letter-spacing: 0.09em; color: #94a3b8; font-weight: 700; margin-bottom: 6px; }
          .podium-winner { margin: 0 0 16px; font-size: 1.55rem; }
          .podium-list { display: flex; flex-direction: column; gap: 6px; margin-bottom: 18px; text-align: left; }
          .podium-row { display: flex; align-items: center; gap: 8px; padding: 8px 10px; border-radius: 9px; background: rgba(255,255,255,0.03); font-size: 0.88rem; }
          .podium-row.me { background: rgba(96, 165, 250, 0.14); border: 1px solid rgba(96, 165, 250, 0.4); }
          .podium-medal { width: 22px; text-align: center; }
          .podium-name { flex: 1; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
          .podium-badges { font-size: 0.76rem; color: #94a3b8; }
          .podium-score { font-size: 0.95rem; min-width: 34px; text-align: right; }
          .podium-actions { display: flex; align-items: center; justify-content: center; gap: 12px; }
          .help-btn { font-weight: 700; min-width: 28px; }
          .help-btn.active { color: #38bdf8; border-color: rgba(56, 189, 248, 0.65); background: rgba(56, 189, 248, 0.12); }
          .rules-overlay { position: absolute; inset: 0; background: rgba(8, 12, 18, 0.74); backdrop-filter: blur(5px); display: flex; align-items: center; justify-content: center; z-index: 35; padding: 16px; }
          .rules-card { width: 100%; max-width: 800px; max-height: calc(100vh - 84px); overflow-y: auto; color-scheme: dark; background: #131a25; border: 1px solid #334155; border-radius: 14px; padding: 16px 18px; box-shadow: 0 24px 60px rgba(0,0,0,0.65); color: #e2e8f0; }
          .rules-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 10px; padding-bottom: 8px; border-bottom: 1px solid #1e293b; }
          .rules-title { display: flex; align-items: center; gap: 10px; }
          .rules-title h3 { margin: 0; font-size: 0.98rem; letter-spacing: -0.01em; }
          .rules-badge { font-size: 0.72rem; font-weight: 700; color: #fde047; background: rgba(253, 224, 71, 0.12); border: 1px solid rgba(253, 224, 71, 0.35); padding: 2px 8px; border-radius: 999px; }
          .rules-close { background: transparent; border: 1px solid #334155; color: #94a3b8; border-radius: 7px; width: 26px; height: 26px; font-size: 1rem; line-height: 1; cursor: pointer; }
          .rules-close:hover { color: #f8fafc; border-color: #64748b; }
          .rules-sec { margin-bottom: 10px; }
          .rules-sec-title { font-size: 0.67rem; text-transform: uppercase; letter-spacing: 0.09em; color: #64748b; font-weight: 700; margin-bottom: 5px; }
          .rules-two-col { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
          @media (max-width: 720px) { .rules-two-col { grid-template-columns: 1fr; } }
          .rules-tbl { width: 100%; border-collapse: collapse; font-size: 0.76rem; line-height: 1.3; background: rgba(255,255,255,0.02); border: 1px solid #1e293b; border-radius: 8px; overflow: hidden; }
          .rules-tbl th { text-align: left; font-size: 0.66rem; text-transform: uppercase; letter-spacing: 0.07em; color: #64748b; background: rgba(15, 21, 32, 0.85); padding: 5px 8px; border-bottom: 1px solid #1e293b; font-weight: 700; }
          .rules-tbl td { padding: 5px 8px; border-bottom: 1px solid rgba(30, 41, 59, 0.65); vertical-align: top; color: #cbd5e1; }
          .rules-tbl tr:last-child td { border-bottom: none; }
          .rules-tbl tr:nth-child(even) td { background: rgba(255,255,255,0.015); }
          .rules-tbl tr.me-row td { background: rgba(96, 165, 250, 0.14); }
          .rules-tbl .col-k { font-weight: 700; color: #f8fafc; white-space: nowrap; }
          .rules-tbl .col-n { font-weight: 700; color: #f8fafc; white-space: nowrap; font-variant-numeric: tabular-nums; }
          .rules-tbl .col-n.pos { color: #34d399; }
          .rules-tbl .col-n.gold { color: #fde047; }
          .rules-tbl .col-n.warn { color: #fb923c; }
          .rules-tbl kbd { font-family: ui-monospace, monospace; font-size: 0.69rem; color: #cbd5e1; background: rgba(0,0,0,0.35); border: 1px solid #263246; border-radius: 4px; padding: 1px 4px; }
          .rules-foot { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-top: 10px; padding-top: 8px; border-top: 1px solid #1e293b; font-size: 0.74rem; color: #8b9bb4; flex-wrap: wrap; }
          .rules-foot a { color: #60a5fa; text-decoration: none; font-weight: 600; }
          .rules-foot a:hover { text-decoration: underline; }

          .sprawl-layout { width: 100%; height: 100%; display: grid; grid-template-columns: minmax(0, 1fr) 204px; overflow: hidden; }
          @media (max-width: 860px) { .sprawl-layout { grid-template-columns: 1fr; } }

          .sprawl-viewport { position: relative; display: flex; align-items: center; justify-content: center; padding: 12px 14px 76px; background: radial-gradient(circle at center, #141e2e 0%, #0b1018 78%); overflow: auto; }
          .sprawl-canvas-frame { border-radius: 12px; border: 1px solid #263246; box-shadow: 0 18px 50px rgba(0, 0, 0, 0.55); overflow: hidden; }
          .sprawl-canvas { display: block; max-width: 100%; max-height: calc(100vh - 148px); width: auto; height: auto; cursor: crosshair; }

          .sprawl-dock { position: absolute; bottom: 14px; left: 50%; transform: translateX(-50%); display: flex; align-items: center; gap: 6px; padding: 6px; background: rgba(16, 22, 32, 0.94); border: 1px solid #2b3950; border-radius: 14px; box-shadow: 0 10px 30px rgba(0, 0, 0, 0.5); backdrop-filter: blur(10px); z-index: 6; }
          .sprawl-tool { position: relative; display: inline-flex; align-items: center; gap: 8px; background: transparent; color: #e2e8f0; border: 1px solid transparent; border-radius: 10px; padding: 7px 13px; font-size: 0.86rem; font-weight: 600; cursor: pointer; }
          .sprawl-tool:hover { background: rgba(255,255,255,0.06); }
          .sprawl-tool.active { background: rgba(96, 165, 250, 0.18); border-color: rgba(96, 165, 250, 0.7); }
          .sprawl-tool-tip { position: absolute; bottom: calc(100% + 10px); left: 50%; transform: translateX(-50%) translateY(4px); background: rgba(12, 17, 24, 0.96); color: #e2e8f0; border: 1px solid #334155; border-radius: 8px; padding: 5px 10px; font-size: 0.76rem; font-weight: 500; white-space: nowrap; pointer-events: none; opacity: 0; transition: opacity 0.12s ease, transform 0.12s ease; box-shadow: 0 8px 20px rgba(0, 0, 0, 0.45); z-index: 20; }
          .sprawl-tool:hover .sprawl-tool-tip, .sprawl-tool:focus-visible .sprawl-tool-tip { opacity: 1; transform: translateX(-50%) translateY(0); }
          .sprawl-tool-dot { width: 10px; height: 10px; border-radius: 3px; }
          .sprawl-tool kbd { font-family: ui-monospace, monospace; font-size: 0.7rem; color: #8b9bb4; background: rgba(0,0,0,0.35); border: 1px solid #263246; border-radius: 4px; padding: 1px 5px; }

          .sprawl-sidebar { border-left: 1px solid #263246; background: #0f1520; padding: 12px; display: flex; flex-direction: column; gap: 8px; overflow-y: auto; }
          .sprawl-side-top { display: flex; align-items: center; justify-content: space-between; margin-bottom: 4px; }
          .sprawl-side-top span { font-size: 0.72rem; text-transform: uppercase; letter-spacing: 0.08em; color: #64748b; font-weight: 600; }
          .lb-chip { padding: 7px 8px; border-radius: 8px; }
          .lb-chip.me { background: rgba(96, 165, 250, 0.12); }
          .lb-row-top { display: flex; align-items: center; gap: 6px; font-size: 0.84rem; }
          .lb-name { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
          .lb-score { color: #f8fafc; font-size: 0.86rem; }
          .lb-bar { height: 3px; background: #1e293b; border-radius: 999px; margin: 5px 0 3px; overflow: hidden; }
          .lb-bar > div { height: 100%; border-radius: 999px; }
          .lb-icons { font-size: 0.72rem; color: #94a3b8; }
        `;
        document.head.appendChild(style);
      }

      topbarCenter.innerHTML = `
        <div class="sprawl-top-hud">
          <div id="sprawl-clock" class="hud-clock">3:00</div>
          <div id="sprawl-goal"></div>
          <div id="sprawl-charge-pips" class="charge-pips">
            <div class="charge-pip"><div></div></div>
            <div class="charge-pip"><div></div></div>
            <div class="charge-pip"><div></div></div>
            <div class="charge-pip"><div></div></div>
            <div class="charge-pip"><div></div></div>
          </div>
          <button id="sprawl-bot-btn" class="btn-icon" title="Invite an AI neighbor">+🤖</button>
          <button id="sprawl-diff-btn" class="btn-icon diff-pill diff-normal" title="Switch AI difficulty">AI: Normal</button>
          <button id="sprawl-mute-btn" class="btn-icon" title="Toggle sound">${sfx.muted ? "🔇" : "🔊"}</button>
          <button id="sprawl-history-btn" class="btn-icon help-btn" title="Results & Leaderboard">🏆</button>
          <button id="sprawl-help-btn" class="btn-icon help-btn" title="Quick Rules (?)">?</button>
        </div>
      `;

      hudClockEl = topbarCenter.querySelector("#sprawl-clock");
      hudGoalEl = topbarCenter.querySelector("#sprawl-goal");
      chargePipsEl = topbarCenter.querySelector("#sprawl-charge-pips");
      botBtnEl = topbarCenter.querySelector("#sprawl-bot-btn");
      diffBtnEl = topbarCenter.querySelector("#sprawl-diff-btn");
      muteBtnEl = topbarCenter.querySelector("#sprawl-mute-btn");
      historyBtnEl = topbarCenter.querySelector("#sprawl-history-btn");
      helpBtnEl = topbarCenter.querySelector("#sprawl-help-btn");

      botBtnEl.addEventListener("click", () => sendAction({ type: "toggle_bot" }));
      diffBtnEl.addEventListener("click", () => sendAction({ type: "set_difficulty" }));
      historyBtnEl.addEventListener("click", () => toggleHistory());
      helpBtnEl.addEventListener("click", () => toggleRules());
      muteBtnEl.addEventListener("click", () => {
        sfx.muted = !sfx.muted;
        localStorage.setItem("sprawl_muted", sfx.muted ? "1" : "0");
        muteBtnEl.textContent = sfx.muted ? "🔇" : "🔊";
      });

      root.innerHTML = `
        <div class="sprawl-layout">
          <div class="sprawl-viewport">
            <div id="sprawl-star-alert" class="star-alert hidden">★ Starfall incoming — connect a Road (+20)!</div>
            <div id="sprawl-podium" class="podium-overlay hidden"></div>
            <div id="sprawl-rules-modal" class="rules-overlay hidden">
              <div class="rules-card">
                <div class="rules-head">
                  <div class="rules-title">
                    <h3>Sprawl · Quick Rules</h3>
                    <span class="rules-badge">3 min or 200 👑</span>
                  </div>
                  <button id="sprawl-rules-close" class="rules-close" title="Close (Esc)">×</button>
                </div>

                <div class="rules-sec">
                  <div class="rules-sec-title">Tools &amp; Tile Scoring (expand orthogonally from stable tiles)</div>
                  <table class="rules-tbl">
                    <thead>
                      <tr><th>Action</th><th>Key</th><th>Points</th><th>Notes</th></tr>
                    </thead>
                    <tbody>
                      <tr><td class="col-k">🏛 Town Hall</td><td>1st click</td><td class="col-n gold">+5</td><td>Dry land, ≥7 tiles from rival Halls (+8 if founded on Ruins).</td></tr>
                      <tr><td class="col-k" style="color:#38bdf8">■ Build</td><td><kbd>1</kbd></td><td class="col-n pos">+2 / +2.75</td><td>By Road (normal / bloomed) · +0.5 roadless · Water edge = <strong>≈ Pier +1</strong> (auto-cools).</td></tr>
                      <tr><td class="col-k" style="color:#94a3b8">■ Road</td><td><kbd>2</kbd></td><td class="col-n">+0.5 / +2</td><td>Land / water Bridge · Powers Builds &amp; Citadels · Claims Trade, Stars &amp; Free Towns.</td></tr>
                      <tr><td class="col-k" style="color:#34d399">■ Bloom</td><td><kbd>3</kbd></td><td class="col-n pos">+2 / +3</td><td>Grass / fertile (by own Build; +0.5 solo) · Cools, boosts, +4 reach · Chains Ruins.</td></tr>
                      <tr><td class="col-k">🖱 Demolish</td><td>R-Click</td><td class="col-n">Free</td><td>Clears own non-Hall tile · Cutting active Trade border = <strong>1 chg + 9s embargo</strong>.</td></tr>
                    </tbody>
                  </table>
                </div>

                <div class="rules-two-col">
                  <div>
                    <div class="rules-sec-title">Big Point Swings</div>
                    <table class="rules-tbl">
                      <thead>
                        <tr><th>Objective</th><th>Pts</th><th>Bonus / Rule</th></tr>
                      </thead>
                      <tbody>
                        <tr><td class="col-k">✦ Citadel</td><td class="col-n gold">+16 / +20</td><td>2×2 Builds by Road (+2 reach). <em>Don't touch own Citadels.</em></td></tr>
                        <tr><td class="col-k">🤝 Trade Link</td><td class="col-n gold">+15</td><td>Touch rival Road: <strong>+3</strong>/9s (gold caravans), faster chg.</td></tr>
                        <tr><td class="col-k">★ Starfall</td><td class="col-n gold">+20</td><td>Road claims + 5/5 refill + speed (tie: +12 &amp; +3 chg).</td></tr>
                        <tr><td class="col-k">⚑ Free Town</td><td class="col-n gold">+15</td><td>Road claims + Outpost hub + 2 chg (own = +0).</td></tr>
                        <tr><td class="col-k">✦ Ruins</td><td class="col-n pos">+3</td><td><strong>FREE (0 chg, works at 0/5)</strong> with any tool.</td></tr>
                      </tbody>
                    </table>
                  </div>

                  <div>
                    <div class="rules-sec-title">Limits &amp; Hazards</div>
                    <table class="rules-tbl">
                      <thead>
                        <tr><th>Rule</th><th>Limit</th><th>Effect</th></tr>
                      </thead>
                      <tbody>
                        <tr><td class="col-k">📏 Reach</td><td class="col-n">6 / 8 / 18</td><td>Build / Citadel / Road (+4 inside Bloom reach).</td></tr>
                        <tr><td class="col-k">🌿 Bloom Zone</td><td class="col-n">r1→2 / r2→3</td><td>Cool→Reach radius on grass / fertile land.</td></tr>
                        <tr><td class="col-k" style="color:#fb923c">🔥 Overheat</td><td class="col-n warn">3 ticks</td><td>≥3 uncooled Builds or touching own Citadels → Ruins (<strong>-3</strong>).</td></tr>
                        <tr><td class="col-k" style="color:#c084fc">⚠ Decay</td><td class="col-n">4 ticks</td><td>Unstable scores <strong>0</strong> → ≥2 Builds secede into Free Town.</td></tr>
                        <tr><td class="col-k" style="color:#f59e0b">⚡ Gridlock</td><td class="col-n warn">≥4 builds</td><td>Roadless Builds slow charge speed (orange pips).</td></tr>
                      </tbody>
                    </table>
                  </div>
                </div>

                <div class="rules-foot">
                  <span>Tiebreak: Score → ✦ Citadels → Tiles · Hover tiles or Score for exact math · <kbd>?</kbd> / <kbd>Esc</kbd></span>
                  <a href="https://github.com/lawrencehook/vibe-arcade/blob/main/RULEBOOK.md" target="_blank" rel="noopener">Full Rulebook ↗</a>
                </div>
              </div>
            </div>
            <div id="sprawl-history-modal" class="rules-overlay hidden">
              <div class="rules-card">
                <div class="rules-head">
                  <div class="rules-title">
                    <h3>Sprawl · Results &amp; Leaderboard</h3>
                    <span id="sprawl-hist-badge" class="rules-badge">0 matches</span>
                  </div>
                  <div style="display:flex;align-items:center;gap:8px">
                    <button id="sprawl-hist-bots" class="btn ghost sm" style="font-size:0.74rem;padding:3px 8px">Humans only</button>
                    <button id="sprawl-hist-close" class="rules-close" title="Close (Esc)">×</button>
                  </div>
                </div>
                <div class="rules-two-col">
                  <div>
                    <div class="rules-sec-title">All-Time Leaderboard</div>
                    <div id="sprawl-hist-lb"></div>
                  </div>
                  <div>
                    <div class="rules-sec-title">Recent Matches</div>
                    <div id="sprawl-hist-recent"></div>
                  </div>
                </div>
                <div class="rules-foot">
                  <span>Saved automatically whenever a round finishes with at least one active player</span>
                  <span>Press <kbd>Esc</kbd> to close</span>
                </div>
              </div>
            </div>
            <div class="sprawl-canvas-frame">
              <canvas id="sprawl-canvas" class="sprawl-canvas"></canvas>
            </div>
            <div id="sprawl-tools" class="sprawl-dock"></div>
          </div>
          <aside class="sprawl-sidebar">
            <div>
              <div class="sprawl-side-top">
                <span>Cities</span>
                <span id="sprawl-goal-label" style="color:#fde047">👑 200</span>
              </div>
              <div id="sprawl-lb"></div>
            </div>
            <div style="margin-top:8px;padding-top:10px;border-top:1px solid #1e293b">
              <div class="sprawl-side-top">
                <span>Milestones</span>
              </div>
              <div id="sprawl-events" class="sprawl-ev-list"></div>
            </div>
          </aside>
        </div>
      `;

      podiumEl = root.querySelector("#sprawl-podium");
      rulesModalEl = root.querySelector("#sprawl-rules-modal");
      historyModalEl = root.querySelector("#sprawl-history-modal");
      starAlertEl = root.querySelector("#sprawl-star-alert");
      rulesModalEl.addEventListener("click", (ev) => {
        if (ev.target === rulesModalEl) toggleRules(false);
      });
      rulesModalEl.querySelector("#sprawl-rules-close")?.addEventListener("click", () => toggleRules(false));
      historyModalEl.addEventListener("click", (ev) => {
        if (ev.target === historyModalEl) toggleHistory(false);
      });
      historyModalEl.querySelector("#sprawl-hist-close")?.addEventListener("click", () => toggleHistory(false));
      historyModalEl.querySelector("#sprawl-hist-bots")?.addEventListener("click", () => {
        showBotsInHistory = !showBotsInHistory;
        renderHistoryModal();
      });
      goalLabelEl = root.querySelector("#sprawl-goal-label");
      toolbarEl = root.querySelector("#sprawl-tools");
      canvas = root.querySelector("#sprawl-canvas");
      ctx2d = canvas.getContext("2d");
      leaderboardEl = root.querySelector("#sprawl-lb");
      eventsEl = root.querySelector("#sprawl-events");

      canvas.addEventListener("mousemove", (ev) => {
        const cell = cellFromEvent(ev);
        hoverCell = cell;
        const sig = cell ? `${cell.x},${cell.y},${selectedTool}` : "out";
        if (sig !== lastCursorSent) {
          lastCursorSent = sig;
          sendAction({
            type: "cursor",
            x: cell ? cell.x : -1,
            y: cell ? cell.y : -1,
            tool: selectedTool,
          });
          if (isMouseDown && selectedTool === "road" && hasMyHall()) {
            placeAt(cell);
          }
        }
      });

      canvas.addEventListener("mouseleave", () => {
        isMouseDown = false;
        hoverCell = null;
        lastCursorSent = "out";
        sendAction({ type: "cursor", x: -1, y: -1 });
      });

      canvas.addEventListener("mousedown", (ev) => {
        if (ev.button === 0) {
          isMouseDown = true;
          placeAt(cellFromEvent(ev));
        }
      });

      window.addEventListener("mouseup", () => {
        isMouseDown = false;
      });

      canvas.addEventListener("contextmenu", (ev) => {
        ev.preventDefault();
        placeAt(cellFromEvent(ev), "demolish");
      });

      window.addEventListener("keydown", onKeyDown);
      renderToolbar();
      rafId = requestAnimationFrame(draw);
    },

    onState(room) {
      latestRoom = room;
      const gs = room.gameState;
      if (gs) {
        cursors = gs.cursors || {};
        serverOffsetMs = (gs.serverNow || Date.now()) - Date.now();
        chargeSnap = {
          charges: gs.myCharges ?? 5,
          max: gs.myMaxCharges ?? 5,
          lastAt: gs.myLastChargeAt ?? Date.now(),
          rechargeMs: gs.myRechargeMs ?? 1250,
        };
      }
      recomputeMyReach();
      renderToolbar();
      renderLeaderboard();
    },

    onEvent(ev) {
      if (ev?.kind === "cursors") {
        cursors = ev.cursors || {};
      } else if (ev?.kind === "fx") {
        sfx.play(ev.fx, ev.tool);
        if (ev.fx !== "place") {
          spawnBurst(ev.x, ev.y, ev.color || "#fde047", ev.fx === "citadel" || ev.fx === "star" ? 22 : 12);
        } else {
          spawnBurst(ev.x, ev.y, ev.color || "#94a3b8", 5);
        }
        if (ev.label) {
          popups.push({
            x: ev.x,
            y: ev.y,
            text: ev.label,
            color: ev.color,
            born: performance.now(),
          });
        }
      }
    },

    onHistory(history) {
      latestHistory = history;
      if (historyModalEl && !historyModalEl.classList.contains("hidden")) {
        renderHistoryModal();
      }
    },

    unmount() {
      cancelAnimationFrame(rafId);
      window.removeEventListener("keydown", onKeyDown);
    },
  };
}

function hexToRgba(hex, alpha) {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex || "");
  if (!m) return `rgba(96, 165, 250, ${alpha})`;
  return `rgba(${parseInt(m[1], 16)}, ${parseInt(m[2], 16)}, ${parseInt(m[3], 16)}, ${alpha})`;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
