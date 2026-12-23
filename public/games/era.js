// Era — Daily Historical Timeline Game ("MapTap for Time")
// Supports Daily Challenge (with persistent Daily + All-Time Leaderboards),
// Practice Mode, and Live Multiplayer Versus Rooms.

import { createEraDashboard } from "./era-dashboard.js";

const MIN_YEAR = -3500;
const MAX_YEAR = 2026;

// Smooth piecewise-linear mapping from historical year -> normalized u in [0, 1]
// Gives modern & early-modern centuries generous room while keeping ancient millennia playable.
const SCALE_STOPS = [
  [-3500, 0.0],
  [-500, 0.16],
  [500, 0.28],
  [1500, 0.44],
  [1800, 0.6],
  [1920, 0.78],
  [2026, 1.0],
];

const ERA_BANDS = [
  { id: "ancient", label: "Ancient", short: "BCE", start: -3500, end: -500, jumpYear: -1500, color: "rgba(217, 119, 6, 0.16)", accent: "#f59e0b" },
  { id: "classical", label: "Classical", short: "1–500", start: -500, end: 500, jumpYear: 50, color: "rgba(180, 83, 9, 0.16)", accent: "#fb923c" },
  { id: "medieval", label: "Medieval", short: "MED", start: 500, end: 1500, jumpYear: 1150, color: "rgba(139, 92, 246, 0.15)", accent: "#a78bfa" },
  { id: "early-modern", label: "1500–1800", short: "1500+", start: 1500, end: 1800, jumpYear: 1660, color: "rgba(59, 130, 246, 0.15)", accent: "#60a5fa" },
  { id: "nineteenth", label: "1800s", short: "1800s", start: 1800, end: 1920, jumpYear: 1865, color: "rgba(20, 184, 166, 0.16)", accent: "#2dd4bf" },
  { id: "modern", label: "Modern", short: "1900+", start: 1920, end: 2026, jumpYear: 1978, color: "rgba(52, 211, 153, 0.16)", accent: "#34d399" },
];

const CATEGORY_COLORS = {
  "Science & Tech": { bg: "rgba(56, 189, 248, 0.15)", border: "rgba(56, 189, 248, 0.45)", text: "#7dd3fc", icon: "⚛" },
  "History": { bg: "rgba(251, 191, 36, 0.15)", border: "rgba(251, 191, 36, 0.45)", text: "#fde68a", icon: "🏛" },
  "Arts & Culture": { bg: "rgba(192, 132, 252, 0.15)", border: "rgba(192, 132, 252, 0.45)", text: "#d8b4fe", icon: "🎭" },
  "Exploration": { bg: "rgba(52, 211, 153, 0.15)", border: "rgba(52, 211, 153, 0.45)", text: "#6ee7b7", icon: "🧭" },
  "Everyday Life": { bg: "rgba(251, 146, 60, 0.15)", border: "rgba(251, 146, 60, 0.45)", text: "#fdba74", icon: "☕" },
  "Nature & Space": { bg: "rgba(96, 165, 250, 0.15)", border: "rgba(96, 165, 250, 0.45)", text: "#93c5fd", icon: "✦" },
};

function clampYear(raw) {
  let y = Math.round(Number(raw));
  if (!Number.isFinite(y)) y = 1850;
  if (y < MIN_YEAR) y = MIN_YEAR;
  if (y > MAX_YEAR) y = MAX_YEAR;
  if (y === 0) y = 1;
  return y;
}

function stepYear(year, delta) {
  let y = year + delta;
  if (year < 0 && y >= 0) y += 1;
  else if (year > 0 && y <= 0) y -= 1;
  return clampYear(y);
}

function formatYear(year) {
  const y = Math.round(Number(year));
  if (!Number.isFinite(y) || y === 0) return "1 CE";
  if (y < 0) return `${Math.abs(y)} BCE`;
  if (y < 1000) return `${y} CE`;
  return String(y);
}

function yearToU(year) {
  const y = clampYear(year);
  for (let i = 0; i < SCALE_STOPS.length - 1; i++) {
    const [y0, u0] = SCALE_STOPS[i];
    const [y1, u1] = SCALE_STOPS[i + 1];
    if (y >= y0 && y <= y1) {
      return u0 + ((y - y0) / (y1 - y0)) * (u1 - u0);
    }
  }
  return y < MIN_YEAR ? 0 : 1;
}

function uToYear(u) {
  const uc = Math.max(0, Math.min(1, u));
  for (let i = 0; i < SCALE_STOPS.length - 1; i++) {
    const [y0, u0] = SCALE_STOPS[i];
    const [y1, u1] = SCALE_STOPS[i + 1];
    if (uc >= u0 && uc <= u1) {
      const y = y0 + ((uc - u0) / (u1 - u0)) * (y1 - y0);
      return clampYear(y);
    }
  }
  return MAX_YEAR;
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatCountdown(ms) {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return `${h}h ${String(m).padStart(2, "0")}m ${String(s).padStart(2, "0")}s`;
}

function rankTitle(totalScore, maxScore = 5000) {
  const pct = totalScore / Math.max(1, maxScore);
  if (pct >= 0.92) return "Master Chronicler";
  if (pct >= 0.82) return "Chief Archivist";
  if (pct >= 0.7) return "Seasoned Historian";
  if (pct >= 0.55) return "Time Traveler";
  if (pct >= 0.38) return "Curious Explorer";
  return "Lost in Time";
}

function formatDateBadge(dateKey) {
  if (!dateKey) return "";
  try {
    const d = new Date(`${dateKey}T12:00:00Z`);
    return d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  } catch {
    return dateKey;
  }
}

// --- Subtle Horological Web Audio Synthesizer ---
function createSoundEngine() {
  let ctx = null;
  let muted = localStorage.getItem("era_muted") === "1";
  let lastTickAt = 0;

  function ensureCtx() {
    if (muted) return null;
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
    }
    if (ctx.state === "suspended") ctx.resume().catch(() => {});
    return ctx;
  }

  function playTick() {
    const nowMs = performance.now();
    if (nowMs - lastTickAt < 38) return;
    lastTickAt = nowMs;
    const ac = ensureCtx();
    if (!ac) return;
    const now = ac.currentTime;
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(680, now);
    osc.frequency.exponentialRampToValueAtTime(240, now + 0.022);
    gain.gain.setValueAtTime(0.035, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.025);
    osc.connect(gain);
    gain.connect(ac.destination);
    osc.start(now);
    osc.stop(now + 0.028);
  }

  function playHoverTick() {
    const nowMs = performance.now();
    if (nowMs - lastTickAt < 48) return;
    lastTickAt = nowMs;
    const ac = ensureCtx();
    if (!ac) return;
    const now = ac.currentTime;
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(740, now);
    osc.frequency.exponentialRampToValueAtTime(300, now + 0.018);
    gain.gain.setValueAtTime(0.022, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.021);
    osc.connect(gain);
    gain.connect(ac.destination);
    osc.start(now);
    osc.stop(now + 0.024);
  }

  function playLock() {
    const ac = ensureCtx();
    if (!ac) return;
    const now = ac.currentTime;
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(440, now);
    osc.frequency.exponentialRampToValueAtTime(660, now + 0.08);
    gain.gain.setValueAtTime(0.06, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.11);
    osc.connect(gain);
    gain.connect(ac.destination);
    osc.start(now);
    osc.stop(now + 0.12);
  }

  function playReveal(score) {
    const ac = ensureCtx();
    if (!ac) return;
    const now = ac.currentTime;
    let notes = [330, 392];
    if (score >= 900) notes = [523.25, 659.25, 783.99, 1046.5]; // C major sparkle
    else if (score >= 650) notes = [440, 554.37, 659.25]; // A major warm
    else if (score >= 350) notes = [392, 493.88]; // G fifth-ish
    else notes = [293.66, 261.63]; // gentle soft resolve

    notes.forEach((freq, i) => {
      const t = now + i * 0.065;
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.linearRampToValueAtTime(0.065, t + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.42);
      osc.connect(gain);
      gain.connect(ac.destination);
      osc.start(t);
      osc.stop(t + 0.45);
    });
  }

  return {
    get muted() {
      return muted;
    },
    toggle() {
      muted = !muted;
      localStorage.setItem("era_muted", muted ? "1" : "0");
      return muted;
    },
    playTick,
    playHoverTick,
    playLock,
    playReveal,
  };
}

