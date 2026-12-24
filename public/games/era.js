// Era — Daily Historical Timeline Game ("MapTap for Time")
// Supports Daily Challenge (with persistent Daily + All-Time Leaderboards), a Daily Archive
// (past puzzles, off-leaderboard), Practice Mode, and Live Multiplayer Versus Rooms.

import { createEraDashboard, attachScrollCues } from "./era-dashboard.js";
import { getSavedRun, saveRun, clearSavedRun } from "./era-session.js";
import { getOrCreateGuestName, isAutoGuestName, saveCustomGuestName } from "../guest-name.js";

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

// Axis years that keep their label at every zoom level (era boundaries first, then round milestones)
const KEY_TICK_YEARS = [1500, 1800, 1, 1900, 2000, 500, -500, 1000, -1000, -2000, -3000];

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

/** The event's own label ("c. 1600 BCE"), without the redundant CE on four-digit years. */
function yearLabel(ev) {
  if (!ev?.displayYear) return formatYear(ev?.year);
  return ev.displayYear.replace(/(\d{4}) CE$/, "$1");
}

function truncateTitle(title, max) {
  if (title.length <= max) return title;
  const cut = title.slice(0, max - 1);
  const sp = cut.lastIndexOf(" ");
  return `${(sp > max / 2 - 1 ? cut.slice(0, sp) : cut).trim()}…`;
}

/** Touch copy applies to phones and tablets, and to narrow windows that get the mobile layout. */
function isTouchLayout() {
  return Boolean(window.matchMedia?.("(pointer: coarse), (max-width: 780px)")?.matches);
}

/**
 * Lays out label pills ({ x: anchor point, pw: width }) between minX and maxX. Each pill is clamped to
 * the bounds first, then takes the first row where it touches nothing, so pills never cover each other.
 * Sets `px` (left edge) and `row` on every label and returns the number of rows used.
 */