// --- Interactive Zoomable Canvas Timeline ---
function createTimelineCanvas(canvas, options) {
  const ctx = canvas.getContext("2d");
  const PAD_X = 28;

  // View state in normalized u coordinates [viewU0, viewU1]
  let viewU0 = 0;
  let viewU1 = 1;
  let targetU0 = 0;
  let targetU1 = 1;

  let guessYear = null;
  let interactive = true;
  let locked = false;
  let anchors = []; // revealed past rounds
  let activeReveal = null; // current round reveal object (with guess / allGuesses)
  let summaryRounds = null; // when in final summary mode, plot all 5 rounds
  let highlightRoundIdx = -1;
  let revealAnimProgress = 1;
  let revealAnimStart = 0;

  // Pointer & multi-touch interaction state
  let hoverAnchor = null;
  let hoverX = null;
  let lastHoverYear = null;
  let dragMode = null; // "pin" | "pan" | "pinch" | null
  let dragStartX = 0;
  let dragStartU0 = 0;
  let dragStartU1 = 0;
  let dragMoved = false;
  let isTouchDraggingPin = false;
  const activePointers = new Map(); // pointerId -> { x, y }
  let pinchStartDist = 0;
  let pinchStartMidU = 0.5;
  let pinchStartSpan = 1;

  let rafId = null;
  let cssW = 800;
  let cssH = 232;

  function viewSpan() {
    return Math.max(0.015, viewU1 - viewU0);
  }

  function uToX(u) {
    const innerW = Math.max(10, cssW - PAD_X * 2);
    return PAD_X + ((u - viewU0) / viewSpan()) * innerW;
  }

  function xToU(x) {
    const innerW = Math.max(10, cssW - PAD_X * 2);
    return viewU0 + ((x - PAD_X) / innerW) * viewSpan();
  }

  function yearToX(year) {
    return uToX(yearToU(year));
  }

  function clampView(u0, u1) {
    let span = Math.max(0.016, Math.min(1, u1 - u0));
    let a = u0;
    let b = a + span;
    if (a < 0) {
      b -= a;
      a = 0;
    }
    if (b > 1) {
      a -= b - 1;
      b = 1;
    }
    return [Math.max(0, a), Math.min(1, b)];
  }

  function requestDraw() {
    if (!rafId) {
      rafId = requestAnimationFrame(tick);
    }
  }

  function resize() {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    cssW = rect.width;
    cssH = rect.height;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    draw();
  }

  function setTargetView(u0, u1, immediate = false) {
    const [cu0, cu1] = clampView(u0, u1);
    targetU0 = cu0;
    targetU1 = cu1;
    if (immediate) {
      viewU0 = cu0;
      viewU1 = cu1;
    }
    requestDraw();
  }

  function zoomBy(factor, anchorX = cssW / 2) {
    const centerU = xToU(anchorX);
    const curSpan = targetU1 - targetU0;
    const nextSpan = Math.max(0.016, Math.min(1, curSpan * factor));
    const ratio = (centerU - targetU0) / Math.max(0.0001, curSpan);
    const nextU0 = centerU - ratio * nextSpan;
    setTargetView(nextU0, nextU0 + nextSpan);
    if (options.onZoomChange) options.onZoomChange(1 / nextSpan);
  }

  function resetZoom() {
    setTargetView(0, 1);
    if (options.onZoomChange) options.onZoomChange(1);
  }

  function focusEra(startYear, endYear) {
    const u0 = yearToU(startYear);
    const u1 = yearToU(endYear);
    const pad = Math.max(0.02, (u1 - u0) * 0.18);
    setTargetView(u0 - pad, u1 + pad);
    if (options.onZoomChange) {
      const [cu0, cu1] = clampView(u0 - pad, u1 + pad);
      options.onZoomChange(1 / Math.max(0.016, cu1 - cu0));
    }
  }

  function focusYears(years) {
    const valid = years.filter((y) => Number.isFinite(y));
    if (valid.length === 0) return resetZoom();
    const us = valid.map(yearToU);
    let minU = Math.min(...us);
    let maxU = Math.max(...us);
    const spread = maxU - minU;
    const pad = Math.max(0.09, spread * 0.45);
    minU -= pad;
    maxU += pad;
    if (maxU - minU > 0.85) {
      setTargetView(0, 1);
      if (options.onZoomChange) options.onZoomChange(1);
    } else {
      const [cu0, cu1] = clampView(minU, maxU);
      setTargetView(cu0, cu1);
      if (options.onZoomChange) options.onZoomChange(1 / Math.max(0.016, cu1 - cu0));
    }
  }

  function setGuessYear(y, notify = false) {
    const next = y == null ? null : clampYear(y);
    if (next !== guessYear) {
      guessYear = next;
      if (notify && options.onGuessChange) options.onGuessChange(guessYear);
    }
    requestDraw();
  }

  function setState(next) {
    if (next.interactive !== undefined) interactive = next.interactive;
    if (next.locked !== undefined) locked = next.locked;
    if (next.anchors !== undefined) anchors = next.anchors;
    if (next.summaryRounds !== undefined) summaryRounds = next.summaryRounds;
    if (next.highlightRoundIdx !== undefined) highlightRoundIdx = next.highlightRoundIdx;
    if (next.guessYear !== undefined) guessYear = next.guessYear == null ? null : clampYear(next.guessYear);

    if (next.activeReveal !== undefined) {
      const prevId = activeReveal?.id;
      activeReveal = next.activeReveal;
      if (activeReveal && activeReveal.id !== prevId) {
        revealAnimProgress = 0;
        revealAnimStart = performance.now();
        const ys = [activeReveal.year];
        if (activeReveal.guess?.guessYear) ys.push(activeReveal.guess.guessYear);
        if (Array.isArray(activeReveal.allGuesses)) {
          for (const ag of activeReveal.allGuesses) {
            if (ag.guessYear) ys.push(ag.guessYear);
          }
        }
        focusYears(ys);
      }
    }
    requestDraw();
  }

  function tick(now) {
    rafId = null;
    let needsMore = false;

    const d0 = targetU0 - viewU0;
    const d1 = targetU1 - viewU1;
    if (Math.abs(d0) > 0.00025 || Math.abs(d1) > 0.00025) {
      viewU0 += d0 * 0.22;
      viewU1 += d1 * 0.22;
      needsMore = true;
    } else {
      viewU0 = targetU0;
      viewU1 = targetU1;
    }

    if (activeReveal && revealAnimProgress < 1) {
      const elapsed = now - revealAnimStart;
      revealAnimProgress = Math.min(1, elapsed / 680);
      // Ease out cubic
      needsMore = true;
    }

    draw();
    if (needsMore) {
      rafId = requestAnimationFrame(tick);
    }
  }

  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
  }

  function pickAdaptiveTicks() {
    // Generate candidate tick years across visible span using segment-appropriate steps
    const startYear = uToYear(Math.max(0, viewU0 - 0.02));
    const endYear = uToYear(Math.min(1, viewU1 + 0.02));
    const steps = [1000, 500, 200, 100, 50, 25, 10, 5, 2, 1];
    const ticks = [];

    // Split visible axis into segments matching SCALE_STOPS so each segment picks its own crisp step
    for (let i = 0; i < SCALE_STOPS.length - 1; i++) {
      const [sy0, su0] = SCALE_STOPS[i];
      const [sy1, su1] = SCALE_STOPS[i + 1];
      const visStart = Math.max(sy0, startYear);
      const visEnd = Math.min(sy1, endYear);
      if (visEnd <= visStart) continue;

      const pxPerYear = ((su1 - su0) / (sy1 - sy0)) * ((cssW - PAD_X * 2) / viewSpan());
      const minSpacingPx = 76;
      const rawStep = minSpacingPx / Math.max(0.0001, pxPerYear);
      let chosenStep = 1000;
      for (const s of steps) {
        if (s >= rawStep) chosenStep = s;
      }
      if (rawStep < 1) chosenStep = 1;

      const first = Math.ceil(visStart / chosenStep) * chosenStep;
      for (let y = first; y <= visEnd; y += chosenStep) {
        const yy = y === 0 ? 1 : y;
        ticks.push({ year: yy, major: true });
      }
    }

    // Deduplicate and enforce minimum pixel distance so labels never collide
    ticks.sort((a, b) => a.year - b.year);
    const filtered = [];
    let lastX = -999;
    for (const t of ticks) {
      const x = yearToX(t.year);
      if (x < PAD_X - 6 || x > cssW - PAD_X + 6) continue;
      if (x - lastX >= 62) {
        filtered.push({ ...t, x });
        lastX = x;
      }
    }
    return filtered;
  }

  function draw() {
    const W = cssW;
    const H = cssH;
    const isCompact = H < 175;
    const bandH = isCompact ? 18 : 22;
    const bandY = H - bandH - 6;
    const axisY = Math.round(H * (isCompact ? 0.63 : 0.67));

    ctx.clearRect(0, 0, W, H);

    // Subtle atmospheric radial backdrop
    const bgGrad = ctx.createRadialGradient(W * 0.5, axisY, 10, W * 0.5, axisY, W * 0.6);
    bgGrad.addColorStop(0, "rgba(251, 191, 36, 0.055)");
    bgGrad.addColorStop(0.55, "rgba(19, 26, 37, 0.0)");
    bgGrad.addColorStop(1, "rgba(8, 12, 18, 0.25)");
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, W, H);

    // Era Bands along the bottom
    ctx.save();
    roundRect(PAD_X, bandY, W - PAD_X * 2, bandH, 6);
    ctx.clip();
    for (const band of ERA_BANDS) {
      const x0 = Math.max(PAD_X, yearToX(band.start));
      const x1 = Math.min(W - PAD_X, yearToX(band.end));
      if (x1 <= x0) continue;
      ctx.fillStyle = band.color;
      ctx.fillRect(x0, bandY, x1 - x0, bandH);
      ctx.fillStyle = "rgba(255,255,255,0.06)";
      ctx.fillRect(x0, bandY, 1, bandH);

      const bw = x1 - x0;
      const fontSize = W < 480 ? 9 : 10;
      ctx.font = `700 ${fontSize}px Inter, system-ui, sans-serif`;
      const fullTxt = band.label.toUpperCase();
      const shortTxt = (band.short || band.label).toUpperCase();
      const fullW = ctx.measureText(fullTxt).width;
      const shortW = ctx.measureText(shortTxt).width;
      let chosenTxt = null;
      if (fullW + 10 <= bw) chosenTxt = fullTxt;
      else if (shortW + 6 <= bw) chosenTxt = shortTxt;

      if (chosenTxt) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(x0 + 2, bandY, Math.max(0, bw - 4), bandH);
        ctx.clip();
        ctx.fillStyle = band.accent;
        ctx.globalAlpha = 0.92;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(chosenTxt, (x0 + x1) / 2, bandY + bandH / 2 + 0.5);
        ctx.restore();
      }
    }
    ctx.restore();

    // Era band border
    ctx.strokeStyle = "rgba(56, 72, 98, 0.55)";
    ctx.lineWidth = 1;
    roundRect(PAD_X, bandY, W - PAD_X * 2, bandH, 6);
    ctx.stroke();

    // Main horizontal timeline track
    ctx.strokeStyle = "#334155";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(PAD_X, axisY);
    ctx.lineTo(W - PAD_X, axisY);
    ctx.stroke();

    // Adaptive year ticks & labels
    const ticks = pickAdaptiveTicks();
    ctx.font = "600 11px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    for (const t of ticks) {
      // Subtle vertical guide above axis
      ctx.strokeStyle = "rgba(148, 163, 184, 0.08)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(t.x, 20);
      ctx.lineTo(t.x, axisY);
      ctx.stroke();

      // Tick mark
      ctx.strokeStyle = "#64748b";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(t.x, axisY - 5);
      ctx.lineTo(t.x, axisY + 6);
      ctx.stroke();

      // Label
      ctx.fillStyle = "#94a3b8";
      ctx.fillText(formatYear(t.year), t.x, axisY + 10);
    }

    // --- Summary Mode: Plot All 5 Revealed Rounds ---
    if (summaryRounds && summaryRounds.length > 0) {
      summaryRounds.forEach((r, idx) => {
        if (!r.revealed) return;
        const isHi = highlightRoundIdx === idx;
        const dim = highlightRoundIdx !== -1 && !isHi;
        const tx = yearToX(r.year);
        const gx = r.guess?.guessYear ? yearToX(r.guess.guessYear) : null;
        const color = r.guess?.color || "#34d399";

        ctx.save();
        ctx.globalAlpha = dim ? 0.25 : 1;

        if (gx !== null && Math.abs(gx - tx) > 3) {
          const midX = (gx + tx) / 2;
          const arcH = Math.min(72, Math.max(24, Math.abs(gx - tx) * 0.22));
          ctx.strokeStyle = color;
          ctx.lineWidth = isHi ? 3 : 2;
          ctx.setLineDash(isHi ? [] : [4, 3]);
          ctx.beginPath();
          ctx.moveTo(gx, axisY);
          ctx.quadraticCurveTo(midX, axisY - arcH, tx, axisY);
          ctx.stroke();
          ctx.setLineDash([]);

          // Guess dot
          ctx.fillStyle = "#fbbf24";
          ctx.beginPath();
          ctx.arc(gx, axisY, isHi ? 5.5 : 4, 0, Math.PI * 2);
          ctx.fill();
        }

        // True year stem & numbered badge
        const tierY = 30 + (idx % 2) * 32;
        ctx.strokeStyle = color;
        ctx.lineWidth = isHi ? 2 : 1.25;
        ctx.beginPath();
        ctx.moveTo(tx, axisY);
        ctx.lineTo(tx, tierY + 12);
        ctx.stroke();

        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(tx, axisY, isHi ? 6.5 : 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = "#0c1118";
        ctx.lineWidth = 1.5;
        ctx.stroke();

        // Compact label pill
        let sumTitle = r.title;
        if (sumTitle.length > 28) {
          const cut = sumTitle.slice(0, 27);
          const sp = cut.lastIndexOf(" ");
          sumTitle = (sp > 12 ? cut.slice(0, sp) : cut).trim() + "…";
        }
        const label = isHi ? `#${idx + 1} ${sumTitle} (${formatYear(r.year)})` : `#${idx + 1} · ${formatYear(r.year)}`;
        ctx.font = isHi ? "700 11px Inter, system-ui, sans-serif" : "600 10px Inter, system-ui, sans-serif";
        const tw = ctx.measureText(label).width;
        const pw = tw + 14;
        const px = Math.max(PAD_X, Math.min(W - PAD_X - pw, tx - pw / 2));
        ctx.fillStyle = isHi ? "#1e293b" : "rgba(19, 26, 37, 0.92)";
        ctx.strokeStyle = color;
        ctx.lineWidth = isHi ? 1.5 : 1;
        roundRect(px, tierY - 10, pw, 22, 6);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = "#f8fafc";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(label, px + pw / 2, tierY + 1);

        ctx.restore();
      });
      return;
    }

    // --- Anchored Previous Rounds (Triangulation Aid!) ---
    const visibleAnchors = anchors
      .filter((a) => a.revealed && (!activeReveal || a.id !== activeReveal.id))
      .map((a) => ({ ...a, x: yearToX(a.year) }))
      .filter((a) => a.x >= PAD_X - 10 && a.x <= W - PAD_X + 10)
      .sort((a, b) => a.x - b.x);

    // Assign non-overlapping vertical tiers for anchor pills
    const tierEnds = [-999, -999, -999];
    visibleAnchors.forEach((a) => {
      let shortTitle = a.title;
      if (shortTitle.length > 22) {
        const cut = shortTitle.slice(0, 21);
        const sp = cut.lastIndexOf(" ");
        shortTitle = (sp > 10 ? cut.slice(0, sp) : cut).trim() + "…";
      }
      const text = `${shortTitle} · ${formatYear(a.year)}`;
      ctx.font = "600 10px Inter, system-ui, sans-serif";
      const pw = ctx.measureText(text).width + 14;
      let tier = 0;
      for (let t = 0; t < tierEnds.length; t++) {
        if (a.x - pw / 2 > tierEnds[t] + 6) {
          tier = t;
          break;
        }
        tier = (t + 1) % tierEnds.length;
      }
      tierEnds[tier] = a.x + pw / 2;
      a._pw = pw;
      a._text = text;
      a._y = 22 + tier * 26;
      a._px = Math.max(PAD_X, Math.min(W - PAD_X - pw, a.x - pw / 2));
    });

    for (const a of visibleAnchors) {
      const isHover = hoverAnchor && hoverAnchor.id === a.id;
      ctx.strokeStyle = isHover ? "rgba(52, 211, 153, 0.75)" : "rgba(148, 163, 184, 0.28)";
      ctx.lineWidth = isHover ? 1.5 : 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(a.x, a._y + 10);
      ctx.lineTo(a.x, axisY);
      ctx.stroke();
      ctx.setLineDash([]);

      // Anchor dot on axis
      ctx.fillStyle = isHover ? "#34d399" : "#64748b";
      ctx.beginPath();
      ctx.arc(a.x, axisY, isHover ? 4.5 : 3.5, 0, Math.PI * 2);
      ctx.fill();

      // Pill
      ctx.fillStyle = isHover ? "#162436" : "rgba(19, 26, 37, 0.88)";
      ctx.strokeStyle = isHover ? "#34d399" : "rgba(71, 85, 105, 0.6)";
      ctx.lineWidth = 1;
      roundRect(a._px, a._y - 9, a._pw, 20, 5);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = isHover ? "#f8fafc" : "#cbd5e1";
      ctx.font = "600 10px Inter, system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(a._text, a._px + a._pw / 2, a._y + 1);
    }

    // Store layout for hover hit-testing
    canvas._anchorHits = visibleAnchors;

    // --- Active Reveal Arc & Pins ---
    if (activeReveal) {
      const ease = 1 - Math.pow(1 - revealAnimProgress, 3);
      const tx = yearToX(activeReveal.year);

      // Draw multiplayer pins first if versus mode
      if (Array.isArray(activeReveal.allGuesses) && activeReveal.allGuesses.length > 0) {
        for (const ag of activeReveal.allGuesses) {
          if (ag.guessYear == null) continue;
          const gx = yearToX(ag.guessYear);
          const pCol = ag.playerColor || "#fbbf24";
          drawArcPartial(gx, tx, axisY, pCol, ease, 2.2);

          ctx.fillStyle = pCol;
          ctx.beginPath();
          ctx.arc(gx, axisY, 5.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = "#0c1118";
          ctx.lineWidth = 1.5;
          ctx.stroke();

          // Player initials pill below or above
          const tag = `${(ag.name || "?").slice(0, 8)} · ${formatYear(ag.guessYear)}`;
          ctx.font = "700 10px Inter, system-ui, sans-serif";
          const tw = ctx.measureText(tag).width + 12;
          const px = Math.max(PAD_X, Math.min(W - PAD_X - tw, gx - tw / 2));
          ctx.fillStyle = "rgba(15, 23, 42, 0.92)";
          ctx.strokeStyle = pCol;
          ctx.lineWidth = 1.2;
          roundRect(px, axisY - 38, tw, 20, 5);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = "#f8fafc";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(tag, px + tw / 2, axisY - 28);
        }
      } else if (activeReveal.guess) {
        const g = activeReveal.guess;
        const gx = yearToX(g.guessYear);
        const arcColor = g.color || "#fbbf24";
        const pxGap = Math.abs(gx - tx);

        if (g.diff > 0 && pxGap > 3) {
          drawArcPartial(gx, tx, axisY, arcColor, ease, 3);

          // Delta pill: sit neatly at arc apex when wide, or tucked cleanly above the stacked pins when tight
          if (ease > 0.55) {
            const midX = (gx + tx) / 2;
            const arcH = Math.min(78, Math.max(30, pxGap * 0.24));
            const deltaTxt = `Δ ${g.diff} yr${g.diff === 1 ? "" : "s"}`;
            ctx.font = "700 11px ui-monospace, SFMono-Regular, Menlo, monospace";
            const dw = ctx.measureText(deltaTxt).width + 14;
            const dx = Math.max(PAD_X, Math.min(W - PAD_X - dw, midX - dw / 2));
            const dy = pxGap >= 96 ? axisY - arcH * 0.62 - 11 : axisY - 104;
            ctx.save();
            ctx.globalAlpha = Math.min(1, (ease - 0.55) / 0.35);
            ctx.fillStyle = "#0f172a";
            ctx.strokeStyle = arcColor;
            ctx.lineWidth = 1.5;
            roundRect(dx, dy, dw, 21, 99);
            ctx.fill();
            ctx.stroke();
            ctx.fillStyle = arcColor;
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.fillText(deltaTxt, dx + dw / 2, dy + 10.5);
            ctx.restore();
          }
        }

        // Player guess pin (skip duplicate pill on exact match — show single celebratory beacon below)
        if (g.diff > 0) {
          drawPin(gx, axisY, "#fbbf24", `You · ${formatYear(g.guessYear)}`, false, pxGap < 105 ? -72 : -44);
        }
      }

      // True year glowing beacon pin
      const isExactSolo = !Array.isArray(activeReveal.allGuesses) && activeReveal.guess?.diff === 0;
      ctx.save();
      ctx.globalAlpha = Math.min(1, ease * 1.4);
      const glowR = 14 + (1 - ease) * 18;
      const gRad = ctx.createRadialGradient(tx, axisY, 2, tx, axisY, glowR);
      gRad.addColorStop(0, "rgba(52, 211, 153, 0.65)");
      gRad.addColorStop(1, "rgba(52, 211, 153, 0)");
      ctx.fillStyle = gRad;
      ctx.beginPath();
      ctx.arc(tx, axisY, glowR, 0, Math.PI * 2);
      ctx.fill();
      drawPin(
        tx,
        axisY,
        "#34d399",
        isExactSolo ? `🎯 Exact · ${formatYear(activeReveal.year)}` : `Actual · ${formatYear(activeReveal.year)}`,
        true,
        -44
      );
      ctx.restore();
      return;
    }

    // --- Interactive Guessing Pin ---
    if (hoverX !== null && interactive && !locked && !dragMode) {
      const hx = Math.max(PAD_X, Math.min(W - PAD_X, hoverX));
      const hoverYr = uToYear(xToU(hx));
      const pinX = guessYear != null ? yearToX(guessYear) : -9999;
      const nearPlacedPin = guessYear != null && Math.abs(hx - pinX) < 58;
      const sameAsPlaced = guessYear != null && hoverYr === guessYear && Math.abs(hx - pinX) < 20;

      // Dashed vertical cursor guide
      ctx.strokeStyle = "rgba(251, 191, 36, 0.34)";
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(hx, 22);
      ctx.lineTo(hx, axisY);
      ctx.stroke();
      ctx.setLineDash([]);

      // Subtle axis preview node
      if (!sameAsPlaced) {
        ctx.fillStyle = "rgba(251, 191, 36, 0.25)";
        ctx.beginPath();
        ctx.arc(hx, axisY, 7, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "rgba(251, 191, 36, 0.85)";
        ctx.beginPath();
        ctx.arc(hx, axisY, 3.5, 0, Math.PI * 2);
        ctx.fill();

        // Floating hover year preview pill (lifted above placed pin if nearby so they never collide)
        const hoverLabel = formatYear(hoverYr);
        ctx.font = "600 11px ui-monospace, SFMono-Regular, Menlo, monospace";
        const htw = ctx.measureText(hoverLabel).width;
        const hpw = htw + 16;
        const hph = 22;
        const hoverOffsetY = nearPlacedPin ? (isCompact ? -68 : -76) : (isCompact ? -38 : -46);
        const hbx = Math.max(PAD_X, Math.min(W - PAD_X - hpw, hx - hpw / 2));
        const hby = Math.max(8, axisY + hoverOffsetY - hph / 2);

        ctx.save();
        ctx.fillStyle = "rgba(15, 23, 42, 0.92)";
        ctx.strokeStyle = "rgba(251, 191, 36, 0.65)";
        ctx.lineWidth = 1.25;
        roundRect(hbx, hby, hpw, hph, 6);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = "#fde68a";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(hoverLabel, hbx + hpw / 2, hby + hph / 2 + 0.5);
        ctx.restore();
      }
    }

    if (guessYear != null) {
      const px = yearToX(guessYear);
      if (px >= PAD_X - 4 && px <= W - PAD_X + 4) {
        const pinColor = locked ? "#60a5fa" : "#fbbf24";
        // Lift year pill higher while thumb-scrubbing on touchscreens so finger never covers it
        const offsetY = isTouchDraggingPin ? (isCompact ? -58 : -74) : (isCompact ? -38 : -46);
        drawPin(px, axisY, pinColor, locked ? `Locked · ${formatYear(guessYear)}` : formatYear(guessYear), true, offsetY);
      }
    }
  }

  function drawArcPartial(gx, tx, axisY, color, t, lineWidth) {
    const midX = (gx + tx) / 2;
    const arcH = Math.min(78, Math.max(30, Math.abs(gx - tx) * 0.24));
    const ctrlY = axisY - arcH;
    const steps = 28;
    const maxStep = Math.max(1, Math.round(steps * t));
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.beginPath();
    for (let i = 0; i <= maxStep; i++) {
      const s = i / steps;
      const omt = 1 - s;
      const x = omt * omt * gx + 2 * omt * s * midX + s * s * tx;
      const y = omt * omt * axisY + 2 * omt * s * ctrlY + s * s * axisY;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  function drawPin(x, axisY, color, label, emphasized, labelOffsetY) {
    const W = cssW;
    // Vertical stem
    ctx.strokeStyle = color;
    ctx.lineWidth = emphasized ? 2.2 : 1.5;
    ctx.beginPath();
    ctx.moveTo(x, axisY + labelOffsetY + 13);
    ctx.lineTo(x, axisY);
    ctx.stroke();

    // Glowing node on axis
    if (emphasized) {
      ctx.fillStyle = color;
      ctx.globalAlpha = 0.22;
      ctx.beginPath();
      ctx.arc(x, axisY, 11, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
    }

    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, axisY, emphasized ? 6 : 4.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#0c1118";
    ctx.lineWidth = 2;
    ctx.stroke();

    // Floating year pill
    ctx.font = emphasized
      ? "700 12px ui-monospace, SFMono-Regular, Menlo, monospace"
      : "600 11px ui-monospace, SFMono-Regular, Menlo, monospace";
    const tw = ctx.measureText(label).width;
    const pw = tw + 18;
    const ph = emphasized ? 26 : 22;
    const bx = Math.max(PAD_X, Math.min(W - PAD_X - pw, x - pw / 2));
    const by = axisY + labelOffsetY - ph / 2;

    ctx.fillStyle = emphasized ? color : "#131a25";
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    roundRect(bx, by, pw, ph, 7);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = emphasized ? "#09111f" : "#f8fafc";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, bx + pw / 2, by + ph / 2 + 0.5);
  }

  // --- Pointer & Wheel Handlers ---
  function getLocalPos(e) {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  function onPointerDown(e) {
    if (e.pointerType === "mouse" && e.button !== 0 && e.button !== 1) return;
    if (e.pointerType === "touch") e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    const pos = getLocalPos(e);
    activePointers.set(e.pointerId, pos);

    // 2-finger pinch-to-zoom on touchscreens
    if (activePointers.size === 2) {
      const [p1, p2] = [...activePointers.values()];
      dragMode = "pinch";
      isTouchDraggingPin = false;
      pinchStartDist = Math.max(20, Math.hypot(p2.x - p1.x, p2.y - p1.y));
      pinchStartSpan = viewU1 - viewU0;
      pinchStartMidU = xToU((p1.x + p2.x) / 2);
      return;
    }

    const { x } = pos;
    dragStartX = x;
    dragStartU0 = viewU0;
    dragStartU1 = viewU1;
    dragMoved = false;

    const pinX = guessYear != null ? yearToX(guessYear) : -9999;
    const hitRadius = e.pointerType === "touch" ? 44 : 30;
    const nearPin = guessYear != null && Math.abs(x - pinX) < hitRadius;
    const isZoomed = viewSpan() < 0.98;

    if (e.shiftKey || e.button === 1 || !interactive || locked || (isZoomed && !nearPin)) {
      dragMode = "pan";
      isTouchDraggingPin = false;
      canvas.style.cursor = "grabbing";
    } else {
      dragMode = "pin";
      isTouchDraggingPin = e.pointerType === "touch";
      const nextYear = uToYear(xToU(x));
      setGuessYear(nextYear, true);
      if (options.onScrubTick) options.onScrubTick();
    }
  }

  function onPointerMove(e) {
    const pos = getLocalPos(e);
    const { x, y } = pos;
    if (activePointers.has(e.pointerId)) {
      activePointers.set(e.pointerId, pos);
    }

    if (dragMode === "pinch" && activePointers.size >= 2) {
      const [p1, p2] = [...activePointers.values()];
      const dist = Math.max(20, Math.hypot(p2.x - p1.x, p2.y - p1.y));
      const scale = pinchStartDist / dist;
      const nextSpan = Math.max(0.016, Math.min(1, pinchStartSpan * scale));
      const midX = (p1.x + p2.x) / 2;
      const innerW = Math.max(10, cssW - PAD_X * 2);
      const frac = (midX - PAD_X) / innerW;
      const nextU0 = pinchStartMidU - frac * nextSpan;
      setTargetView(nextU0, nextU0 + nextSpan, true);
      if (options.onZoomChange) options.onZoomChange(1 / nextSpan);
      return;
    }

    hoverX = e.pointerType === "mouse" ? x : null;

    if (dragMode === "pin" && interactive && !locked) {
      dragMoved = true;
      const nextYear = uToYear(xToU(x));
      if (nextYear !== guessYear) {
        setGuessYear(nextYear, true);
        if (options.onScrubTick) options.onScrubTick();
      }
      return;
    }

    if (dragMode === "pan") {
      const dx = x - dragStartX;
      if (Math.abs(dx) > 5) dragMoved = true;
      const innerW = Math.max(10, cssW - PAD_X * 2);
      const du = -(dx / innerW) * (dragStartU1 - dragStartU0);
      setTargetView(dragStartU0 + du, dragStartU1 + du, true);
      return;
    }

    // Check anchor hover
    let found = null;
    const list = canvas._anchorHits || [];
    for (let i = list.length - 1; i >= 0; i--) {
      const a = list[i];
      if (x >= a._px && x <= a._px + a._pw && y >= a._y - 10 && y <= a._y + 11) {
        found = a;
        break;
      }
    }
    if (found?.id !== hoverAnchor?.id) {
      hoverAnchor = found;
      canvas.title = found ? `${found.title} (${formatYear(found.year)}) — ${found.location}` : "";
    }

    // Play subtle tick sound as mouse hovers across different years on the timeline
    if (e.pointerType === "mouse" && interactive && !locked && !dragMode) {
      const nextHoverYear = uToYear(xToU(x));
      if (nextHoverYear !== lastHoverYear) {
        if (lastHoverYear !== null && options.onHoverTick) {
          options.onHoverTick();
        }
        lastHoverYear = nextHoverYear;
      }
    }
    requestDraw();
  }

  function onPointerUp(e) {
    activePointers.delete(e.pointerId);
    if (dragMode === "pinch") {
      if (activePointers.size < 2) {
        dragMode = null;
      }
      return;
    }
    if (dragMode === "pan" && !dragMoved && interactive && !locked) {
      // A clean tap while zoomed in places the pin there!
      const { x } = getLocalPos(e);
      const nextYear = uToYear(xToU(x));
      setGuessYear(nextYear, true);
      if (options.onScrubTick) options.onScrubTick();
    }
    dragMode = null;
    isTouchDraggingPin = false;
    canvas.style.cursor = interactive && !locked ? "crosshair" : "grab";
    requestDraw();
  }

  function onPointerLeave() {
    hoverX = null;
    hoverAnchor = null;
    lastHoverYear = null;
    requestDraw();
  }

  function onWheel(e) {
    e.preventDefault();
    const { x } = getLocalPos(e);
    const factor = e.deltaY > 0 ? 1.24 : 0.8;
    zoomBy(factor, x);
  }

  function onDblClick(e) {
    const { x } = getLocalPos(e);
    zoomBy(0.45, x);
  }

  function onTouchStart(e) {
    e.preventDefault();
  }

  canvas.addEventListener("touchstart", onTouchStart, { passive: false });
  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointercancel", onPointerUp);
  canvas.addEventListener("pointerleave", onPointerLeave);
  canvas.addEventListener("wheel", onWheel, { passive: false });
  canvas.addEventListener("dblclick", onDblClick);

  const ro = new ResizeObserver(resize);
  ro.observe(canvas);
  resize();

  return {
    setState,
    setGuessYear,
    zoomBy,
    resetZoom,
    focusEra,
    focusYears,
    resize,
    destroy() {
      if (rafId) cancelAnimationFrame(rafId);
      ro.disconnect();
      canvas.removeEventListener("touchstart", onTouchStart);
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointercancel", onPointerUp);
      canvas.removeEventListener("pointerleave", onPointerLeave);
      canvas.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("dblclick", onDblClick);
    },
  };
}

// --- Main Era Game Client Factory ---
export function createClient() {
  let root = null;
  let ctxOpts = null;
  let timeline = null;
  let sound = createSoundEngine();

  // Client state
  let mode = "daily"; // "daily" | "practice" | "versus"
  let runData = null; // Payload from API or room.gameState
  let roomMeta = null;
  let activeGuessYear = null;
  let preferredSign = 1; // 1 = CE, -1 = BCE when typing before placing a pin
  let showingReveal = null; // The reveal object currently on screen before clicking Next
  let submitting = false;
  let zoomLevel = 1;
  let highlightRound = -1;
  let countdownTimer = null;
  let showLeaderboardModal = false;
  let lbTab = "daily"; // "daily" | "allTime"
  let editingTopbarName = false;
  let confirmingHint = false;
  let loadingHint = false;
  let lightboxImg = null; // { url, caption }

  function getPlayerName() {
    const el = document.getElementById("player-name");
    return (el?.value || localStorage.getItem("hub_player_name") || "").trim();
  }

  async function saveDisplayName(rawName) {
    const cleaned = String(rawName || "").trim().slice(0, 20);
    if (!cleaned) {
      toast("Enter a name first.");
      return false;
    }
    const nameEl = document.getElementById("player-name");
    if (nameEl) nameEl.value = cleaned;
    localStorage.setItem("hub_player_name", cleaned);

    if (ctxOpts?.setPlayerName) {
      await ctxOpts.setPlayerName(cleaned);
    } else {
      try {
        await fetch("./api/era/profile", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ playerId: ctxOpts.playerId, playerName: cleaned }),
        });
      } catch {
        // ignore
      }
    }

    // Refresh local leaderboard rows immediately
    if (runData) {
      for (const r of runData.leaderboard || []) {
        if (r.playerId === ctxOpts.playerId) r.name = cleaned;
      }
      for (const r of runData.allTime || []) {
        if (r.playerId === ctxOpts.playerId) r.name = cleaned;
      }
    }
    editingTopbarName = false;
    toast(`Saved leaderboard name: ${cleaned}`);
    render();
    return true;
  }

  function toast(msg) {
    if (ctxOpts?.showToast) ctxOpts.showToast(msg);
  }

  // --- API Helpers for Standalone Daily & Practice ---
  async function loadDaily() {
    mode = "daily";
    showingReveal = null;
    highlightRound = -1;
    renderLoading("Loading today's historical timeline…");
    try {
      const qs = new URLSearchParams({
        pid: ctxOpts.playerId || "",
        name: getPlayerName(),
      });
      const res = await fetch(`./api/era/daily?${qs.toString()}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to load Daily");
      runData = data;
      resetGuessForNextRound();
      render();
    } catch (err) {
      toast(err.message || "Could not load Era Daily.");
    }
  }

  async function startPractice() {
    mode = "practice";
    showingReveal = null;
    highlightRound = -1;
    renderLoading("Shuffling 5 moments across human history…");
    try {
      const res = await fetch("./api/era/practice/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ playerId: ctxOpts.playerId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to start Practice");
      runData = data;
      resetGuessForNextRound();
      render();
    } catch (err) {
      toast(err.message || "Could not start Practice run.");
    }
  }

  async function submitStandaloneGuess() {
    if (submitting || activeGuessYear == null || !runData || runData.status !== "playing" || showingReveal) return;
    submitting = true;
    sound.playLock();
    updateLockButton();
    try {
      const endpoint = mode === "daily" ? "./api/era/daily/guess" : "./api/era/practice/guess";
      const body =
        mode === "daily"
          ? {
              playerId: ctxOpts.playerId,
              playerName: getPlayerName(),
              guessYear: activeGuessYear,
              roundIdx: runData.currentRound,
              dateKey: runData.dateKey,
            }
          : {
              runId: runData.runId,
              guessYear: activeGuessYear,
              roundIdx: runData.currentRound,
            };

      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not submit guess");

      if (data.state) runData = data.state;
      if (data.reveal) {
        showingReveal = data.reveal;
        sound.playReveal(data.reveal.guess?.score || 0);
      }
      render();
    } catch (err) {
      toast(err.message || "Guess submission failed.");
    } finally {
      submitting = false;
      updateLockButton();
    }
  }

  async function revealHint() {
    if (loadingHint || !runData) return;
    if (mode === "versus") {
      confirmingHint = false;
      ctxOpts.sendAction({ type: "use_hint" });
      return;
    }
    if (runData.status !== "playing" || showingReveal) return;
    loadingHint = true;
    render();
    try {
      const endpoint = mode === "daily" ? "./api/era/daily/hint" : "./api/era/practice/hint";
      const body =
        mode === "daily"
          ? {
              playerId: ctxOpts.playerId,
              playerName: getPlayerName(),
              roundIdx: runData.currentRound,
              dateKey: runData.dateKey,
            }
          : {
              runId: runData.runId,
              roundIdx: runData.currentRound,
            };
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not reveal hint");
      if (data.state) runData = data.state;
      confirmingHint = false;
      sound.playTick();
    } catch (err) {
      toast(err.message || "Hint failed.");
    } finally {
      loadingHint = false;
      render();
    }
  }

  function advanceFromReveal() {
    if (!showingReveal) return;
    showingReveal = null;
    confirmingHint = false;
    resetGuessForNextRound();
    if (timeline) timeline.resetZoom();
    zoomLevel = 1;
    render();
  }

  function resetGuessForNextRound() {
    activeGuessYear = null;
    preferredSign = 1;
  }

  function buildShareText() {
    if (!runData) return "";
    const isDaily = mode === "daily";
    const header = isDaily
      ? `Era #${runData.puzzleNumber} — ${runData.totalScore.toLocaleString()}/5,000`
      : `Era Practice — ${runData.totalScore.toLocaleString()}/5,000`;
    const tiles = (runData.emojis || []).join("");
    const url = `${location.origin}${location.pathname}?game=era`;
    return `${header}\n${tiles}\n${url}`;
  }

  function renderLoading(text) {
    if (!root) return;
    root.innerHTML = `<div class="era-loading"><div class="era-spinner"></div><div>${escapeHtml(text)}</div></div>`;
  }

  function renderTopbar() {
    if (!ctxOpts?.topbarCenter || !runData) return;
    const rounds = runData.rounds || [];
    const pips = rounds
      .map((r, idx) => {
        if (r.revealed && r.guess) {
          return `<span class="era-pip done" style="background:${r.guess.color}" title="Round ${idx + 1}: ${r.guess.score} pts">${r.guess.emoji}</span>`;
        }
        const isCur =
          mode === "versus" ? idx === runData.roundIdx : idx === runData.currentRound && !showingReveal;
        return `<span class="era-pip ${isCur ? "active" : ""}">${idx + 1}</span>`;
      })
      .join("");

    let badge = "";
    if (mode === "daily") {
      badge = `<span class="era-mode-pill daily">Daily #${runData.puzzleNumber} · ${formatDateBadge(runData.dateKey)}</span>`;
    } else if (mode === "practice") {
      badge = `<span class="era-mode-pill practice">Practice</span>`;
    } else {
      const timerTxt = runData.phase === "guessing" ? ` · ${runData.timeLeft}s` : "";
      badge = `<span class="era-mode-pill versus">Versus${timerTxt}</span>`;
    }

    let scoreVal = runData.totalScore || 0;
    if (mode === "versus") {
      const me = (runData.standings || []).find((s) => s.id === ctxOpts.playerId);
      scoreVal = me ? me.totalScore : 0;
    }

    const signedInUser = ctxOpts?.getUser?.() || null;
    const currentName = signedInUser ? signedInUser.displayName : getPlayerName();
    // When signed in, the topbar-right already displays the user's Discord avatar & profile menu
    const nameWidgetHtml = signedInUser
      ? ""
      : editingTopbarName
        ? `<form id="era-tb-name-form" class="era-tb-name-form">
             <input id="era-tb-name-input" type="text" maxlength="20" value="${escapeHtml(currentName)}" placeholder="Your name…" />
             <button type="submit" class="era-mini-btn save">Save</button>
           </form>`
        : `<button class="btn ghost sm era-name-chip ${currentName ? "" : "unset"}" id="era-name-chip" title="Set display name for leaderboards">
             👤 ${escapeHtml(currentName || "Set name")}
           </button>`;

    ctxOpts.topbarCenter.innerHTML = `
      <div class="era-topbar">
        ${badge}
        <div class="era-pips">${pips}</div>
        <div class="era-score-pill"><strong>${scoreVal.toLocaleString()}</strong><span>/ 5,000</span></div>
        ${nameWidgetHtml}
        ${mode === "daily" ? `<button class="btn ghost sm era-tb-btn" id="era-lb-open" title="Daily & All-Time Leaderboard">🏆</button>` : ""}
        <button class="btn ghost sm era-tb-btn" id="era-mute-btn" title="${sound.muted ? "Unmute sound" : "Mute sound"}">${sound.muted ? "🔇" : "🔊"}</button>
      </div>
    `;

    const nameChip = ctxOpts.topbarCenter.querySelector("#era-name-chip");
    if (nameChip) {
      nameChip.addEventListener("click", () => {
        editingTopbarName = true;
        renderTopbar();
        const inp = ctxOpts.topbarCenter.querySelector("#era-tb-name-input");
        if (inp) {
          inp.focus();
          inp.select();
        }
      });
    }
    const nameForm = ctxOpts.topbarCenter.querySelector("#era-tb-name-form");
    if (nameForm) {
      const inp = nameForm.querySelector("#era-tb-name-input");
      inp?.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
          editingTopbarName = false;
          renderTopbar();
        }
      });
      nameForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        await saveDisplayName(inp?.value || "");
      });
    }

    const muteBtn = ctxOpts.topbarCenter.querySelector("#era-mute-btn");
    if (muteBtn) {
      muteBtn.addEventListener("click", () => {
        sound.toggle();
        renderTopbar();
      });
    }
    const lbBtn = ctxOpts.topbarCenter.querySelector("#era-lb-open");
    if (lbBtn) {
      lbBtn.addEventListener("click", () => {
        showLeaderboardModal = true;
        renderModal();
      });
    }
  }

  function updateYearInputsUI() {
    if (!root) return;
    const yearInput = root.querySelector("#era-year-input");
    const eraToggle = root.querySelector("#era-bce-btn");
    const hasPin = activeGuessYear != null;
    if (hasPin) preferredSign = activeGuessYear < 0 ? -1 : 1;
    if (yearInput && document.activeElement !== yearInput) {
      yearInput.value = hasPin ? String(Math.abs(activeGuessYear)) : "";
    }
    if (eraToggle) {
      const isBce = hasPin ? activeGuessYear < 0 : preferredSign < 0;
      eraToggle.textContent = isBce ? "BCE" : "CE";
      eraToggle.classList.toggle("is-bce", isBce);
    }
    const isLocked = mode === "versus" && runData?.rounds?.[runData.roundIdx]?.myLockedGuess != null;
    root.querySelectorAll(".era-nudge-btn").forEach((btn) => {
      btn.disabled = !hasPin || isLocked;
    });
    updateLockButton();
  }

  function updateLockButton() {
    if (!root) return;
    const btn = root.querySelector("#era-lock-btn");
    if (!btn) return;
    if (submitting) {
      btn.textContent = "Locking…";
      btn.disabled = true;
      return;
    }
    const isLocked = mode === "versus" && runData?.rounds?.[runData.roundIdx]?.myLockedGuess != null;
    if (isLocked && activeGuessYear != null) {
      btn.disabled = true;
      btn.textContent = `Locked ${formatYear(activeGuessYear)} · Waiting…`;
      return;
    }
    if (activeGuessYear == null) {
      btn.disabled = true;
      btn.textContent = "Place pin on timeline";
      return;
    }
    btn.disabled = false;
    btn.textContent = `Lock In ${formatYear(activeGuessYear)}`;
  }

  function updateZoomReadout(z) {
    zoomLevel = z;
    const el = root?.querySelector("#era-zoom-badge");
    if (el) {
      el.textContent = `${z.toFixed(1)}×`;
      el.classList.toggle("zoomed", z > 1.08);
    }
  }

  function renderLeaderboardTable(dailyRows, allTimeRows) {
    const activeRows = lbTab === "daily" ? dailyRows || [] : allTimeRows || [];
    if (lbTab === "daily") {
      if (activeRows.length === 0) {
        return `<div class="muted era-empty-lb">Complete today's 5 events to claim #1 on the Daily Leaderboard.</div>`;
      }
      return `
        <table class="hist-tbl era-lb-tbl">
          <thead>
            <tr><th>#</th><th>Player</th><th>Rounds</th><th class="hist-num">Score</th><th class="hist-num">Avg Err</th></tr>
          </thead>
          <tbody>
            ${activeRows
              .map((r, i) => {
                const avgErr = Math.round((r.totalDiff || 0) / 5);
                return `
                  <tr class="${r.playerId === ctxOpts.playerId ? "me" : ""}">
                    <td style="color:var(--muted)">${i === 0 ? "👑" : i + 1}</td>
                    <td><div class="hist-player">${r.avatarUrl ? `<img class="lb-avatar" src="${escapeHtml(r.avatarUrl)}" alt="" />` : ""}<strong>${escapeHtml(r.name)}</strong></div></td>
                    <td class="era-lb-emojis">${(r.emojis || []).join("")}</td>
                    <td class="hist-num hi" style="color:var(--gold)">${r.totalScore.toLocaleString()}</td>
                    <td class="hist-num">${avgErr}y</td>
                  </tr>
                `;
              })
              .join("")}
          </tbody>
        </table>
      `;
    } else {
      if (activeRows.length === 0) {
        return `<div class="muted era-empty-lb">No completed dailies recorded yet.</div>`;
      }
      return `
        <table class="hist-tbl era-lb-tbl">
          <thead>
            <tr><th>#</th><th>Player</th><th class="hist-num">Best</th><th class="hist-num">Avg</th><th class="hist-num">Dailies</th><th class="hist-num">Streak</th><th class="hist-num">🎯</th></tr>
          </thead>
          <tbody>
            ${activeRows
              .map(
                (r, i) => `
                  <tr class="${r.playerId === ctxOpts.playerId ? "me" : ""}">
                    <td style="color:var(--muted)">${i === 0 ? "👑" : i + 1}</td>
                    <td><div class="hist-player">${r.avatarUrl ? `<img class="lb-avatar" src="${escapeHtml(r.avatarUrl)}" alt="" />` : ""}<strong>${escapeHtml(r.name)}</strong></div></td>
                    <td class="hist-num hi" style="color:var(--gold)">${r.bestScore.toLocaleString()}</td>
                    <td class="hist-num">${r.avgScore.toLocaleString()}</td>
                    <td class="hist-num">${r.dailiesPlayed}</td>
                    <td class="hist-num">${r.currentStreak > 0 ? `🔥${r.currentStreak}` : "—"}</td>
                    <td class="hist-num">${r.totalExact || 0}</td>
                  </tr>
                `
              )
              .join("")}
          </tbody>
        </table>
      `;
    }
  }

  function renderModal() {
    let overlay = root?.querySelector("#era-lb-modal");
    if (!showLeaderboardModal || !runData) {
      if (overlay) overlay.remove();
      return;
    }
    if (!overlay) {
      overlay = document.createElement("div");
      overlay.id = "era-lb-modal";
      overlay.className = "era-modal-backdrop";
      root.appendChild(overlay);
      overlay.innerHTML = `
        <div class="era-modal era-modal-wide">
          <div class="era-modal-head">
            <div>
              <h3>Era Group Dashboard</h3>
              <div class="muted" style="font-size:0.78rem">Daily Standings · Today's Five · Score Spread</div>
            </div>
            <button class="btn ghost sm" id="era-modal-close">✕</button>
          </div>
          <div class="era-modal-body" id="era-modal-dash-body"></div>
        </div>
      `;
      overlay.addEventListener("click", (e) => {
        if (e.target === overlay) {
          showLeaderboardModal = false;
          renderModal();
        }
      });
      overlay.querySelector("#era-modal-close").addEventListener("click", () => {
        showLeaderboardModal = false;
        renderModal();
      });
      const bodyEl = overlay.querySelector("#era-modal-dash-body");
      const dash = createEraDashboard(bodyEl, {
        getPlayerId: () => ctxOpts.playerId,
      });
      dash.load(runData.dateKey);
    }
  }

  function renderLightbox() {
    let lb = root?.querySelector("#era-lightbox");
    if (!lightboxImg) {
      if (lb) lb.remove();
      return;
    }
    if (!lb) {
      lb = document.createElement("div");
      lb.id = "era-lightbox";
      lb.className = "era-modal-backdrop";
      root.appendChild(lb);
    }
    lb.innerHTML = `
      <div class="era-lightbox-card">
        <img src="${escapeHtml(lightboxImg.url)}" alt="${escapeHtml(lightboxImg.caption || "Historical artwork")}" />
        <div class="era-lightbox-foot">
          <span>${escapeHtml(lightboxImg.caption || "Historical artwork")}</span>
          <button class="btn ghost sm" id="era-lb-close">Close</button>
        </div>
      </div>
    `;
    lb.addEventListener("click", (e) => {
      if (e.target === lb) {
        lightboxImg = null;
        renderLightbox();
      }
    });
    lb.querySelector("#era-lb-close")?.addEventListener("click", () => {
      lightboxImg = null;
      renderLightbox();
    });
  }

  function renderDifficultyBadge(round) {
    const d = round.difficulty || 2;
    const label = round.difficultyLabel || (d === 1 ? "Iconic" : d === 3 ? "Deep Cut" : "Medium");
    const stars = d === 1 ? "★" : d === 2 ? "★★" : "★★★";
    return `<span class="era-diff-pill d${d}">${stars} ${escapeHtml(label)}</span>`;
  }

  function render() {
    if (!root || !runData) return;
    renderTopbar();

    // Determine view state:
    // 1. Versus finished OR Standalone finished (and user already clicked past final reveal)
    const isFinished =
      mode === "versus"
        ? runData.phase === "finished"
        : runData.status === "finished" && !showingReveal;

    if (isFinished) {
      renderSummary();
      renderModal();
      return;
    }

    // Active gameplay (guessing or reveal)
    const revealObj =
      mode === "versus"
        ? runData.phase === "reveal"
          ? runData.rounds[runData.roundIdx]
          : null
        : showingReveal;

    const activeRound =
      revealObj ||
      (mode === "versus" ? runData.rounds[runData.roundIdx] : runData.rounds[runData.currentRound]);

    if (!activeRound) return;

    const revealedAnchors = (runData.rounds || []).filter(
      (r) => r.revealed && (!revealObj || r.id !== revealObj.id)
    );
    const isVersusLocked = mode === "versus" && activeRound.myLockedGuess != null;

    if (isVersusLocked) {
      activeGuessYear = activeRound.myLockedGuess;
    }

    // Build DOM skeleton only if we're switching from loading/summary or first mount
    const existingCanvas = root.querySelector("#era-timeline-canvas");
    if (!existingCanvas || root.dataset.view !== "play") {
      if (timeline) {
        timeline.destroy();
        timeline = null;
      }
      root.dataset.view = "play";
      root.innerHTML = `
        <div class="era-shell">
          <div id="era-theme-banner" class="era-theme-banner hidden"></div>
          <div id="era-stage-card" class="era-stage-card"></div>

          <div class="era-timeline-wrap">
            <div class="era-tl-header">
              <span class="era-tl-hint" id="era-tl-hint">Click or drag to place your pin · Scroll to zoom</span>
              <div class="era-tl-zoom-group">
                <span id="era-zoom-badge" class="era-zoom-badge">1.0×</span>
                <button class="era-mini-btn" id="era-zoom-out" title="Zoom out">−</button>
                <button class="era-mini-btn" id="era-zoom-reset" title="Reset zoom">Reset</button>
                <button class="era-mini-btn" id="era-zoom-in" title="Zoom in">+</button>
              </div>
            </div>
            <canvas id="era-timeline-canvas" class="era-canvas"></canvas>
          </div>

          <div id="era-controls-bar" class="era-controls-bar"></div>
        </div>
      `;

      const canvas = root.querySelector("#era-timeline-canvas");
      timeline = createTimelineCanvas(canvas, {
        onGuessChange: (y) => {
          activeGuessYear = y;
          updateYearInputsUI();
        },
        onScrubTick: () => sound.playTick(),
        onHoverTick: () => sound.playHoverTick(),
        onZoomChange: (z) => updateZoomReadout(z),
      });

      root.querySelector("#era-zoom-in").addEventListener("click", () => timeline.zoomBy(0.55));
      root.querySelector("#era-zoom-out").addEventListener("click", () => timeline.zoomBy(1.75));
      root.querySelector("#era-zoom-reset").addEventListener("click", () => timeline.resetZoom());
    }

    // Update shared theme banner (persists across all 5 rounds, prompt & reveal)
    const themeBanner = root.querySelector("#era-theme-banner");
    if (themeBanner) {
      if (runData.theme) {
        const kicker =
          mode === "daily" ? "Today's Theme" : mode === "versus" ? "Match Theme" : "Run Theme";
        themeBanner.classList.remove("hidden");
        themeBanner.innerHTML = `
          <span class="era-tb-kicker">${kicker}</span>
          <span class="era-tb-dot">·</span>
          <strong class="era-tb-name">✦ ${escapeHtml(runData.theme)}</strong>
          <span class="era-tb-count">All ${runData.totalRounds || 5} events</span>
        `;
      } else {
        themeBanner.classList.add("hidden");
      }
    }

    // Update top prompt / reveal card
    const stageCard = root.querySelector("#era-stage-card");
    const hintEl = root.querySelector("#era-tl-hint");
    const controlsBar = root.querySelector("#era-controls-bar");

    if (revealObj) {
      const myGuess = revealObj.guess;
      const isLastRound = revealObj.roundIdx + 1 >= runData.totalRounds;
      const nextLabel =
        mode === "versus"
          ? roomMeta?.hostId === ctxOpts.playerId
            ? isLastRound
              ? "Show Final Podium →"
              : "Next Event →"
            : (runData.readyPlayerIds || []).includes(ctxOpts.playerId)
              ? "Waiting for others…"
              : "Ready for Next →"
          : isLastRound
            ? mode === "daily"
              ? "View Daily Results →"
              : "View Practice Summary →"
            : "Next Event →";

      const diffText = !myGuess || myGuess.diff == null
        ? "No guess submitted"
        : myGuess.diff === 0
          ? "Exact year! Bullseye perfection."
          : `Off by ${myGuess.diff.toLocaleString()} year${myGuess.diff === 1 ? "" : "s"}`;

      const hintMathLine =
        myGuess?.hintUsed && myGuess.rawScore != null
          ? `<div class="era-hint-penalty-line">💡 Context hint used (−35%): ${myGuess.rawScore} × 0.65 = <strong>+${myGuess.score} pts</strong></div>`
          : "";

      const bgStyle = revealObj.imageUrl
        ? `style="--era-bg-img: url('${escapeHtml(revealObj.imageUrl)}')"`
        : "";

      const versusRows =
        mode === "versus" && Array.isArray(revealObj.allGuesses)
          ? `<div class="era-vs-strip">${[...revealObj.allGuesses]
              .sort((a, b) => (b.score || 0) - (a.score || 0))
              .map(
                (ag) => `
                <span class="era-vs-chip">
                  <span class="player-swatch" style="background:${ag.playerColor || "#60a5fa"}"></span>
                  <strong>${escapeHtml(ag.name)}</strong>
                  <span>${ag.guessYear != null ? formatYear(ag.guessYear) : "—"}</span>
                  <span style="color:${ag.color || "#fbbf24"};font-weight:700">+${ag.score || 0}${ag.hintUsed ? " 💡" : ""}</span>
                </span>
              `
              )
              .join("")}</div>`
          : "";

      stageCard.className = `era-stage-card is-reveal${revealObj.imageUrl ? " has-art" : ""}`;
      if (revealObj.imageUrl) {
        stageCard.style.setProperty("--era-bg-img", `url("${revealObj.imageUrl}")`);
      } else {
        stageCard.style.removeProperty("--era-bg-img");
      }
      stageCard.innerHTML = `
        <div class="era-reveal-left">
          <div class="era-meta-row">
            ${renderDifficultyBadge(revealObj)}
            <span class="era-loc-pill">📍 ${escapeHtml(revealObj.location)}</span>
          </div>
          <div class="era-reveal-year-row">
            <span class="era-true-year">${escapeHtml(revealObj.displayYear || formatYear(revealObj.year))}</span>
            ${
              myGuess
                ? `<span class="era-tier-badge" style="border-color:${myGuess.color};color:${myGuess.color}">
                    ${myGuess.emoji} ${escapeHtml(myGuess.tier)} · +${myGuess.score} pts
                   </span>`
                : ""
            }
          </div>
          <h2 class="era-event-title compact">${escapeHtml(revealObj.title)}</h2>
          <div class="era-delta-line">${escapeHtml(diffText)}${myGuess?.guessYear != null ? ` · Your pin: <strong>${formatYear(myGuess.guessYear)}</strong>` : ""}</div>
          ${hintMathLine}
          ${versusRows}
        </div>
        <div class="era-reveal-right">
          <div class="era-reveal-story-wrap">
            ${
              revealObj.imageUrl
                ? `<button class="era-art-thumb small" id="era-art-zoom" title="Click to inspect artwork">
                     <img src="${escapeHtml(revealObj.imageUrl)}" alt="${escapeHtml(revealObj.title)}" loading="eager" />
                   </button>`
                : ""
            }
            <p class="era-story">${escapeHtml(revealObj.story)}</p>
          </div>
          <div class="era-reveal-actions">
            ${
              revealObj.sourceUrl
                ? `<a class="era-source-link" href="${escapeHtml(revealObj.sourceUrl)}" target="_blank" rel="noopener noreferrer">
                    <span class="era-src-full">Wikipedia: ${escapeHtml(revealObj.sourceTitle || "Read more")} ↗</span>
                    <span class="era-src-short">Wikipedia ↗</span>
                   </a>`
                : "<span></span>"
            }
            <button class="btn era-gold-btn" id="era-next-btn">${escapeHtml(nextLabel)}</button>
          </div>
        </div>
      `;

      stageCard.querySelector("#era-art-zoom")?.addEventListener("click", () => {
        lightboxImg = {
          url: revealObj.imageUrl,
          caption: revealObj.imageCredit || revealObj.title,
        };
        renderLightbox();
      });

      stageCard.querySelector("#era-next-btn").addEventListener("click", () => {
        if (mode === "versus") {
          ctxOpts.sendAction({ type: "next_round" });
        } else {
          advanceFromReveal();
        }
      });

      hintEl.textContent = "Scroll or drag to inspect the timeline · Anchor stays pinned for future rounds";
      controlsBar.classList.add("hidden");

      timeline.setState({
        interactive: false,
        locked: true,
        anchors: revealedAnchors,
        activeReveal: revealObj,
        summaryRounds: null,
      });
    } else {
      // Guessing state
      const roundNum = activeRound.roundIdx + 1;
      const lockedCount = mode === "versus" ? (runData.lockedPlayerIds || []).length : 0;
      const totalPlayers = mode === "versus" ? roomMeta?.players?.length || 1 : 1;
      const penaltyPct = activeRound.hintPenaltyPct || runData.hintPenaltyPct || 35;

      let hintBlockHtml = "";
      if (activeRound.hintUsed && activeRound.hint) {
        hintBlockHtml = `
          <div class="era-hint-box">
            <span class="era-hint-tag">💡 Context Hint (−${penaltyPct}% · max 650 pts)</span>
            <span>${escapeHtml(activeRound.hint)}</span>
          </div>
        `;
      } else if (activeRound.hasHint && !isVersusLocked) {
        if (confirmingHint) {
          hintBlockHtml = `
            <div class="era-hint-confirm">
              <span>Reveal contemporary context hint for <strong>−${penaltyPct}% score</strong> (max 650 pts)?</span>
              <div style="display:flex;gap:6px">
                <button class="era-mini-btn warn" id="era-hint-confirm-btn" ${loadingHint ? "disabled" : ""}>${loadingHint ? "Loading…" : `Use Hint (−${penaltyPct}%)`}</button>
                <button class="era-mini-btn" id="era-hint-cancel-btn">Cancel</button>
              </div>
            </div>
          `;
        } else {
          hintBlockHtml = `
            <div class="era-hint-row">
              <button class="era-hint-trigger" id="era-hint-ask-btn" title="Reveal a context hint (−${penaltyPct}% score)">💡 Hint</button>
            </div>
          `;
        }
      }

      stageCard.className = `era-stage-card is-prompt${activeRound.imageUrl ? " has-art" : ""}`;
      if (activeRound.imageUrl) {
        stageCard.style.setProperty("--era-bg-img", `url("${activeRound.imageUrl}")`);
      } else {
        stageCard.style.removeProperty("--era-bg-img");
      }
      stageCard.innerHTML = `
        <div class="era-prompt-grid">
          <div class="era-prompt-main">
            <div class="era-meta-row">
              <span class="era-round-tag">Event ${roundNum} of ${runData.totalRounds}</span>
              ${renderDifficultyBadge(activeRound)}
              <span class="era-loc-pill">📍 ${escapeHtml(activeRound.location)}</span>
              ${
                mode === "versus"
                  ? `<span class="era-vs-status">${lockedCount}/${totalPlayers} locked · ${runData.timeLeft}s</span>`
                  : ""
              }
            </div>
            <h2 class="era-event-title">${escapeHtml(activeRound.title)}</h2>
            <p class="era-event-clue">${escapeHtml(activeRound.clue)}</p>
            ${hintBlockHtml}
          </div>
          ${
            activeRound.imageUrl
              ? `<button class="era-art-thumb" id="era-art-zoom" title="Click to enlarge artwork">
                   <img src="${escapeHtml(activeRound.imageUrl)}" alt="Historical artwork for this event" loading="eager" />
                   <span class="era-art-zoom-cue">⤢</span>
                 </button>`
              : ""
          }
        </div>
      `;

      stageCard.querySelector("#era-art-zoom")?.addEventListener("click", () => {
        lightboxImg = {
          url: activeRound.imageUrl,
          caption: activeRound.title,
        };
        renderLightbox();
      });

      stageCard.querySelector("#era-hint-ask-btn")?.addEventListener("click", () => {
        confirmingHint = true;
        render();
      });
      stageCard.querySelector("#era-hint-cancel-btn")?.addEventListener("click", () => {
        confirmingHint = false;
        render();
      });
      stageCard.querySelector("#era-hint-confirm-btn")?.addEventListener("click", () => {
        revealHint();
      });

      const isTouch = window.matchMedia?.("(pointer: coarse)")?.matches;
      hintEl.textContent =
        revealedAnchors.length > 0
          ? isTouch
            ? `${revealedAnchors.length} anchor${revealedAnchors.length === 1 ? "" : "s"} · Drag or pinch`
            : `Click or drag to place your pin · ${revealedAnchors.length} revealed anchor${revealedAnchors.length === 1 ? "" : "s"} pinned above · Scroll to zoom`
          : isTouch
            ? "Drag pin · Pinch to zoom"
            : "Click or drag on the timeline to place your pin · Scroll to zoom in · Use ← / → to fine-tune";

      const hasPin = activeGuessYear != null;
      const isBce = hasPin ? activeGuessYear < 0 : preferredSign < 0;
      controlsBar.classList.remove("hidden");
      controlsBar.innerHTML = `
        <div class="era-jumps">
          ${ERA_BANDS.map(
            (b) =>
              `<button class="era-jump-btn" data-era="${b.id}" title="Zoom to ${b.label}"><span class="era-jmp-full">${escapeHtml(b.label)}</span><span class="era-jmp-short">${escapeHtml(b.short)}</span></button>`
          ).join("")}
        </div>
        <div class="era-precision">
          <button class="era-nudge-btn" data-delta="-10" ${!hasPin || isVersusLocked ? "disabled" : ""}>−10</button>
          <button class="era-nudge-btn" data-delta="-1" ${!hasPin || isVersusLocked ? "disabled" : ""}>−1</button>
          <div class="era-year-box">
            <input id="era-year-input" type="text" inputmode="numeric" maxlength="4" placeholder="Year" value="${hasPin ? Math.abs(activeGuessYear) : ""}" ${isVersusLocked ? "disabled" : ""} />
            <button id="era-bce-btn" class="era-bce-btn ${isBce ? "is-bce" : ""}" ${isVersusLocked ? "disabled" : ""}>${isBce ? "BCE" : "CE"}</button>
          </div>
          <button class="era-nudge-btn" data-delta="1" ${!hasPin || isVersusLocked ? "disabled" : ""}>+1</button>
          <button class="era-nudge-btn" data-delta="10" ${!hasPin || isVersusLocked ? "disabled" : ""}>+10</button>
        </div>
        <button class="btn era-gold-btn" id="era-lock-btn" ${!hasPin || isVersusLocked ? "disabled" : ""}>
          ${isVersusLocked && hasPin ? `Locked ${formatYear(activeGuessYear)} · Waiting…` : hasPin ? `Lock In ${formatYear(activeGuessYear)}` : "Place pin on timeline"}
        </button>
      `;

      controlsBar.querySelectorAll(".era-jump-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          const band = ERA_BANDS.find((b) => b.id === btn.dataset.era);
          if (band && timeline) {
            timeline.focusEra(band.start, band.end);
            sound.playTick();
          }
        });
      });

      controlsBar.querySelectorAll(".era-nudge-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          if (activeGuessYear == null) return;
          const d = Number(btn.dataset.delta);
          activeGuessYear = stepYear(activeGuessYear, d);
          timeline.setGuessYear(activeGuessYear, false);
          updateYearInputsUI();
          sound.playTick();
        });
      });

      const yearInput = controlsBar.querySelector("#era-year-input");
      yearInput.addEventListener("input", () => {
        const digits = yearInput.value.replace(/[^0-9]/g, "").slice(0, 4);
        yearInput.value = digits;
        if (!digits) {
          activeGuessYear = null;
          timeline.setGuessYear(null, false);
          updateYearInputsUI();
          return;
        }
        const n = parseInt(digits, 10);
        if (Number.isFinite(n) && n > 0) {
          const sign = activeGuessYear != null ? (activeGuessYear < 0 ? -1 : 1) : preferredSign;
          activeGuessYear = clampYear(sign * n);
          timeline.setGuessYear(activeGuessYear, false);
          updateYearInputsUI();
        }
      });

      const bceBtn = controlsBar.querySelector("#era-bce-btn");
      bceBtn.addEventListener("click", () => {
        if (activeGuessYear == null) {
          preferredSign = -preferredSign;
          updateYearInputsUI();
          sound.playTick();
          return;
        }
        activeGuessYear = clampYear(-activeGuessYear);
        preferredSign = activeGuessYear < 0 ? -1 : 1;
        timeline.setGuessYear(activeGuessYear, false);
        updateYearInputsUI();
        sound.playTick();
      });

      controlsBar.querySelector("#era-lock-btn").addEventListener("click", () => {
        if (activeGuessYear == null) return;
        if (mode === "versus") {
          sound.playLock();
          ctxOpts.sendAction({ type: "submit_guess", year: activeGuessYear });
        } else {
          submitStandaloneGuess();
        }
      });

      timeline.setState({
        interactive: !isVersusLocked,
        locked: isVersusLocked,
        guessYear: activeGuessYear,
        anchors: revealedAnchors,
        activeReveal: null,
        summaryRounds: null,
      });
    }

    renderModal();
    renderLightbox();
  }

  function renderSummary() {
    if (timeline) {
      timeline.destroy();
      timeline = null;
    }
    root.dataset.view = "summary";
    const rounds = (runData.rounds || []).filter((r) => r.revealed);
    const totalScore =
      mode === "versus"
        ? (runData.standings || []).find((s) => s.id === ctxOpts.playerId)?.totalScore || 0
        : runData.totalScore || 0;
    const avgErr =
      rounds.length > 0
        ? Math.round(
            rounds.reduce((s, r) => s + (r.guess?.diff ?? 0), 0) / rounds.length
          )
        : 0;
    const emojis =
      mode === "versus"
        ? (runData.standings || []).find((s) => s.id === ctxOpts.playerId)?.emojis || []
        : runData.emojis || [];

    const isDaily = mode === "daily";
    const isPractice = mode === "practice";
    const isVersus = mode === "versus";
    const myLbRow = isDaily ? (runData.leaderboard || []).find((r) => r.playerId === ctxOpts.playerId) : null;
    const signedInUser = ctxOpts?.getUser?.() || null;
    const hasDiscordAuth = Boolean(ctxOpts?.getAuthProviders?.()?.discord);
    const savedName = signedInUser ? signedInUser.displayName : getPlayerName();
    const needsClaimName = isDaily && !signedInUser && (!savedName || myLbRow?.name === "Time Traveler" || hasDiscordAuth);

    root.innerHTML = `
      <div class="era-summary-scroll">
        <div class="era-summary">
          ${
            needsClaimName
              ? `
                <form class="era-claim-banner" id="era-claim-form">
                  <div class="era-claim-text">
                    <strong>${hasDiscordAuth ? "Sync your score & streak across devices" : "Claim your leaderboard name"}</strong>
                    <span>${
                      hasDiscordAuth
                        ? `Playing as guest (${escapeHtml(myLbRow?.name || savedName || "Time Traveler")}). Sign in with Discord to claim this run, or set a guest name.`
                        : `You're currently listed as <em>${escapeHtml(myLbRow?.name || "Time Traveler")}</em> — set your name so friends recognize your score.`
                    }</span>
                  </div>
                  <div class="era-claim-controls">
                    ${
                      hasDiscordAuth && ctxOpts?.getDiscordLoginUrl
                        ? `<a class="btn-discord" href="${escapeHtml(ctxOpts.getDiscordLoginUrl())}">Sign in with Discord</a>`
                        : ""
                    }
                    <input id="era-claim-input" type="text" maxlength="20" value="${escapeHtml(savedName)}" placeholder="Guest name…" />
                    <button type="submit" class="btn secondary sm">Save Name</button>
                  </div>
                </form>
              `
              : ""
          }
          <div class="era-sum-hero">
            <div class="era-sum-left">
              <div class="era-sum-eyebrow">
                ${
                  isDaily
                    ? `Daily #${runData.puzzleNumber} · ${runData.dateKey}${runData.theme ? ` · Theme: ${escapeHtml(runData.theme)}` : ""}`
                    : isPractice
                      ? `Practice Run Complete${runData.theme ? ` · Theme: ${escapeHtml(runData.theme)}` : ""}`
                      : `Live Versus Final${runData.theme ? ` · Theme: ${escapeHtml(runData.theme)}` : ""}`
                }
              </div>
              <div class="era-sum-score-line">
                <span class="era-sum-score">${totalScore.toLocaleString()}</span>
                <span class="era-sum-max">/ 5,000</span>
                <span class="era-sum-rank">${escapeHtml(rankTitle(totalScore))}</span>
              </div>
              <div class="era-sum-stats">
                <span class="era-sum-emojis">${emojis.join(" ")}</span>
                <span>Avg error: <strong>${avgErr} yr${avgErr === 1 ? "" : "s"}</strong></span>
                ${
                  isDaily && runData.nextResetMs
                    ? `<span>Next Daily in <strong id="era-countdown">${formatCountdown(runData.nextResetMs)}</strong></span>`
                    : ""
                }
              </div>
            </div>
            <div class="era-sum-actions">
              ${!isVersus ? `<button class="btn era-gold-btn" id="era-share-btn">Copy Share Card</button>` : ""}
              ${
                isDaily
                  ? `<button class="btn secondary" id="era-open-dash-btn">Group Stats 🏆</button>
                     <button class="btn secondary" id="era-play-practice-btn">Play Practice</button>`
                  : isPractice
                    ? `<button class="btn secondary" id="era-play-practice-btn">New Practice Run</button>
                       <button class="btn ghost" id="era-back-daily-btn">Today's Daily</button>`
                    : ""
              }
            </div>
          </div>

          <div class="era-timeline-wrap compact">
            <div class="era-tl-header">
              <span class="era-tl-hint">Hover or click any round below to spotlight its arc on the timeline</span>
              <div class="era-tl-zoom-group">
                <button class="era-mini-btn" id="era-sum-reset">Reset View</button>
              </div>
            </div>
            <canvas id="era-summary-canvas" class="era-canvas summary"></canvas>
          </div>

          <div class="era-round-list">
            ${rounds
              .map((r, i) => {
                const g = r.guess;
                const dTxt = !g || g.diff == null ? "No guess" : g.diff === 0 ? "Exact!" : `${g.diff}y off`;
                return `
                  <div class="era-round-row" data-ridx="${i}">
                    <div class="era-rr-idx">${g?.emoji || "•"}</div>
                    <div class="era-rr-main">
                      <div class="era-rr-title">
                        <strong>${escapeHtml(r.title)}</strong>
                        <span class="era-rr-year">${escapeHtml(r.displayYear || formatYear(r.year))}</span>
                        ${renderDifficultyBadge(r)}
                      </div>
                      <div class="era-rr-sub">
                        <span>${escapeHtml(r.location)}${g?.hintUsed ? " · 💡 Hint (−35%)" : ""}</span>
                        ${
                          r.sourceUrl
                            ? ` · <a href="${escapeHtml(r.sourceUrl)}" target="_blank" rel="noopener noreferrer">Wikipedia ↗</a>`
                            : ""
                        }
                      </div>
                    </div>
                    <div class="era-rr-guess">
                      <div>Pin: <strong>${g?.guessYear != null ? formatYear(g.guessYear) : "—"}</strong></div>
                      <div class="muted" style="font-size:0.74rem">${escapeHtml(dTxt)}</div>
                    </div>
                    <div class="era-rr-score" style="color:${g?.color || "var(--gold)"}">+${g?.score ?? 0}</div>
                  </div>
                `;
              })
              .join("")}
          </div>

          ${
            isDaily
              ? `
                <div class="era-sum-lbs">
                  <div class="panel history-card">
                    <div class="history-card-title">Today's Daily #${runData.puzzleNumber} Leaderboard (${(runData.leaderboard || []).length})</div>
                    ${(() => {
                      const prev = lbTab;
                      lbTab = "daily";
                      const html = renderLeaderboardTable(runData.leaderboard, runData.allTime);
                      lbTab = prev;
                      return html;
                    })()}
                  </div>
                  <div class="panel history-card">
                    <div class="history-card-title">All-Time Era Leaderboard</div>
                    ${(() => {
                      const prev = lbTab;
                      lbTab = "allTime";
                      const html = renderLeaderboardTable(runData.leaderboard, runData.allTime);
                      lbTab = prev;
                      return html;
                    })()}
                  </div>
                </div>
              `
              : isVersus && Array.isArray(runData.standings)
                ? `
                  <div class="panel history-card">
                    <div class="history-card-title">Room Final Standings</div>
                    <table class="hist-tbl era-lb-tbl">
                      <thead><tr><th>#</th><th>Player</th><th>Rounds</th><th class="hist-num">Score</th></tr></thead>
                      <tbody>
                        ${runData.standings
                          .map(
                            (s, i) => `
                              <tr class="${s.id === ctxOpts.playerId ? "me" : ""}">
                                <td>${i === 0 ? "👑" : i + 1}</td>
                                <td><div class="hist-player"><span class="player-swatch" style="background:${s.color}"></span><span>${escapeHtml(s.name)}</span></div></td>
                                <td>${(s.emojis || []).join("")}</td>
                                <td class="hist-num hi" style="color:var(--gold)">${s.totalScore.toLocaleString()}</td>
                              </tr>
                            `
                          )
                          .join("")}
                      </tbody>
                    </table>
                  </div>
                `
                : ""
          }
        </div>
      </div>
    `;

    const sumCanvas = root.querySelector("#era-summary-canvas");
    timeline = createTimelineCanvas(sumCanvas, {});
    timeline.setState({
      interactive: false,
      locked: true,
      summaryRounds: rounds,
      highlightRoundIdx: -1,
    });

    root.querySelector("#era-sum-reset")?.addEventListener("click", () => {
      highlightRound = -1;
      timeline.setState({ highlightRoundIdx: -1 });
      timeline.resetZoom();
      root.querySelectorAll(".era-round-row").forEach((el) => el.classList.remove("active"));
    });

    root.querySelectorAll(".era-round-row").forEach((row) => {
      const idx = Number(row.dataset.ridx);
      const r = rounds[idx];
      row.addEventListener("mouseenter", () => {
        highlightRound = idx;
        timeline.setState({ highlightRoundIdx: idx });
      });
      row.addEventListener("mouseleave", () => {
        highlightRound = -1;
        timeline.setState({ highlightRoundIdx: -1 });
      });
      row.addEventListener("click", (e) => {
        if (e.target.tagName === "A") return;
        root.querySelectorAll(".era-round-row").forEach((el) => el.classList.remove("active"));
        row.classList.add("active");
        highlightRound = idx;
        timeline.setState({ highlightRoundIdx: idx });
        const ys = [r.year];
        if (r.guess?.guessYear != null) ys.push(r.guess.guessYear);
        timeline.focusYears(ys);
      });
    });

    root.querySelector("#era-share-btn")?.addEventListener("click", async () => {
      const text = buildShareText();
      try {
        await navigator.clipboard.writeText(text);
        toast("Spoiler-free share card copied!");
      } catch {
        toast("Copied summary to clipboard failed — check browser permissions.");
      }
    });

    root.querySelector("#era-play-practice-btn")?.addEventListener("click", () => {
      startPractice();
    });

    root.querySelector("#era-open-dash-btn")?.addEventListener("click", () => {
      showLeaderboardModal = true;
      renderModal();
    });

    root.querySelector("#era-back-daily-btn")?.addEventListener("click", () => {
      loadDaily();
    });

    const claimForm = root.querySelector("#era-claim-form");
    if (claimForm) {
      const claimInput = claimForm.querySelector("#era-claim-input");
      claimForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        await saveDisplayName(claimInput?.value || "");
      });
    }

    // Live countdown ticker for Daily summary
    if (countdownTimer) clearInterval(countdownTimer);
    if (isDaily && runData.nextResetMs) {
      const resetAt = Date.now() + runData.nextResetMs;
      countdownTimer = setInterval(() => {
        const remaining = Math.max(0, resetAt - Date.now());
        const cdEl = root?.querySelector("#era-countdown");
        if (cdEl) cdEl.textContent = formatCountdown(remaining);
      }, 1000);
    }
  }

  function onKeyDown(e) {
    if (!root || !runData) return;
    const activeEl = document.activeElement;
    const tag = activeEl?.tagName;
    if (e.key === "Escape" && lightboxImg) {
      lightboxImg = null;
      renderLightbox();
      return;
    }
    if (e.key === "Escape" && showLeaderboardModal) {
      showLeaderboardModal = false;
      renderModal();
      return;
    }
    if (showLeaderboardModal || lightboxImg) return;

    // Never hijack typing inside name inputs (only allow Enter to submit when inside the numeric year box)
    if ((tag === "INPUT" || tag === "TEXTAREA") && activeEl?.id !== "era-year-input") {
      return;
    }

    const isRevealOpen = mode === "versus" ? runData.phase === "reveal" : Boolean(showingReveal);
    if (e.key === "Enter") {
      if (isRevealOpen) {
        e.preventDefault();
        if (mode === "versus") ctxOpts.sendAction({ type: "next_round" });
        else advanceFromReveal();
      } else if (
        activeGuessYear != null &&
        ((mode !== "versus" && runData.status === "playing") ||
          (mode === "versus" && runData.phase === "guessing"))
      ) {
        e.preventDefault();
        if (mode === "versus") {
          const r = runData.rounds[runData.roundIdx];
          if (r && r.myLockedGuess == null) {
            sound.playLock();
            ctxOpts.sendAction({ type: "submit_guess", year: activeGuessYear });
          }
        } else {
          submitStandaloneGuess();
        }
      }
      return;
    }

    if (tag === "INPUT" || tag === "TEXTAREA") return;
    if (isRevealOpen) return;
    if (activeGuessYear == null) return;
    if (mode !== "versus" && runData.status !== "playing") return;
    if (mode === "versus" && runData.phase !== "guessing") return;

    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      const step = e.shiftKey ? 10 : e.altKey ? 100 : 1;
      const dir = e.key === "ArrowLeft" ? -1 : 1;
      activeGuessYear = stepYear(activeGuessYear, dir * step);
      if (timeline) timeline.setGuessYear(activeGuessYear, false);
      updateYearInputsUI();
      sound.playTick();
    }
  }

  return {
    mount(container, options) {
      root = container;
      ctxOpts = options;
      window.addEventListener("keydown", onKeyDown);

      if (options.standaloneMode === "daily") {
        loadDaily();
      } else if (options.standaloneMode === "practice") {
        startPractice();
      }
    },

    onState(room) {
      mode = "versus";
      roomMeta = room;
      const prevPhase = runData?.phase;
      runData = room.gameState;
      if (prevPhase === "guessing" && runData?.phase === "reveal") {
        const rev = runData.rounds[runData.roundIdx];
        sound.playReveal(rev?.guess?.score || 0);
      } else if (prevPhase === "reveal" && runData?.phase === "guessing") {
        resetGuessForNextRound();
        if (timeline) timeline.resetZoom();
      }
      render();
    },

    onEraLeaderboard(lbPayload) {
      if (mode === "daily" && runData && lbPayload && lbPayload.dateKey === runData.dateKey) {
        runData.leaderboard = lbPayload.daily;
        runData.allTime = lbPayload.allTime;
        runData.dailyStats = lbPayload.dailyStats;
        if (runData.status === "finished" && !showingReveal) {
          renderSummary();
        } else if (showLeaderboardModal) {
          renderModal();
        }
      }
    },

    unmount() {
      window.removeEventListener("keydown", onKeyDown);
      if (countdownTimer) clearInterval(countdownTimer);
      countdownTimer = null;
      if (timeline) {
        timeline.destroy();
        timeline = null;
      }
      root = null;
      runData = null;
      showingReveal = null;
      showLeaderboardModal = false;
    },
  };
}