function stackLabels(labels, minX, maxX, gap = 6) {
  const rows = [];
  for (const l of [...labels].sort((a, b) => a.x - b.x)) {
    l.px = Math.max(minX, Math.min(maxX - l.pw, l.x - l.pw / 2));
    l.row = rows.findIndex((row) =>
      row.every((o) => l.px >= o.px + o.pw + gap || l.px + l.pw + gap <= o.px)
    );
    if (l.row === -1) l.row = rows.push([]) - 1;
    rows[l.row].push(l);
  }
  return rows.length;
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

function median(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

const MODE_API = {
  daily: "./api/era/daily",
  practice: "./api/era/practice",
  archive: "./api/era/archive",
};

async function requestJson(url, body = null) {
  const res = await fetch(
    url,
    body && {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw Object.assign(new Error(data.error || "Something went wrong."), { status: res.status, state: data.state });
  }
  return data;
}

function formatDateBadge(dateKey, extra = {}) {
  if (!dateKey) return "";
  try {
    const d = new Date(`${dateKey}T12:00:00Z`);
    return d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC", ...extra });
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
  const TICK_FONT = "600 11px ui-monospace, SFMono-Regular, Menlo, monospace";
  const PILL_FONT = "600 10px Inter, system-ui, sans-serif";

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
  let activeGroupKey = null; // group-guess marker whose tooltip is open (hover or tap)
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

  /** Zooms to fit `years`, stretching to include `nearby` years only while that keeps a useful zoom. */
  function focusYears(years, nearby = []) {
    const valid = years.filter((y) => Number.isFinite(y));
    if (valid.length === 0) return resetZoom();
    const us = valid.map(yearToU);
    let minU = Math.min(...us);
    let maxU = Math.max(...us);
    const maxSpread = Math.max(0.3, (maxU - minU) * 1.6);
    const midU = (minU + maxU) / 2;
    const extra = nearby.map(yearToU).sort((a, b) => Math.abs(a - midU) - Math.abs(b - midU));
    for (const u of extra) {
      const lo = Math.min(minU, u);
      const hi = Math.max(maxU, u);
      if (hi - lo > maxSpread) break;
      minU = lo;
      maxU = hi;
    }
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
        activeGroupKey = null;
        const ys = [activeReveal.year];
        if (activeReveal.guess?.guessYear) ys.push(activeReveal.guess.guessYear);
        if (Array.isArray(activeReveal.allGuesses)) {
          for (const ag of activeReveal.allGuesses) {
            if (ag.guessYear) ys.push(ag.guessYear);
          }
        }
        focusYears(ys, (activeReveal.groupGuesses || []).map((g) => g.guessYear));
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
        ticks.push(yy);
      }
    }

    // Place era boundaries first, then rounder years, so whatever gets dropped for space is always
    // the least important label rather than whichever happened to sit further right.
    const roundness = (y) => (y % 1000 === 0 ? 0 : y % 500 === 0 ? 1 : y % 100 === 0 ? 2 : y % 50 === 0 ? 3 : 4);
    const minor = [...new Set(ticks)]
      .filter((y) => !KEY_TICK_YEARS.includes(y))
      .sort((a, b) => roundness(a) - roundness(b) || a - b);
    ctx.font = TICK_FONT;
    const placed = [];
    const place = (year, minGap) => {
      const x = yearToX(year);
      if (x < PAD_X - 6 || x > cssW - PAD_X + 6) return;
      const label = formatYear(year);
      const half = ctx.measureText(label).width / 2;
      const clear = placed.every((p) => Math.abs(p.x - x) >= Math.max(minGap, p.half + half + 10));
      if (clear) placed.push({ year, x, half, label });
    };
    for (const y of KEY_TICK_YEARS) place(y, 0);
    for (const y of minor) place(y, 62);
    return placed;
  }

  function draw() {
    const W = cssW;
    const H = cssH;
    const isCompact = H < 175;
    const bandH = isCompact ? 18 : 22;
    const bandY = H - bandH - 6;
    const axisY = Math.round(H - (W < 480 ? 58 : 72));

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
    ctx.font = TICK_FONT;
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
      ctx.fillText(t.label, t.x, axisY + 10);
    }

    // --- Summary Mode: Plot All 5 Revealed Rounds ---
    if (summaryRounds && summaryRounds.length > 0) {
      drawSummaryRounds(W, axisY);
      return;
    }

    // --- Anchored Previous Rounds (Triangulation Aid!) ---
    drawAnchors(W, axisY);

    // --- Active Reveal Arc & Pins ---
    if (activeReveal) {
      const ease = 1 - Math.pow(1 - revealAnimProgress, 3);
      const tx = yearToX(activeReveal.year);
      const trueLabel = yearLabel(activeReveal);
      let yearPills = [];

      // Accepted range for approximate dates, shaded along the axis
      if (Array.isArray(activeReveal.yearRange)) {
        const [rx0, rx1] = activeReveal.yearRange.map(yearToX);
        ctx.fillStyle = `rgba(52, 211, 153, ${0.38 * ease})`;
        roundRect(rx0 - 3, axisY - 5, rx1 - rx0 + 6, 10, 5);
        ctx.fill();
      }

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

        const youLabel = `You · ${formatYear(g.guessYear)}`;
        const youPill = pinPillBox(gx, youLabel, false);
        const truePill = pinPillBox(tx, `Actual · ${trueLabel}`, true);
        yearPills = [youPill, truePill];
        const stacked = youPill.x < truePill.x + truePill.w + 6 && truePill.x < youPill.x + youPill.w + 6;

        if (g.diff > 0 && pxGap > 3) {
          drawArcPartial(gx, tx, axisY, arcColor, ease, 3);
        }
        drawGroupGuesses(W, axisY, ease); // over the arc, under the year pills

        if (g.diff > 0 && pxGap > 3) {
          // Delta pill: at the arc apex when it fits between the two year pills, otherwise above them
          if (ease > 0.55) {
            const midX = (gx + tx) / 2;
            const arcH = Math.min(78, Math.max(30, pxGap * 0.24));
            const deltaTxt = `Δ ${g.diff} yr${g.diff === 1 ? "" : "s"}`;
            ctx.font = "700 11px ui-monospace, SFMono-Regular, Menlo, monospace";
            const dw = ctx.measureText(deltaTxt).width + 14;
            const dx = Math.max(PAD_X, Math.min(W - PAD_X - dw, midX - dw / 2));
            const fitsBetween = [youPill, truePill].every((p) => dx > p.x + p.w + 4 || dx + dw + 4 < p.x);
            const dy = stacked ? axisY - 110 : fitsBetween ? axisY - arcH * 0.62 - 11 : axisY - 84;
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

        // Player guess pin (skipped on an exact match, which gets a single celebratory beacon below)
        if (g.guessYear !== activeReveal.year) {
          drawPin(gx, axisY, "#fbbf24", youLabel, false, stacked ? -72 : -44);
        }
      }

      // True year glowing beacon pin
      const isExactSolo = !Array.isArray(activeReveal.allGuesses) && activeReveal.guess?.guessYear === activeReveal.year;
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
        isExactSolo ? `🎯 Exact · ${trueLabel}` : `Actual · ${trueLabel}`,
        true,
        -44
      );
      ctx.restore();
      drawGroupTooltip(W, axisY, yearPills);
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

  function pinPillBox(x, label, emphasized) {
    ctx.font = emphasized
      ? "700 12px ui-monospace, SFMono-Regular, Menlo, monospace"
      : "600 11px ui-monospace, SFMono-Regular, Menlo, monospace";
    const w = ctx.measureText(label).width + 18;
    return { x: Math.max(PAD_X, Math.min(cssW - PAD_X - w, x - w / 2)), w };
  }

  function drawLabelPill(l, y, { fill, stroke, text, lineWidth = 1, h = 20 }) {
    ctx.fillStyle = fill;
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lineWidth;
    roundRect(l.px, y - h / 2, l.pw, h, 5);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = text;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(l.text, l.px + l.pw / 2, y + 0.5);
  }

  function drawSummaryRounds(W, axisY) {
    const inView = (x) => x >= PAD_X - 10 && x <= W - PAD_X + 10;
    const labels = [];
    summaryRounds.forEach((r, idx) => {
      if (!r.revealed) return;
      const x = yearToX(r.year);
      const isHi = highlightRoundIdx === idx;
      const text = `#${idx + 1} · ${yearLabel(r)}`;
      ctx.font = PILL_FONT;
      labels.push({ r, idx, x, isHi, text, pw: ctx.measureText(text).width + 14, color: r.guess?.color || "#34d399" });
    });
    const visible = labels.filter((l) => inView(l.x));
    const rowCount = stackLabels(visible, PAD_X, W - PAD_X);
    const top = 16;
    const rowH = Math.min(24, (axisY - 24 - top) / Math.max(1, rowCount - 1));
    for (const l of visible) l.y = top + l.row * rowH;

    // Draw the spotlighted round last so it always sits on top
    const ordered = [...labels].sort((a, b) => Number(a.isHi) - Number(b.isHi));
    const dimmed = (l) => highlightRoundIdx !== -1 && !l.isHi;

    for (const l of ordered) {
      const { r, x, isHi, color } = l;
      const gx = r.guess?.guessYear != null ? yearToX(r.guess.guessYear) : null;
      ctx.save();
      ctx.globalAlpha = dimmed(l) ? 0.25 : 1;

      if (gx !== null && Math.abs(gx - x) > 3) {
        const arcH = Math.min(72, Math.max(24, Math.abs(gx - x) * 0.22));
        ctx.strokeStyle = color;
        ctx.lineWidth = isHi ? 3 : 2;
        ctx.setLineDash(isHi ? [] : [4, 3]);
        ctx.beginPath();
        ctx.moveTo(gx, axisY);
        ctx.quadraticCurveTo((gx + x) / 2, axisY - arcH, x, axisY);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.fillStyle = "#fbbf24";
        ctx.beginPath();
        ctx.arc(gx, axisY, isHi ? 5.5 : 4, 0, Math.PI * 2);
        ctx.fill();
      }

      // True year stem & node
      if (l.y != null) {
        ctx.strokeStyle = color;
        ctx.lineWidth = isHi ? 2 : 1.25;
        ctx.beginPath();
        ctx.moveTo(x, axisY);
        ctx.lineTo(x, l.y);
        ctx.stroke();
      }
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x, axisY, isHi ? 6.5 : 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#0c1118";
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.restore();
    }

    // Pills go on after every stem and arc so no line ever runs across a label
    const hi = visible.find((l) => l.isHi);
    if (hi) {
      hi.text = `#${hi.idx + 1} ${truncateTitle(hi.r.title, 28)} (${yearLabel(hi.r)})`;
      ctx.font = "700 11px Inter, system-ui, sans-serif";
      hi.pw = ctx.measureText(hi.text).width + 14;
      hi.px = Math.max(PAD_X, Math.min(W - PAD_X - hi.pw, hi.x - hi.pw / 2));
    }
    for (const l of ordered) {
      if (l.y == null) continue;
      // The spotlighted label is wider; leave out any dimmed neighbour it would run over
      const covered =
        hi && l !== hi && Math.abs(l.y - hi.y) < 22 && l.px < hi.px + hi.pw + 4 && hi.px < l.px + l.pw + 4;
      if (covered) continue;
      ctx.save();
      ctx.globalAlpha = dimmed(l) ? 0.35 : 1;
      ctx.font = l.isHi ? "700 11px Inter, system-ui, sans-serif" : PILL_FONT;
      drawLabelPill(l, l.y, {
        fill: l.isHi ? "#1e293b" : "#131a25",
        stroke: l.color,
        text: "#f8fafc",
        lineWidth: l.isHi ? 1.5 : 1,
        h: Math.min(22, rowH - 2),
      });
      ctx.restore();
    }
  }

  function drawAnchors(W, axisY) {
    const visible = anchors
      .filter((a) => a.revealed && (!activeReveal || a.id !== activeReveal.id))
      .map((a) => ({ ...a, x: yearToX(a.year) }))
      .filter((a) => a.x >= PAD_X - 10 && a.x <= W - PAD_X + 10);

    // Anchors own the space above the pins. When full titles need more rows than fit there,
    // drop to "#round · year" labels, which are narrow enough to share rows.
    const top = 16;
    const floor = axisY - (activeReveal ? 124 : 74);
    const maxRows = Math.max(1, Math.floor((floor - top) / 24) + 1);
    const layout = (textOf) => {
      ctx.font = PILL_FONT;
      for (const a of visible) {
        a.text = textOf(a);
        a.pw = ctx.measureText(a.text).width + 14;
      }
      return stackLabels(visible, PAD_X, W - PAD_X);
    };
    let rowCount = layout((a) => `${truncateTitle(a.title, 22)} · ${yearLabel(a)}`);
    if (rowCount > maxRows) rowCount = layout((a) => `#${a.roundIdx + 1} · ${yearLabel(a)}`);
    for (const a of visible) a.y = top + a.row * 24;

    for (const a of visible) {
      const isHover = hoverAnchor?.id === a.id;
      ctx.strokeStyle = isHover ? "rgba(52, 211, 153, 0.75)" : "rgba(148, 163, 184, 0.28)";
      ctx.lineWidth = isHover ? 1.5 : 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(a.x, axisY);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = isHover ? "#34d399" : "#64748b";
      ctx.beginPath();
      ctx.arc(a.x, axisY, isHover ? 4.5 : 3.5, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.font = PILL_FONT;
    for (const a of visible) {
      const isHover = hoverAnchor?.id === a.id;
      drawLabelPill(a, a.y, {
        fill: isHover ? "#162436" : "#131a25",
        stroke: isHover ? "#34d399" : "rgba(71, 85, 105, 0.6)",
        text: isHover ? "#f8fafc" : "#cbd5e1",
      });
    }

    // Store layout for hover hit-testing
    canvas._anchorHits = visible;
  }

  /** Everyone else's guesses for this round: small markers on the axis, quieter than your own pin. */
  function drawGroupGuesses(W, axisY, ease) {
    canvas._groupHits = [];
    const group = activeReveal.groupGuesses || [];
    if (group.length === 0) return;

    const y = axisY - 16;
    const clusters = [];
    const offscreen = { left: 0, right: 0 };
    const sorted = group.map((g) => ({ ...g, x: yearToX(g.guessYear) })).sort((a, b) => a.x - b.x);
    for (const g of sorted) {
      if (g.x < PAD_X - 4) offscreen.left += 1;
      else if (g.x > W - PAD_X + 4) offscreen.right += 1;
      else {
        const last = clusters[clusters.length - 1];
        if (last && g.x - last.members[last.members.length - 1].x < 19) last.members.push(g);
        else clusters.push({ members: [g] });
      }
    }

    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, (ease - 0.4) / 0.5));
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = "700 9px Inter, system-ui, sans-serif";
    for (const c of clusters) {
      c.key = c.members.map((m) => m.playerId).join("|");
      c.x = c.members.reduce((sum, m) => sum + m.x, 0) / c.members.length;
      c.y = y;
      const isActive = c.key === activeGroupKey;
      ctx.strokeStyle = isActive ? "#e0e7ff" : "#8791c7";
      ctx.lineWidth = 1.25;
      for (const m of c.members) {
        ctx.beginPath();
        ctx.moveTo(c.x, y + 8);
        ctx.lineTo(m.x, axisY);
        ctx.stroke();
        ctx.fillStyle = "#a5b4fc";
        ctx.beginPath();
        ctx.arc(m.x, axisY, 2.5, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = isActive ? "#3b4270" : "#232a48";
      ctx.beginPath();
      ctx.arc(c.x, y, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#e0e7ff";
      const mark = c.members.length > 1 ? String(c.members.length) : [...(c.members[0].name || "?")][0].toUpperCase();
      ctx.fillText(mark, c.x, y + 0.5);
    }

    ctx.fillStyle = "#a5b4fc";
    if (offscreen.left) {
      ctx.textAlign = "left";
      ctx.fillText(`‹ ${offscreen.left} more`, PAD_X - 20, y - 14);
    }
    if (offscreen.right) {
      ctx.textAlign = "right";
      ctx.fillText(`${offscreen.right} more ›`, W - PAD_X + 20, y - 14);
    }
    ctx.restore();
    canvas._groupHits = clusters;
  }

  function drawGroupTooltip(W, axisY, yearPills) {
    const c = (canvas._groupHits || []).find((h) => h.key === activeGroupKey);
    if (!c) return;
    const shown = c.members.slice(0, 4);
    const lines = shown.map((m) => `${m.name} · ${formatYear(m.guessYear)} · +${m.score}${m.hintUsed ? " 💡" : ""}`);
    if (c.members.length > shown.length) lines.push(`+${c.members.length - shown.length} more`);
    ctx.font = "600 11px Inter, system-ui, sans-serif";
    const w = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 20;
    const h = lines.length * 16 + 10;
    const x = Math.max(6, Math.min(W - 6 - w, c.x - w / 2));
    // Sit right above the marker, or above the year pills when they're in the way
    const blocked = yearPills.some((p) => x < p.x + p.w + 4 && p.x < x + w + 4);
    const y = Math.max(4, (blocked ? axisY - 118 : c.y - 14) - h);
    ctx.fillStyle = "#1b2140";
    ctx.strokeStyle = "#a5b4fc";
    ctx.lineWidth = 1;
    if (blocked) {
      ctx.beginPath();
      ctx.moveTo(c.x, y + h);
      ctx.lineTo(c.x, c.y - 9);
      ctx.stroke();
    }
    roundRect(x, y, w, h, 7);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "#eef2ff";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    lines.forEach((l, i) => ctx.fillText(l, x + 10, y + 13 + i * 16));
  }

  function findGroupHit(x, y, radius) {
    let best = null;
    for (const c of canvas._groupHits || []) {
      const d = Math.hypot(x - c.x, y - c.y);
      if (d <= radius && (!best || d < best.d)) best = { key: c.key, d };
    }
    return best?.key ?? null;
  }

  function drawPin(x, axisY, color, label, emphasized, labelOffsetY) {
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
    const { x: bx, w: pw } = pinPillBox(x, label, emphasized);
    const ph = emphasized ? 26 : 22;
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
      if (x >= a.px && x <= a.px + a.pw && y >= a.y - 10 && y <= a.y + 11) {
        found = a;
        break;
      }
    }
    if (found?.id !== hoverAnchor?.id) {
      hoverAnchor = found;
      canvas.title = found ? `${found.title} (${yearLabel(found)}) — ${found.location}` : "";
    }

    if (e.pointerType === "mouse" && activeReveal) activeGroupKey = findGroupHit(x, y, 13);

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
    if (dragMode === "pan" && !dragMoved && activeReveal) {
      // Tapping a group marker opens its tooltip; tapping anywhere else closes it
      const { x, y } = getLocalPos(e);
      const key = findGroupHit(x, y, e.pointerType === "touch" ? 24 : 13);
      activeGroupKey = e.pointerType === "touch" && key === activeGroupKey ? null : key;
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

  function onPointerLeave(e) {
    if (e.pointerType === "mouse") activeGroupKey = null;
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
  let mode = "daily"; // "daily" | "archive" | "practice" | "versus"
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
  let lastTypedYear = null; // digits as typed, before clamping (so "3000" then BCE still means 3000 BCE)
  const artwork = new Map(); // imageUrl -> { status: "loading" | "loaded" | "failed", src, tries }

  function getPlayerName() {
    const el = document.getElementById("player-name");
    return (el?.value || "").trim() || getOrCreateGuestName();
  }

  async function saveDisplayName(rawName) {
    const cleaned = saveCustomGuestName(rawName);
    if (!cleaned) {
      toast("Enter a name first.");
      return false;
    }
    const nameEl = document.getElementById("player-name");
    if (nameEl) nameEl.value = cleaned;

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

  // --- API Helpers for Standalone Daily, Archive & Practice ---
  function beginLoading(nextMode, text) {
    mode = nextMode;
    showingReveal = null;
    highlightRound = -1;
    renderLoading(text);
  }

  function applyRun(data) {
    runData = data;
    saveRun(mode, data);
    resetGuessForNextRound();
    render();
  }

  /** The run this tab was last playing, or null if it's gone (404). Other failures are real errors. */
  async function fetchSavedRun(saved) {
    try {
      return await requestJson(`${MODE_API[mode]}/run/${encodeURIComponent(saved.runId)}`);
    } catch (err) {
      if (err.status !== 404) throw err;
      clearSavedRun(mode);
      return null;
    }
  }

  async function loadDaily() {
    beginLoading("daily", "Loading today's historical timeline…");
    try {
      const qs = new URLSearchParams({
        pid: ctxOpts.playerId || "",
        name: getPlayerName(),
      });
      applyRun(await requestJson(`${MODE_API.daily}?${qs.toString()}`));
    } catch (err) {
      renderLoadError(err.message || "Could not load Era Daily.", loadDaily);
    }
  }

  async function loadPractice({ fresh = false } = {}) {
    const saved = fresh ? null : getSavedRun("practice");
    beginLoading("practice", saved ? "Picking up your practice run…" : "Shuffling 5 moments across human history…");
    try {
      let data = saved && (await fetchSavedRun(saved));
      if (saved && !data) toast("That practice run expired, so here's a new one.");
      if (!data) data = await requestJson(`${MODE_API.practice}/start`, { playerId: ctxOpts.playerId });
      applyRun(data);
    } catch (err) {
      renderLoadError(err.message || "Could not start Practice run.", () => loadPractice({ fresh }));
    }
  }

  async function loadArchiveRun(dateKey, { restart = false } = {}) {
    const saved = restart ? null : getSavedRun("archive");
    beginLoading("archive", `Opening the ${formatDateBadge(dateKey)} Daily…`);
    try {
      let data = saved?.dateKey === dateKey && (await fetchSavedRun(saved));
      if (!data) {
        data = await requestJson(`${MODE_API.archive}/start`, { playerId: ctxOpts.playerId, dateKey, restart });
      }
      applyRun(data);
    } catch (err) {
      renderLoadError(err.message || "Could not open that Daily.", () => loadArchiveRun(dateKey, { restart }));
    }
  }

  async function loadArchiveList() {
    beginLoading("archive", "Opening the archive…");
    try {
      const qs = new URLSearchParams({ pid: ctxOpts.playerId || "" });
      const { puzzles } = await requestJson(`${MODE_API.archive}?${qs.toString()}`);
      renderArchiveList(puzzles || []);
    } catch (err) {
      renderLoadError(err.message || "Could not load past Dailies.", loadArchiveList);
    }
  }

  function roundRequest(extra = {}) {
    return {
      ...extra,
      roundIdx: runData.currentRound,
      ...(mode === "daily"
        ? { playerId: ctxOpts.playerId, playerName: getPlayerName(), dateKey: runData.dateKey }
        : { runId: runData.runId }),
    };
  }

  /** Another tab may have moved this run on: catch up to the server's state instead of getting stuck. */
  function recoverFromError(err, fallback) {
    toast(err.message || fallback);
    if (err.state) {
      runData = err.state;
      resetGuessForNextRound();
    }
  }

  async function submitStandaloneGuess() {
    if (submitting || activeGuessYear == null || !runData || runData.status !== "playing" || showingReveal) return;
    submitting = true;
    sound.playLock();
    updateLockButton();
    try {
      const data = await requestJson(`${MODE_API[mode]}/guess`, roundRequest({ guessYear: activeGuessYear }));
      if (!root) return;
      if (data.state) {
        runData = data.state;
        saveRun(mode, runData);
      }
      if (data.reveal) {
        showingReveal = data.reveal;
        sound.playReveal(data.reveal.guess?.score || 0);
      }
      render();
    } catch (err) {
      recoverFromError(err, "Guess submission failed.");
      if (err.state) render();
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
      const data = await requestJson(`${MODE_API[mode]}/hint`, roundRequest());
      if (!root) return;
      if (data.state) runData = data.state;
      confirmingHint = false;
      sound.playTick();
    } catch (err) {
      recoverFromError(err, "Hint failed.");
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
    lastTypedYear = null;
  }

  function buildShareText() {
    if (!runData) return "";
    const url = new URL(location.pathname, location.origin);
    url.searchParams.set("game", "era");
    let header = "Era Practice";
    if (mode === "daily" || mode === "archive") {
      const date = formatDateBadge(runData.dateKey, { year: "numeric" });
      header = `Era ${mode === "daily" ? "Daily" : "Archive"} · ${date}`;
    }
    if (mode === "archive") {
      url.searchParams.set("mode", "archive");
      url.searchParams.set("date", runData.dateKey);
    }
    return [
      header,
      runData.theme ? `✦ ${runData.theme}` : null,
      `${runData.totalScore.toLocaleString("en-US")} / 5,000 · ${rankTitle(runData.totalScore)}`,
      mode === "daily" && runData.playerStreak > 0 ? `🔥 ${runData.playerStreak}-day streak` : null,
      (runData.emojis || []).join(""),
      url.toString(),
    ]
      .filter(Boolean)
      .join("\n");
  }

  async function copyText(text) {
    if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text);
    // The Clipboard API needs HTTPS; fall back for plain-HTTP LAN play
    const area = document.createElement("textarea");
    area.value = text;
    area.style.cssText = "position:fixed;opacity:0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    if (!ok) throw new Error("Copy failed");
  }

  function renderLoading(text) {
    if (!root) return;
    root.dataset.view = "loading";
    root.innerHTML = `<div class="era-loading"><div class="era-spinner"></div><div>${escapeHtml(text)}</div></div>`;
  }

  function renderLoadError(message, retry) {
    if (!root) return;
    root.dataset.view = "error";
    root.innerHTML = `
      <div class="era-loading">
        <div>${escapeHtml(message)}</div>
        <button class="btn secondary" id="era-retry-btn">Try again</button>
      </div>
    `;
    root.querySelector("#era-retry-btn").addEventListener("click", retry);
  }

  // --- Daily Archive list ---
  function renderArchiveList(puzzles) {
    if (!root) return;
    root.dataset.view = "archive";
    const rows = puzzles
      .map((p) => {
        const inProgress = p.archiveStatus === "playing";
        const finished = p.archiveStatus === "finished";
        const status = p.playedLive
          ? `Played live · ${p.liveScore.toLocaleString()}`
          : finished
            ? `Played in archive · ${p.archiveScore.toLocaleString()}`
            : inProgress
              ? "In progress"
              : "Unplayed";
        const extra = p.playedLive
          ? finished
            ? `Archive replay · ${p.archiveScore.toLocaleString()}`
            : inProgress
              ? "Replay in progress"
              : ""
          : "";
        const action = inProgress ? "Resume" : p.playedLive || finished ? "Replay" : "Play";
        const tone = p.playedLive ? "live" : finished ? "archived" : inProgress ? "progress" : "";
        const shortDate = formatDateBadge(p.dateKey);
        const weekdayYear = (() => {
          try {
            const d = new Date(`${p.dateKey}T12:00:00Z`);
            const wd = d.toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" });
            return `${wd} · ${p.dateKey.slice(0, 4)}`;
          } catch {
            return p.dateKey;
          }
        })();
        return `
          <div class="era-arc-row">
            <span class="era-arc-num">${escapeHtml(shortDate)}</span>
            <div class="era-arc-main">
              <strong>✦ ${escapeHtml(p.theme)}</strong>
              <span>${escapeHtml(weekdayYear)}</span>
            </div>
            <div class="era-arc-status">
              <span class="era-arc-chip ${tone}">${escapeHtml(status)}</span>
              ${extra ? `<span class="era-arc-extra">${escapeHtml(extra)}</span>` : ""}
            </div>
            <button class="btn ${action === "Replay" ? "secondary" : "era-gold-btn"} sm" data-date="${escapeHtml(p.dateKey)}" data-restart="${finished}" aria-label="${action} ${escapeHtml(shortDate)} daily">${action}</button>
          </div>
        `;
      })
      .join("");

    root.innerHTML = `
      <div class="era-summary-scroll">
        <div class="era-archive">
          <div class="era-arc-head">
            <h1>Past Dailies</h1>
            <span class="era-mode-pill archive">Archive · Unranked</span>
          </div>
          <p class="muted">Play any day you missed. Archive scores never touch the leaderboard or your streak.</p>
          ${rows || `<div class="panel muted">The first Daily is still live. It lands here tomorrow.</div>`}
        </div>
      </div>
    `;
    root.querySelectorAll("[data-date]").forEach((btn) => {
      btn.addEventListener("click", () => {
        ctxOpts.openMode("archive", {
          date: btn.dataset.date,
          restart: btn.dataset.restart === "true",
          replace: false,
        });
      });
    });
  }

  // --- Event artwork: placeholder while loading, styled fallback on failure ---
  function artThumbHtml(round, { small = false, alt, title }) {
    if (!round.imageUrl) return "";
    const art = artwork.get(round.imageUrl) || { status: "loading", src: round.imageUrl, tries: 0 };
    artwork.set(round.imageUrl, art);
    const icon = CATEGORY_COLORS[round.category]?.icon || "🖼";
    return `
      <button class="era-art-thumb${small ? " small" : ""} is-${art.status}" id="era-art-zoom" data-art="${escapeHtml(round.imageUrl)}" title="${escapeHtml(title)}">
        ${art.status === "failed" ? "" : `<img src="${escapeHtml(art.src)}" alt="${escapeHtml(alt)}" loading="eager" />`}
        <span class="era-art-ph">
          <span class="era-art-ph-icon" aria-hidden="true">${icon}</span>
          <span class="era-art-ph-text">${art.status === "failed" ? "No image · Retry" : ""}</span>
        </span>
        <span class="era-art-zoom-cue">⤢</span>
      </button>
    `;
  }

  function wireArt(stageCard, round, thumbOpts, caption) {
    const art = round.imageUrl ? artwork.get(round.imageUrl) : null;
    const thumb = stageCard.querySelector("#era-art-zoom");
    // The blurred backdrop waits for the thumbnail, so a failed image is never requested twice
    const loaded = art?.status === "loaded";
    stageCard.classList.toggle("has-art", loaded);
    if (loaded) stageCard.style.setProperty("--era-bg-img", `url("${art.src}")`);
    else stageCard.style.removeProperty("--era-bg-img");
    if (!thumb || !art) return;

    const refresh = () => {
      const current = stageCard.querySelector("#era-art-zoom");
      if (current?.dataset.art !== round.imageUrl) return; // Moved on to another event
      current.outerHTML = artThumbHtml(round, thumbOpts);
      wireArt(stageCard, round, thumbOpts, caption);
    };

    if (art.status === "loading") {
      const img = thumb.querySelector("img");
      const settle = (status) => {
        if (art.status !== "loading") return;
        art.status = status;
        refresh();
      };
      img.addEventListener("load", () => settle("loaded"));
      img.addEventListener("error", () => settle("failed"));
    }
    thumb.addEventListener("click", () => {
      if (art.status === "loaded") {
        lightboxImg = { url: art.src, caption };
        renderLightbox();
      } else if (art.status === "failed") {
        art.tries += 1;
        art.src = `${round.imageUrl}?retry=${art.tries}`;
        art.status = "loading";
        refresh();
      }
    });
  }

  // --- Run progress shown in the topbar on desktop and in the theme banner on mobile ---
  function renderPips() {
    return (runData.rounds || [])
      .map((r, idx) => {
        if (r.revealed && r.guess) {
          return `<span class="era-pip done" style="background:${r.guess.color}" title="Round ${idx + 1}: ${r.guess.score} pts">${r.guess.emoji}</span>`;
        }
        const isCur = mode === "versus" ? idx === runData.roundIdx : idx === runData.currentRound && !showingReveal;
        return `<span class="era-pip ${isCur ? "active" : ""}">${idx + 1}</span>`;
      })
      .join("");
  }

  function renderModeBadge({ compact = false } = {}) {
    if (mode === "daily") {
      return `<span class="era-mode-pill daily">${compact ? formatDateBadge(runData.dateKey) : `Daily · ${formatDateBadge(runData.dateKey)}`}</span>`;
    }
    if (mode === "archive") {
      return `<span class="era-mode-pill archive">${compact ? `Archive · ${formatDateBadge(runData.dateKey)}` : `Archive · ${formatDateBadge(runData.dateKey)} · Unranked`}</span>`;
    }
    if (mode === "practice") return `<span class="era-mode-pill practice">Practice</span>`;
    const timerTxt = runData.phase === "guessing" ? ` · ${runData.timeLeft}s` : "";
    return `<span class="era-mode-pill versus">Versus${timerTxt}</span>`;
  }

  function renderTopbar() {
    if (!ctxOpts?.topbarCenter || !runData) return;
    let scoreVal = runData.totalScore || 0;
    if (mode === "versus") {
      const me = (runData.standings || []).find((s) => s.id === ctxOpts.playerId);
      scoreVal = me ? me.totalScore : 0;
    }

    const signedInUser = ctxOpts?.getUser?.() || null;
    const currentName = signedInUser ? signedInUser.displayName : getPlayerName();
    // When signed in, the topbar-right already displays the user's Discord avatar & profile menu
    const nameWidgetHtml = signedInUser || mode === "archive"
      ? ""
      : editingTopbarName
        ? `<form id="era-tb-name-form" class="era-tb-name-form">
             <input id="era-tb-name-input" type="text" maxlength="20" value="${escapeHtml(currentName)}" placeholder="Your name…" />
             <button type="submit" class="era-mini-btn save">Save</button>
           </form>`
        : `<button class="btn ghost sm era-name-chip ${currentName && !isAutoGuestName() ? "" : "unset"}" id="era-name-chip" title="Set display name for leaderboards">
             👤 ${escapeHtml(currentName || "Set name")}
           </button>`;

    ctxOpts.topbarCenter.innerHTML = `
      <div class="era-topbar">
        ${renderModeBadge()}
        ${mode === "archive" ? `<span class="era-mode-pill archive era-mobile-only">Unranked</span>` : ""}
        <div class="era-pips">${renderPips()}</div>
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
    if (yearInput) {
      const next = hasPin ? String(Math.abs(activeGuessYear)) : "";
      if (yearInput.value !== next) yearInput.value = next;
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
        <div class="scroll-cue"><div class="scroll-cue-body"><table class="hist-tbl era-lb-tbl">
          <thead>
            <tr><th>#</th><th>Player</th><th>Rounds</th><th class="hist-num">Score</th><th class="hist-num" title="Median years off across the 5 events">Median Err</th></tr>
          </thead>
          <tbody>
            ${activeRows
              .map((r, i) => {
                return `
                  <tr class="${r.playerId === ctxOpts.playerId ? "me" : ""}">
                    <td style="color:var(--muted)">${i === 0 ? "👑" : i + 1}</td>
                    <td><div class="hist-player">${r.avatarUrl ? `<img class="lb-avatar" src="${escapeHtml(r.avatarUrl)}" alt="" />` : ""}<strong>${escapeHtml(r.name)}</strong></div></td>
                    <td class="era-lb-emojis">${(r.emojis || []).join("")}</td>
                    <td class="hist-num hi" style="color:var(--gold)">${r.totalScore.toLocaleString()}</td>
                    <td class="hist-num">${(r.medianDiff ?? 0).toLocaleString()}y</td>
                  </tr>
                `;
              })
              .join("")}
          </tbody>
        </table></div></div>
      `;
    } else {
      if (activeRows.length === 0) {
        return `<div class="muted era-empty-lb">No completed dailies recorded yet.</div>`;
      }
      return `
        <div class="scroll-cue"><div class="scroll-cue-body"><table class="hist-tbl era-lb-tbl">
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
        </table></div></div>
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
              <div class="muted" style="font-size:0.78rem">Daily standings, monthly totals and today's five</div>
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
    if (lb) return; // Already open: don't rebuild it on every Versus tick
    lb = document.createElement("div");
    lb.id = "era-lightbox";
    lb.className = "era-modal-backdrop";
    root.appendChild(lb);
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
          <div id="era-theme-banner" class="era-theme-banner"></div>
          <div id="era-stage-card" class="era-stage-card"></div>

          <div class="era-timeline-wrap">
            <div class="era-tl-header">
              <span class="era-tl-hint" id="era-tl-hint">Click or drag to place your pin · Scroll to zoom</span>
              <div class="era-tl-zoom-group">
                <span id="era-zoom-badge" class="era-zoom-badge">1.0×</span>
                <button class="era-mini-btn" id="era-zoom-out" title="Zoom out" aria-label="Zoom out">−</button>
                <button class="era-mini-btn" id="era-zoom-reset" title="Reset zoom">Reset</button>
                <button class="era-mini-btn" id="era-zoom-in" title="Zoom in" aria-label="Zoom in">+</button>
              </div>
            </div>
            <div class="era-canvas-box"><canvas id="era-timeline-canvas" class="era-canvas"></canvas></div>
          </div>

          <div id="era-controls-bar" class="era-controls-bar"></div>
        </div>
      `;

      const canvas = root.querySelector("#era-timeline-canvas");
      timeline = createTimelineCanvas(canvas, {
        onGuessChange: (y) => {
          activeGuessYear = y;
          lastTypedYear = null;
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
      const kicker = {
        daily: "Today's Theme",
        archive: "Archive Theme",
        practice: "Run Theme",
        versus: "Match Theme",
      }[mode];
      themeBanner.innerHTML = `
        <span class="era-mobile-only">${renderModeBadge({ compact: true })}</span>
        <span class="era-tb-kicker">${kicker}</span>
        <span class="era-tb-dot">·</span>
        <strong class="era-tb-name">✦ ${escapeHtml(runData.theme || "Mixed Eras")}</strong>
        <span class="era-tb-count">All ${runData.totalRounds || 5} events</span>
        <span class="era-tb-pips era-mobile-only">${renderPips()}</span>
      `;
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
            ? mode === "practice"
              ? "View Practice Summary →"
              : mode === "archive"
                ? "View Archive Results →"
                : "View Daily Results →"
            : "Next Event →";

      const hasRange = Boolean(revealObj.yearRangeLabel);
      const diffText = !myGuess || myGuess.diff == null
        ? "No guess submitted"
        : myGuess.diff === 0
          ? hasRange && myGuess.guessYear !== revealObj.year
            ? "Inside the accepted range, so it counts as exact."
            : "Exact year! Bullseye perfection."
          : `Off by ${myGuess.diff.toLocaleString()} year${myGuess.diff === 1 ? "" : "s"}${hasRange ? " from the accepted range" : ""}`;
      const rangeLine = hasRange
        ? `<div class="era-range-line">Accepted range: <strong>${escapeHtml(revealObj.yearRangeLabel)}</strong></div>`
        : "";

      const hintMathLine =
        myGuess?.hintUsed && myGuess.rawScore != null
          ? `<div class="era-hint-penalty-line">💡 Context hint used (−35%): ${myGuess.rawScore} × 0.65 = <strong>+${myGuess.score} pts</strong></div>`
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

      const artOpts = { small: true, alt: revealObj.title, title: "Click to inspect artwork" };
      stageCard.className = "era-stage-card is-reveal";
      stageCard.innerHTML = `
        <div class="era-reveal-left">
          <div class="era-meta-row">
            ${renderDifficultyBadge(revealObj)}
            <span class="era-loc-pill">📍 ${escapeHtml(revealObj.location)}</span>
          </div>
          <div class="era-reveal-year-row">
            <span class="era-true-year">${escapeHtml(yearLabel(revealObj))}</span>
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
          ${rangeLine}
          ${hintMathLine}
          ${versusRows}
          ${renderGroupStrip(revealObj)}
        </div>
        <div class="era-reveal-right">
          <div class="era-reveal-story-wrap">
            ${artThumbHtml(revealObj, artOpts)}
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

      wireArt(stageCard, revealObj, artOpts, revealObj.imageCredit || revealObj.title);

      stageCard.querySelector("#era-next-btn").addEventListener("click", () => {
        if (mode === "versus") {
          ctxOpts.sendAction({ type: "next_round" });
        } else {
          advanceFromReveal();
        }
      });

      hintEl.textContent = isTouchLayout()
        ? `Pinch or drag${revealObj.groupGuesses?.length ? " · Tap a marker" : " to explore"}`
        : "Scroll or drag to inspect the timeline · Anchor stays pinned for future rounds";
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
            <div class="era-hint-row is-trigger">
              <button class="era-hint-trigger" id="era-hint-ask-btn" title="Reveal a context hint (−${penaltyPct}% score)">💡 Hint</button>
            </div>
          `;
        }
      }

      // imageCredit can name the year, so nothing here may use it: the caption stays the event title
      const artOpts = { alt: "Historical artwork for this event", title: "Click to enlarge artwork" };
      stageCard.className = "era-stage-card is-prompt";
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
          </div>
          ${artThumbHtml(activeRound, artOpts)}
          ${hintBlockHtml}
        </div>
      `;

      wireArt(stageCard, activeRound, artOpts, activeRound.title);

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

      const isTouch = isTouchLayout();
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

      // Only rebuild the controls for a new round or lock state, so re-renders (every second in Versus)
      // don't knock the player out of the year box
      const controlsKey = `${activeRound.id}|${isVersusLocked}`;
      if (controlsBar.dataset.key === controlsKey) {
        updateYearInputsUI();
      } else {
        controlsBar.dataset.key = controlsKey;
        renderControls(controlsBar, { hasPin, isBce, isVersusLocked });
      }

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

  /** "3 others guessed" plus who said what. Only revealed rounds ever carry groupGuesses. */
  function renderGroupStrip(round) {
    const group = round.groupGuesses || [];
    if (group.length === 0) return "";
    const myScore = round.guess?.score ?? 0;
    const beaten = group.filter((g) => g.score < myScore).length;
    const verdict = beaten === 0 ? "" : beaten === group.length ? ` · you beat ${beaten === 1 ? "them" : "them all"}` : ` · you beat ${beaten}`;
    const sorted = [...group].sort((a, b) => b.score - a.score);
    const shown = sorted.slice(0, 6);
    return `
      <div class="era-group-strip">
        <span class="era-group-count">${group.length} other${group.length === 1 ? "" : "s"} guessed${verdict}</span>
        <div class="era-group-chips">
          ${shown
            .map(
              (g) =>
                `<span class="era-group-chip"><strong>${escapeHtml(g.name)}</strong> ${formatYear(g.guessYear)} <em>+${g.score}${g.hintUsed ? " 💡" : ""}</em></span>`
            )
            .join("")}
          ${group.length > shown.length ? `<span class="era-group-chip">+${group.length - shown.length} more</span>` : ""}
        </div>
      </div>
    `;
  }

  function renderControls(controlsBar, { hasPin, isBce, isVersusLocked }) {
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
        lastTypedYear = null;
        timeline.setGuessYear(activeGuessYear, false);
        updateYearInputsUI();
        sound.playTick();
      });
    });

    const yearInput = controlsBar.querySelector("#era-year-input");
    yearInput.addEventListener("input", () => {
      const digits = yearInput.value.replace(/[^0-9]/g, "").slice(0, 4);
      yearInput.value = digits;
      const n = parseInt(digits, 10);
      if (!(n > 0)) {
        activeGuessYear = null;
        lastTypedYear = null;
        timeline.setGuessYear(null, false);
        updateYearInputsUI();
        return;
      }
      const sign = activeGuessYear != null ? Math.sign(activeGuessYear) : preferredSign;
      activeGuessYear = clampYear(sign * n);
      lastTypedYear = n;
      timeline.setGuessYear(activeGuessYear, false);
      // The box always shows the year that will be locked in, so an out-of-range year snaps right away
      updateYearInputsUI();
      if (Math.abs(activeGuessYear) !== n) flagClampedYear(yearInput, n);
    });
    yearInput.addEventListener("blur", () => updateYearInputsUI());

    const bceBtn = controlsBar.querySelector("#era-bce-btn");
    bceBtn.addEventListener("click", () => {
      if (activeGuessYear == null) {
        preferredSign = -preferredSign;
        updateYearInputsUI();
        sound.playTick();
        return;
      }
      yearInput.closest(".era-year-box").classList.remove("is-clamped");
      activeGuessYear = clampYear(-Math.sign(activeGuessYear) * (lastTypedYear ?? Math.abs(activeGuessYear)));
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
  }

  function flagClampedYear(input, typed) {
    const box = input.closest(".era-year-box");
    box.classList.remove("is-clamped");
    void box.offsetWidth; // restart the animation
    box.classList.add("is-clamped");
    const fitsAsBce = activeGuessYear > 0 && typed <= -MIN_YEAR;
    toast(
      fitsAsBce
        ? `The timeline ends at ${MAX_YEAR}. For ${typed} BCE, tap CE to switch.`
        : `The timeline runs from ${formatYear(MIN_YEAR)} to ${MAX_YEAR}.`
    );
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
    const medianErr = median(rounds.map((r) => r.guess?.diff).filter((d) => d != null));
    const emojis =
      mode === "versus"
        ? (runData.standings || []).find((s) => s.id === ctxOpts.playerId)?.emojis || []
        : runData.emojis || [];

    const isDaily = mode === "daily";
    const isArchive = mode === "archive";
    const isPractice = mode === "practice";
    const isVersus = mode === "versus";
    const myLbRow = isDaily ? (runData.leaderboard || []).find((r) => r.playerId === ctxOpts.playerId) : null;
    const signedInUser = ctxOpts?.getUser?.() || null;
    const hasDiscordAuth = Boolean(ctxOpts?.getAuthProviders?.()?.discord);
    const hasGoogleAuth = Boolean(ctxOpts?.getAuthProviders?.()?.google);
    const hasAnyAuth = hasDiscordAuth || hasGoogleAuth;
    const savedName = signedInUser ? signedInUser.displayName : getPlayerName();
    const displayGuestName = myLbRow?.name || savedName;
    const isAutoName = isAutoGuestName() || myLbRow?.name === "Time Traveler";
    const needsClaimName = isDaily && !signedInUser && (!savedName || isAutoName || hasAnyAuth);
    const authSignInLabel =
      hasGoogleAuth && hasDiscordAuth
        ? "Sign in with Google or Discord"
        : hasGoogleAuth
          ? "Sign in with Google"
          : "Sign in with Discord";

    root.innerHTML = `
      <div class="era-summary-scroll">
        <div class="era-summary">
          ${
            needsClaimName
              ? `
                <form class="era-claim-banner" id="era-claim-form">
                  <div class="era-claim-text">
                    <strong>${hasAnyAuth ? "Sync your score & streak across devices" : "Claim your leaderboard name"}</strong>
                    <span>${
                      hasAnyAuth
                        ? `Playing as guest (${escapeHtml(displayGuestName)}). ${authSignInLabel} to claim this run, or set a guest name.`
                        : `You're currently listed as <em>${escapeHtml(displayGuestName)}</em> — set your name so friends recognize your score.`
                    }</span>
                  </div>
                  <div class="era-claim-controls">
                    ${
                      hasGoogleAuth && ctxOpts?.getGoogleLoginUrl
                        ? `<a class="btn-google" href="${escapeHtml(ctxOpts.getGoogleLoginUrl())}">Sign in with Google</a>`
                        : ""
                    }
                    ${
                      hasDiscordAuth && ctxOpts?.getDiscordLoginUrl
                        ? `<a class="btn-discord" href="${escapeHtml(ctxOpts.getDiscordLoginUrl())}">Sign in with Discord</a>`
                        : ""
                    }
                    <input id="era-claim-input" type="text" maxlength="20" value="${escapeHtml(isAutoName ? "" : savedName)}" placeholder="${escapeHtml(displayGuestName)}" />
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
                    ? `Daily · ${formatDateBadge(runData.dateKey, { year: "numeric" })}${runData.theme ? ` · Theme: ${escapeHtml(runData.theme)}` : ""}`
                    : isArchive
                      ? `Archive · ${formatDateBadge(runData.dateKey, { year: "numeric" })} · Unranked${runData.theme ? ` · Theme: ${escapeHtml(runData.theme)}` : ""}`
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
                ${medianErr == null ? "" : `<span>Median error: <strong>${medianErr.toLocaleString()} yr${medianErr === 1 ? "" : "s"}</strong></span>`}
                ${isDaily && runData.playerStreak > 0 ? `<span class="era-streak-pill">🔥 ${runData.playerStreak}-day streak</span>` : ""}
                ${
                  isArchive && runData.dailyStats?.playersFinished > 0
                    ? `<span>Live that day: <strong>${runData.dailyStats.playersFinished}</strong> played · avg <strong>${runData.dailyStats.avgScore.toLocaleString()}</strong></span>`
                    : ""
                }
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
                     <button class="btn secondary" id="era-open-archive-btn">Past Dailies</button>
                     <button class="btn secondary" id="era-play-practice-btn">Play Practice</button>`
                  : isArchive
                    ? `<button class="btn secondary" id="era-open-archive-btn">Past Dailies</button>
                       <button class="btn ghost" id="era-back-daily-btn">Today's Daily</button>`
                  : isPractice
                    ? `<button class="btn secondary" id="era-play-practice-btn">New Practice Run</button>
                       <button class="btn ghost" id="era-back-daily-btn">Today's Daily</button>`
                    : ""
              }
            </div>
          </div>

          <div class="era-timeline-wrap compact">
            <div class="era-tl-header">
              <span class="era-tl-hint">${
                isTouchLayout()
                  ? "Tap any round below to spotlight it"
                  : "Hover or click any round below to spotlight its arc on the timeline"
              }</span>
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
                const dTxt = !g || g.diff == null ? "No guess" : g.diff === 0 ? "Exact!" : `${g.diff.toLocaleString()}y off`;
                const pinTxt = g?.guessYear != null ? formatYear(g.guessYear) : "—";
                return `
                  <div class="era-round-row" data-ridx="${i}">
                    <div class="era-rr-idx">${g?.emoji || "•"}</div>
                    <div class="era-rr-main">
                      <div class="era-rr-title">
                        <strong>${escapeHtml(r.title)}</strong>
                        <span class="era-rr-year">${escapeHtml(yearLabel(r))}</span>
                        ${renderDifficultyBadge(r)}
                      </div>
                      <div class="era-rr-pin-mobile">You: <strong>${pinTxt}</strong>${g?.diff != null ? ` · ${escapeHtml(dTxt)}` : ""}</div>
                      <div class="era-rr-sub">
                        <span>${escapeHtml(r.location)}${g?.hintUsed ? " · 💡 Hint (−35%)" : ""}${r.yearRangeLabel ? ` · Accepted: ${escapeHtml(r.yearRangeLabel)}` : ""}</span>
                        ${
                          r.sourceUrl
                            ? ` · <a href="${escapeHtml(r.sourceUrl)}" target="_blank" rel="noopener noreferrer">Wikipedia ↗</a>`
                            : ""
                        }
                      </div>
                    </div>
                    <div class="era-rr-guess">
                      <div>Pin: <strong>${pinTxt}</strong></div>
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
                    <div class="history-card-title">Daily Leaderboard · ${formatDateBadge(runData.dateKey)} (${(runData.leaderboard || []).length})</div>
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

    attachScrollCues(root);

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
        await copyText(text);
        toast("Spoiler-free share card copied!");
      } catch {
        toast("Couldn't copy the share card. Check your browser's clipboard permission.");
      }
    });

    root.querySelector("#era-play-practice-btn")?.addEventListener("click", () => {
      ctxOpts.openMode("practice", { fresh: true });
    });

    root.querySelector("#era-open-archive-btn")?.addEventListener("click", () => {
      ctxOpts.openMode("archive");
    });

    root.querySelector("#era-open-dash-btn")?.addEventListener("click", () => {
      showLeaderboardModal = true;
      renderModal();
    });

    root.querySelector("#era-back-daily-btn")?.addEventListener("click", () => {
      ctxOpts.openMode("daily");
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
      lastTypedYear = null;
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
        loadPractice({ fresh: options.fresh });
      } else if (options.standaloneMode === "archive") {
        if (options.archiveDate) loadArchiveRun(options.archiveDate, { restart: options.restart });
        else loadArchiveList();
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
          const scrollTop = root?.querySelector(".era-summary-scroll")?.scrollTop || 0;
          render(); // Rebuilds the summary and reopens the dashboard modal if it was up
          const scroller = root?.querySelector(".era-summary-scroll");
          if (scroller) scroller.scrollTop = scrollTop;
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
