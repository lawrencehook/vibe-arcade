import crypto from "node:crypto";
import { db, runInTransaction } from "./db.js";
import {
  ERA_EVENTS,
  ERA_EVENT_MAP,
  DAILY_THEMES,
  DIFFICULTY_LABELS,
  HINT_PENALTY_PCT,
  HINT_MULTIPLIER,
  clampYear,
  formatYear,
  scoreGuess,
} from "./data/era-events.js";

const ROUNDS_PER_RUN = 5;
// Continuous difficultyScore ramp (1 = easiest household anchor -> 100 = deepest cut)
const DIFFICULTY_WINDOWS = [
  { target: 12, min: 1, max: 28, tier: 1 },
  { target: 28, min: 15, max: 44, tier: 1 },
  { target: 50, min: 38, max: 64, tier: 2 },
  { target: 70, min: 58, max: 85, tier: 3 },
  { target: 88, min: 74, max: 100, tier: 3 },
];
const LAUNCH_DATE = "2026-12-18"; // Daily #1
const DAILY_TIME_ZONE = "America/New_York";
const DAILY_RESET_HOUR = 5; // 5:00 AM Eastern Time (handles EST/EDT automatically)
const MAX_PRACTICE_SESSIONS = 150;
const MAX_DECK_CACHE_DAYS = 14;

// Ephemeral in-memory practice sessions (never pollute daily leaderboards)
const practiceSessions = new Map();

// --- Prepared SQLite Statements ---
const stmtGetSession = db.prepare(`
  SELECT * FROM era_daily_sessions WHERE date_key = ? AND player_id = ?
`);

const stmtInsertSession = db.prepare(`
  INSERT INTO era_daily_sessions
    (date_key, player_id, player_name, started_at, completed_at, total_score, total_diff, exact_count)
  VALUES (?, ?, ?, ?, NULL, 0, 0, 0)
`);

const stmtUpdateSessionName = db.prepare(`
  UPDATE era_daily_sessions SET player_name = ? WHERE date_key = ? AND player_id = ?
`);

const stmtUpdateAllPlayerNames = db.prepare(`
  UPDATE era_daily_sessions SET player_name = ? WHERE player_id = ? AND player_name != ?
`);

const stmtUpdateSessionTotals = db.prepare(`
  UPDATE era_daily_sessions
  SET total_score = ?, total_diff = ?, exact_count = ?, completed_at = COALESCE(completed_at, ?)
  WHERE date_key = ? AND player_id = ?
`);

const stmtGetGuesses = db.prepare(`
  SELECT * FROM era_daily_guesses WHERE date_key = ? AND player_id = ? ORDER BY round_idx ASC
`);

const stmtInsertGuess = db.prepare(`
  INSERT INTO era_daily_guesses
    (date_key, player_id, round_idx, event_id, guess_year, true_year, diff, tolerance, raw_score, score, hint_used, hint_penalty, tier, emoji, color)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

const stmtGetHints = db.prepare(`
  SELECT round_idx FROM era_daily_hints WHERE date_key = ? AND player_id = ?
`);

const stmtInsertHint = db.prepare(`
  INSERT OR IGNORE INTO era_daily_hints (date_key, player_id, round_idx, revealed_at)
  VALUES (?, ?, ?, ?)
`);

const stmtDailyLeaderboard = db.prepare(`
  SELECT
    s.player_id,
    COALESCE(u.display_name, s.player_name) AS player_name,
    u.avatar_url AS avatar_url,
    s.total_score,
    s.exact_count,
    s.total_diff,
    s.completed_at,
    (SELECT GROUP_CONCAT(emoji, '|') FROM (
       SELECT g.emoji FROM era_daily_guesses g
       WHERE g.date_key = s.date_key AND g.player_id = s.player_id
       ORDER BY g.round_idx ASC
    )) AS emojis_concat,
    (SELECT COUNT(*) FROM era_daily_guesses g
     WHERE g.date_key = s.date_key AND g.player_id = s.player_id AND g.hint_used = 1) AS hints_count
  FROM era_daily_sessions s
  LEFT JOIN users u ON u.id = s.player_id
  WHERE s.date_key = ? AND s.completed_at IS NOT NULL
  ORDER BY s.total_score DESC, s.total_diff ASC, s.completed_at ASC
  LIMIT 30
`);

const stmtDailyStats = db.prepare(`
  SELECT
    COUNT(*) AS players_finished,
    COALESCE(ROUND(AVG(total_score)), 0) AS avg_score,
    COALESCE(MAX(total_score), 0) AS highest_score
  FROM era_daily_sessions
  WHERE date_key = ? AND completed_at IS NOT NULL
`);

const stmtAllTimeCompleted = db.prepare(`
  SELECT
    s.date_key,
    s.player_id,
    COALESCE(u.display_name, s.player_name) AS player_name,
    u.avatar_url AS avatar_url,
    s.total_score,
    s.exact_count
  FROM era_daily_sessions s
  LEFT JOIN users u ON u.id = s.player_id
  WHERE s.completed_at IS NOT NULL
  ORDER BY s.date_key ASC
`);

const stmtDayCompletedWithMeta = db.prepare(`
  SELECT
    s.player_id,
    COALESCE(u.display_name, s.player_name) AS player_name,
    u.avatar_url AS avatar_url,
    CASE WHEN u.id IS NOT NULL THEN 1 ELSE 0 END AS is_signed_in,
    s.total_score,
    s.exact_count,
    s.total_diff,
    s.completed_at
  FROM era_daily_sessions s
  LEFT JOIN users u ON u.id = s.player_id
  WHERE s.date_key = ? AND s.completed_at IS NOT NULL
  ORDER BY s.total_score DESC, s.total_diff ASC, s.completed_at ASC
`);

const stmtDayGuessesAll = db.prepare(`
  SELECT player_id, round_idx, score, diff, hint_used, emoji, color
  FROM era_daily_guesses
  WHERE date_key = ?
  ORDER BY round_idx ASC
`);

const stmtAllSignedInUsers = db.prepare(`
  SELECT id, display_name, avatar_url, created_at
  FROM users
  ORDER BY created_at DESC
`);

const stmtCompletedInDateRange = db.prepare(`
  SELECT
    s.date_key,
    s.player_id,
    COALESCE(u.display_name, s.player_name) AS player_name,
    u.avatar_url AS avatar_url,
    s.total_score,
    s.exact_count,
    s.total_diff,
    s.completed_at
  FROM era_daily_sessions s
  LEFT JOIN users u ON u.id = s.player_id
  WHERE s.completed_at IS NOT NULL AND s.date_key >= ? AND s.date_key <= ?
  ORDER BY s.date_key ASC, s.total_score DESC, s.total_diff ASC, s.completed_at ASC
`);

const stmtDistinctCompletedDates = db.prepare(`
  SELECT DISTINCT date_key FROM era_daily_sessions
  WHERE completed_at IS NOT NULL
  ORDER BY date_key ASC
`);

// --- Deterministic PRNG ---
function hashStringToUint32(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const easternDateTimeFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: DAILY_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

function getEasternParts(date) {
  const parts = easternDateTimeFmt.formatToParts(date);
  const map = {};
  for (const p of parts) {
    if (p.type !== "literal") map[p.type] = Number(p.value);
  }
  return {
    year: map.year,
    month: map.month,
    day: map.day,
    hour: map.hour % 24,
    minute: map.minute,
    second: map.second,
  };
}

function formatDateKeyParts(year, month, day) {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function easternWallTimeToUtcMs(dateKey, hour = DAILY_RESET_HOUR, minute = 0, second = 0) {
  const [year, month, day] = dateKey.split("-").map(Number);
  const targetAsUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  // Start with EST (UTC-5) estimate and converge to exact Eastern offset (EST or EDT)
  let utcMs = targetAsUtc + 5 * 3600 * 1000;
  for (let i = 0; i < 3; i++) {
    const actual = getEasternParts(new Date(utcMs));
    const actualAsUtc = Date.UTC(
      actual.year,
      actual.month - 1,
      actual.day,
      actual.hour,
      actual.minute,
      actual.second
    );
    const diff = targetAsUtc - actualAsUtc;
    if (diff === 0) break;
    utcMs += diff;
  }
  return utcMs;
}

export function getTodayKey(now = new Date()) {
  const et = getEasternParts(now);
  const calendarKey = formatDateKeyParts(et.year, et.month, et.day);
  return et.hour < DAILY_RESET_HOUR ? shiftDateKey(calendarKey, -1) : calendarKey;
}

export function isValidDateKey(dateKey) {
  return typeof dateKey === "string" && /^\d{4}-\d{2}-\d{2}$/.test(dateKey);
}

function shiftDateKey(dateKey, deltaDays) {
  const d = new Date(`${dateKey}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

export function getPuzzleNumber(dateKey) {
  const start = Date.parse(`${LAUNCH_DATE}T00:00:00Z`);
  const cur = Date.parse(`${dateKey}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(cur)) return 1;
  const diffDays = Math.floor((cur - start) / 86400000);
  return Math.max(1, diffDays + 1);
}

export function getMsUntilNextDaily(now = new Date()) {
  const nextDateKey = shiftDateKey(getTodayKey(now), 1);
  const nextResetMs = easternWallTimeToUtcMs(nextDateKey, DAILY_RESET_HOUR, 0, 0);
  return Math.max(1000, nextResetMs - now.getTime());
}

function getEraBucketIndex(year) {
  if (year < 500) return 0;
  if (year <= 1799) return 1;
  if (year <= 1919) return 2;
  if (year <= 1979) return 3;
  return 4;
}

// Already-played historical days (Daily #1–#5) preserved so existing scores & summaries stay exact.
const FROZEN_PAST_BUNDLES = {
  "2026-12-18": { theme: "Signals & Machines", ids: ["mod-36", "con-27", "anc-15", "con-11", "mod-12"] },
  "2026-12-19": { theme: "Sea, Ice & Voyages", ids: ["ico-06", "ico-05", "con-35", "anc-04", "con-14"] },
  "2026-12-20": { theme: "Sky & Cosmos", ids: ["con-15", "mod-07", "con-40", "mod-40", "anc-21"] },
  "2026-12-21": { theme: "Paper, Ink & Stories", ids: ["ico-11", "ico-12", "anc-05", "mod-33", "anc-23"] },
  "2026-12-22": { theme: "Art, Sound & Spectacle", ids: ["ico-27", "con-07", "mod-09", "anc-08", "anc-20"] },
};

function pickThemeForDate(dateKey) {
  if (FROZEN_PAST_BUNDLES[dateKey]) return FROZEN_PAST_BUNDLES[dateKey].theme;
  // Offset cycle index from 2026-12-23 (Puzzle #6) so every cycle visits all tight themes once
  const pNum = Math.max(1, getPuzzleNumber(dateKey) - 5);
  const cycle = Math.floor((pNum - 1) / DAILY_THEMES.length);
  const idxInCycle = (pNum - 1) % DAILY_THEMES.length;
  const rng = mulberry32(hashStringToUint32(`era-theme-cycle-v4:${cycle}`));
  const order = [...DAILY_THEMES];
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order[idxInCycle] || DAILY_THEMES[0];
}

function pickThemedDeckWithRng(rng, theme, excludedIds = new Set()) {
  const usedIds = new Set();
  const usedBuckets = new Set();
  const picked = [];

  // Strictly restrict to events belonging to today's shared theme (5/5 guaranteed).
  const fullThemePool = ERA_EVENTS.filter((ev) => ev.themes.includes(theme));
  const themePool = fullThemePool.length >= ROUNDS_PER_RUN ? fullThemePool : ERA_EVENTS;

  for (const win of DIFFICULTY_WINDOWS) {
    const avail = themePool.filter((ev) => !usedIds.has(ev.id));
    const inWindow = (ev) => ev.difficultyScore >= win.min && ev.difficultyScore <= win.max;
    const inWide = (ev) => ev.difficultyScore >= win.min - 12 && ev.difficultyScore <= win.max + 12;

    // Never leave the shared theme — relax difficulty window or recency inside the theme first.
    const tiers = [
      avail.filter((ev) => inWindow(ev) && !excludedIds.has(ev.id)),
      avail.filter((ev) => inWindow(ev)),
      avail.filter((ev) => inWide(ev) && !excludedIds.has(ev.id)),
      avail.filter((ev) => inWide(ev)),
      avail.filter((ev) => !excludedIds.has(ev.id)),
      avail,
    ];

    const pool = tiers.find((t) => t.length > 0) || avail;

    let best = null;
    let bestScore = -Infinity;
    for (const ev of pool) {
      const bucket = getEraBucketIndex(ev.year);
      const distPenalty = Math.abs(ev.difficultyScore - win.target) / 14;
      let s = rng() * 0.9 - distPenalty;
      // Spread across historical eras (ancient -> early modern -> modern -> contemporary)
      if (!usedBuckets.has(bucket)) s += 1.6;
      if (s > bestScore) {
        bestScore = s;
        best = ev;
      }
    }

    if (best) {
      picked.push(best);
      usedIds.add(best.id);
      usedBuckets.add(getEraBucketIndex(best.year));
    }
  }

  picked.sort((a, b) => a.difficultyScore - b.difficultyScore);
  return picked;
}

const dailyDeckCache = new Map();

export function getDailyBundle(dateKey = getTodayKey(), depth = 0) {
  const key = isValidDateKey(dateKey) ? dateKey : getTodayKey();
  if (dailyDeckCache.has(key)) return dailyDeckCache.get(key);

  const frozen = FROZEN_PAST_BUNDLES[key];
  if (frozen) {
    const events = frozen.ids.map((id) => ERA_EVENT_MAP.get(id)).filter(Boolean);
    const bundle = { theme: frozen.theme, events };
    if (depth === 0) dailyDeckCache.set(key, bundle);
    return bundle;
  }

  const theme = pickThemeForDate(key);

  const recentIds = new Set();
  if (depth < 4) {
    for (let d = 1; d <= 4; d++) {
      const prevKey = shiftDateKey(key, -d);
      const prevBundle = getDailyBundle(prevKey, depth + 1);
      for (const ev of prevBundle.events) recentIds.add(ev.id);
    }
  }

  const rng = mulberry32(hashStringToUint32(`era-daily-v4:${key}`));
  const events = pickThemedDeckWithRng(rng, theme, recentIds);
  const bundle = { theme, events };
  if (depth === 0) {
    if (dailyDeckCache.size >= MAX_DECK_CACHE_DAYS) {
      const oldest = dailyDeckCache.keys().next().value;
      if (oldest) dailyDeckCache.delete(oldest);
    }
    dailyDeckCache.set(key, bundle);
  }
  return bundle;
}

export function getDailyDeck(dateKey = getTodayKey()) {
  return getDailyBundle(dateKey).events;
}

export function createRandomBundle(excludeToday = true) {
  const excluded = new Set();
  if (excludeToday) {
    for (const ev of getDailyDeck(getTodayKey())) {
      excluded.add(ev.id);
    }
  }
  const seed = crypto.randomBytes(4).readUInt32BE(0);
  const rng = mulberry32(seed);
  const theme = DAILY_THEMES[Math.floor(rng() * DAILY_THEMES.length)];
  const events = pickThemedDeckWithRng(rng, theme, excluded);
  return { theme, events };
}

export function createRandomDeck(excludeToday = true) {
  return createRandomBundle(excludeToday).events;
}

function sanitizePlayerName(raw) {
  const cleaned = String(raw || "")
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, 20);
  return cleaned || "Time Traveler";
}

function sanitizePlayerId(raw) {
  const s = String(raw || "").trim();
  if (/^[a-zA-Z0-9_-]{8,64}$/.test(s)) return s;
  return null;
}

function loadDailySession(dateKey, pid) {
  if (!pid) return null;
  const row = stmtGetSession.get(dateKey, pid);
  if (!row) return null;
  const guessRows = stmtGetGuesses.all(dateKey, pid);
  const hintRows = stmtGetHints.all(dateKey, pid);
  const hintsUsed = {};
  for (const h of hintRows) hintsUsed[h.round_idx] = true;

  return {
    playerId: row.player_id,
    playerName: row.player_name,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    totalScore: row.total_score,
    totalDiff: row.total_diff,
    exactCount: row.exact_count,
    hintsUsed,
    guesses: guessRows.map((g) => ({
      roundIdx: g.round_idx,
      eventId: g.event_id,
      guessYear: g.guess_year,
      trueYear: g.true_year,
      diff: g.diff,
      tolerance: g.tolerance,
      rawScore: g.raw_score,
      score: g.score,
      hintUsed: Boolean(g.hint_used),
      hintPenalty: g.hint_penalty,
      tier: g.tier,
      emoji: g.emoji,
      color: g.color,
    })),
  };
}

function ensureDailySession(dateKey, pid, playerName) {
  let row = stmtGetSession.get(dateKey, pid);
  if (!row) {
    stmtInsertSession.run(dateKey, pid, sanitizePlayerName(playerName), new Date().toISOString());
  } else if (playerName && String(playerName).trim()) {
    const nextName = sanitizePlayerName(playerName);
    if (row.player_name !== nextName) {
      stmtUpdateSessionName.run(nextName, dateKey, pid);
    }
  }
  return loadDailySession(dateKey, pid);
}

function serializePromptOnly(ev, roundIdx, hintRevealed = false) {
  return {
    roundIdx,
    id: ev.id,
    title: ev.title,
    clue: ev.clue,
    category: ev.category,
    location: ev.location,
    difficulty: ev.difficulty || 2,
    difficultyLabel: DIFFICULTY_LABELS[ev.difficulty || 2] || "Medium",
    imageUrl: ev.media ? `./api/era/img/${encodeURIComponent(ev.id)}` : null,
    hasHint: Boolean(ev.hint),
    hintUsed: Boolean(hintRevealed),
    hint: hintRevealed ? ev.hint : null,
    hintPenaltyPct: HINT_PENALTY_PCT,
    revealed: false,
  };
}

function serializeRevealed(ev, roundIdx, guessRecord) {
  return {
    roundIdx,
    id: ev.id,
    title: ev.title,
    clue: ev.clue,
    category: ev.category,
    location: ev.location,
    difficulty: ev.difficulty || 2,
    difficultyLabel: DIFFICULTY_LABELS[ev.difficulty || 2] || "Medium",
    imageUrl: ev.media ? `./api/era/img/${encodeURIComponent(ev.id)}` : null,
    imageCredit: ev.media?.imageCredit || null,
    year: ev.year,
    displayYear: ev.displayYear || formatYear(ev.year),
    story: ev.story,
    hint: ev.hint || null,
    hintUsed: Boolean(guessRecord?.hintUsed),
    sourceTitle: ev.sourceTitle,
    sourceUrl: ev.sourceUrl,
    revealed: true,
    guess: guessRecord,
  };
}

function buildRunPayload(deck, session, extra = {}) {
  const guesses = session?.guesses || [];
  const hintsUsed = session?.hintsUsed || {};
  const currentRound = guesses.length;
  const finished = currentRound >= deck.length;

  const rounds = deck.map((ev, idx) => {
    const g = guesses[idx];
    if (g) {
      const recordedEv = (g.eventId && ERA_EVENT_MAP.get(g.eventId)) || ev;
      return serializeRevealed(recordedEv, idx, g);
    }
    if (idx === currentRound) return serializePromptOnly(ev, idx, Boolean(hintsUsed[idx]));
    return {
      roundIdx: idx,
      difficulty: ev.difficulty || 2,
      difficultyLabel: DIFFICULTY_LABELS[ev.difficulty || 2] || "Medium",
      locked: true,
      revealed: false,
    };
  });

  const totalScore = guesses.reduce((sum, g) => sum + (g.score || 0), 0);
  const totalDiff = guesses.reduce((sum, g) => sum + (g.diff || 0), 0);
  const exactCount = guesses.filter((g) => g.diff === 0 && !g.hintUsed).length;
  const hintsCount = guesses.filter((g) => g.hintUsed).length;

  return {
    totalRounds: deck.length,
    status: finished ? "finished" : "playing",
    currentRound: finished ? deck.length : currentRound,
    totalScore,
    maxScore: deck.length * 1000,
    totalDiff,
    exactCount,
    hintsCount,
    hintPenaltyPct: HINT_PENALTY_PCT,
    hintMaxScore: Math.round(1000 * HINT_MULTIPLIER),
    emojis: guesses.map((g) => g.emoji),
    rounds,
    ...extra,
  };
}

export function getDailyState(playerIdRaw, playerNameRaw = "", requestedDate = null) {
  const dateKey =
    requestedDate && isValidDateKey(requestedDate) && requestedDate <= getTodayKey()
      ? requestedDate
      : getTodayKey();
  const { theme, events: deck } = getDailyBundle(dateKey);
  const pid = sanitizePlayerId(playerIdRaw);
  const session = pid ? loadDailySession(dateKey, pid) : null;

  if (session && playerNameRaw && String(playerNameRaw).trim()) {
    const nextName = sanitizePlayerName(playerNameRaw);
    if (session.playerName !== nextName) {
      stmtUpdateSessionName.run(nextName, dateKey, pid);
      session.playerName = nextName;
    }
  }

  const lb = getEraLeaderboard(dateKey);
  return {
    mode: "daily",
    dateKey,
    puzzleNumber: getPuzzleNumber(dateKey),
    theme,
    nextResetMs: getMsUntilNextDaily(),
    ...buildRunPayload(deck, session),
    leaderboard: lb.daily,
    allTime: lb.allTime,
    dailyStats: lb.dailyStats,
  };
}

export function revealDailyHint({ playerId, playerName, roundIdx, dateKey: reqDate }) {
  const pid = sanitizePlayerId(playerId);
  if (!pid) return { error: "Missing valid player ID." };
  const dateKey =
    reqDate && isValidDateKey(reqDate) && reqDate === getTodayKey()
      ? reqDate
      : getTodayKey();
  const { events: deck } = getDailyBundle(dateKey);
  const session = ensureDailySession(dateKey, pid, playerName);

  const expectedRound = session.guesses.length;
  if (expectedRound >= deck.length) {
    return { error: "Daily run already completed." };
  }
  if (roundIdx !== undefined && Number(roundIdx) !== expectedRound) {
    return { error: "Round out of sync.", state: getDailyState(pid, session.playerName, dateKey) };
  }

  stmtInsertHint.run(dateKey, pid, expectedRound, new Date().toISOString());
  const ev = deck[expectedRound];
  return {
    ok: true,
    roundIdx: expectedRound,
    hint: ev.hint || "",
    penaltyPct: HINT_PENALTY_PCT,
    maxScore: Math.round(1000 * HINT_MULTIPLIER),
    state: getDailyState(pid, session.playerName, dateKey),
  };
}

export function submitDailyGuess({ playerId, playerName, guessYear, roundIdx, dateKey: reqDate }) {
  const pid = sanitizePlayerId(playerId);
  if (!pid) return { error: "Missing valid player ID." };
  const dateKey =
    reqDate && isValidDateKey(reqDate) && reqDate === getTodayKey()
      ? reqDate
      : getTodayKey();
  const { events: deck } = getDailyBundle(dateKey);
  const session = ensureDailySession(dateKey, pid, playerName);

  if (session.guesses.length >= deck.length) {
    return {
      alreadyFinished: true,
      state: getDailyState(pid, session.playerName, dateKey),
    };
  }

  const expectedRound = session.guesses.length;
  if (roundIdx !== undefined && Number(roundIdx) !== expectedRound) {
    return {
      error: "Round out of sync.",
      state: getDailyState(pid, session.playerName, dateKey),
    };
  }

  const ev = deck[expectedRound];
  const usedHint = Boolean(session.hintsUsed?.[expectedRound]);
  const scored = scoreGuess(clampYear(guessYear), ev.year, usedHint);
  const guessRecord = {
    roundIdx: expectedRound,
    eventId: ev.id,
    ...scored,
  };

  const nextGuesses = [...session.guesses, guessRecord];
  const totalScore = nextGuesses.reduce((s, g) => s + g.score, 0);
  const totalDiff = nextGuesses.reduce((s, g) => s + g.diff, 0);
  const exactCount = nextGuesses.filter((g) => g.diff === 0 && !g.hintUsed).length;
  const justCompleted = nextGuesses.length >= deck.length && !session.completedAt;
  const completedAt = justCompleted ? new Date().toISOString() : null;

  runInTransaction(() => {
    stmtInsertGuess.run(
      dateKey,
      pid,
      expectedRound,
      ev.id,
      scored.guessYear,
      scored.trueYear,
      scored.diff,
      scored.tolerance,
      scored.rawScore,
      scored.score,
      usedHint ? 1 : 0,
      scored.hintPenalty,
      scored.tier,
      scored.emoji,
      scored.color
    );
    stmtUpdateSessionTotals.run(totalScore, totalDiff, exactCount, completedAt, dateKey, pid);
  });

  return {
    justCompleted,
    reveal: serializeRevealed(ev, expectedRound, guessRecord),
    state: getDailyState(pid, session.playerName, dateKey),
  };
}

// --- Practice Mode ---
export function startPracticeRun(playerIdRaw) {
  const runId = crypto.randomBytes(6).toString("hex");
  const { theme, events: deck } = createRandomBundle(true);
  const session = {
    runId,
    theme,
    playerId: sanitizePlayerId(playerIdRaw),
    deck,
    guesses: [],
    hintsUsed: {},
    createdAt: Date.now(),
  };

  if (practiceSessions.size >= MAX_PRACTICE_SESSIONS) {
    const oldestKey = practiceSessions.keys().next().value;
    if (oldestKey) practiceSessions.delete(oldestKey);
  }
  practiceSessions.set(runId, session);

  return {
    mode: "practice",
    runId,
    theme,
    ...buildRunPayload(deck, session),
  };
}

export function revealPracticeHint({ runId, roundIdx }) {
  const session = practiceSessions.get(String(runId || ""));
  if (!session) {
    return { error: "Practice session expired. Start a new practice run." };
  }
  const { deck, theme } = session;
  const expectedRound = session.guesses.length;
  if (expectedRound >= deck.length) {
    return { error: "Practice run already finished." };
  }
  if (roundIdx !== undefined && Number(roundIdx) !== expectedRound) {
    return { error: "Round out of sync." };
  }
  session.hintsUsed[expectedRound] = true;
  const ev = deck[expectedRound];
  return {
    ok: true,
    roundIdx: expectedRound,
    hint: ev.hint || "",
    penaltyPct: HINT_PENALTY_PCT,
    maxScore: Math.round(1000 * HINT_MULTIPLIER),
    state: {
      mode: "practice",
      runId,
      theme,
      ...buildRunPayload(deck, session),
    },
  };
}

export function submitPracticeGuess({ runId, guessYear, roundIdx }) {
  const session = practiceSessions.get(String(runId || ""));
  if (!session) {
    return { error: "Practice session expired. Start a new practice run." };
  }
  const { deck, theme } = session;
  if (session.guesses.length >= deck.length) {
    return {
      alreadyFinished: true,
      state: { mode: "practice", runId, theme, ...buildRunPayload(deck, session) },
    };
  }
  const expectedRound = session.guesses.length;
  if (roundIdx !== undefined && Number(roundIdx) !== expectedRound) {
    return {
      error: "Round out of sync.",
      state: { mode: "practice", runId, theme, ...buildRunPayload(deck, session) },
    };
  }

  const ev = deck[expectedRound];
  const usedHint = Boolean(session.hintsUsed?.[expectedRound]);
  const scored = scoreGuess(clampYear(guessYear), ev.year, usedHint);
  const guessRecord = {
    roundIdx: expectedRound,
    eventId: ev.id,
    ...scored,
  };
  session.guesses.push(guessRecord);

  return {
    reveal: serializeRevealed(ev, expectedRound, guessRecord),
    state: {
      mode: "practice",
      runId,
      theme,
      ...buildRunPayload(deck, session),
    },
  };
}

function splitEmojis(concatStr) {
  if (!concatStr) return [];
  return String(concatStr).split("|").filter(Boolean);
}

// --- Leaderboards (Humans Only, Indexed SQLite Queries) ---
export function getEraLeaderboard(dateKey = getTodayKey()) {
  const key = isValidDateKey(dateKey) ? dateKey : getTodayKey();
  const { theme } = getDailyBundle(key);

  const dailyRows = stmtDailyLeaderboard.all(key);
  const statsRow = stmtDailyStats.get(key);

  const daily = dailyRows.map((r) => ({
    playerId: r.player_id,
    name: r.player_name || "Time Traveler",
    avatarUrl: r.avatar_url || null,
    totalScore: r.total_score || 0,
    exactCount: r.exact_count || 0,
    hintsCount: Number(r.hints_count || 0),
    totalDiff: r.total_diff ?? 0,
    emojis: splitEmojis(r.emojis_concat),
    completedAt: r.completed_at,
  }));

  const dailyStats = {
    dateKey: key,
    puzzleNumber: getPuzzleNumber(key),
    theme,
    playersFinished: Number(statsRow?.players_finished || 0),
    avgScore: Number(statsRow?.avg_score || 0),
    highestScore: Number(statsRow?.highest_score || 0),
  };

  // All-time daily aggregation + streak calculation
  const allRows = stmtAllTimeCompleted.all();
  const byPlayer = new Map();
  for (const r of allRows) {
    let p = byPlayer.get(r.player_id);
    if (!p) {
      p = {
        playerId: r.player_id,
        name: r.player_name || "Time Traveler",
        avatarUrl: r.avatar_url || null,
        dailiesPlayed: 0,
        totalPoints: 0,
        bestScore: 0,
        totalExact: 0,
        days: [],
      };
      byPlayer.set(r.player_id, p);
    }
    p.name = r.player_name || p.name;
    if (r.avatar_url) p.avatarUrl = r.avatar_url;
    p.dailiesPlayed += 1;
    p.totalPoints += r.total_score || 0;
    if ((r.total_score || 0) > p.bestScore) p.bestScore = r.total_score || 0;
    p.totalExact += r.exact_count || 0;
    p.days.push(r.date_key);
  }

  const todayKey = getTodayKey();
  const yesterdayKey = shiftDateKey(todayKey, -1);

  const allTime = [...byPlayer.values()]
    .map((p) => {
      const uniqueDays = [...new Set(p.days)].sort();
      let bestStreak = 0;
      let run = 0;
      let prev = null;
      for (const dk of uniqueDays) {
        if (prev && shiftDateKey(prev, 1) === dk) {
          run += 1;
        } else {
          run = 1;
        }
        if (run > bestStreak) bestStreak = run;
        prev = dk;
      }

      let currentStreak = 0;
      const lastDay = uniqueDays[uniqueDays.length - 1];
      if (lastDay === todayKey || lastDay === yesterdayKey) {
        currentStreak = 1;
        for (let i = uniqueDays.length - 2; i >= 0; i--) {
          if (shiftDateKey(uniqueDays[i], 1) === uniqueDays[i + 1]) {
            currentStreak += 1;
          } else {
            break;
          }
        }
      }

      return {
        playerId: p.playerId,
        name: p.name,
        avatarUrl: p.avatarUrl || null,
        dailiesPlayed: p.dailiesPlayed,
        avgScore: Math.round(p.totalPoints / Math.max(1, p.dailiesPlayed)),
        bestScore: p.bestScore,
        totalExact: p.totalExact,
        currentStreak,
        bestStreak,
      };
    })
    .sort((a, b) => {
      if (b.bestScore !== a.bestScore) return b.bestScore - a.bestScore;
      if (b.avgScore !== a.avgScore) return b.avgScore - a.avgScore;
      return b.dailiesPlayed - a.dailiesPlayed;
    })
    .slice(0, 20);

  return {
    dateKey: key,
    puzzleNumber: getPuzzleNumber(key),
    theme,
    daily,
    allTime,
    dailyStats,
    catalogSize: ERA_EVENTS.length,
  };
}

export function getEventById(id) {
  return ERA_EVENT_MAP.get(id) || null;
}

export function updatePlayerName(playerIdRaw, playerNameRaw) {
  const pid = sanitizePlayerId(playerIdRaw);
  if (!pid) return { error: "Missing valid player ID." };
  const cleaned = String(playerNameRaw || "")
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, 20);
  if (!cleaned) return { error: "Please enter a display name." };

  const info = stmtUpdateAllPlayerNames.run(cleaned, pid, cleaned);
  return {
    ok: true,
    playerName: cleaned,
    updatedCount: Number(info.changes || 0),
    eraLeaderboard: getEraLeaderboard(),
  };
}

// --- Group Dashboard Analytics (MapTap-inspired) ---
function isValidMonthKey(m) {
  return typeof m === "string" && /^\d{4}-\d{2}$/.test(m);
}

function shiftMonthKey(monthKey, deltaMonths) {
  const [y, m] = monthKey.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + deltaMonths, 1));
  return d.toISOString().slice(0, 7);
}

function formatMonthLabel(monthKey) {
  const [y, m] = monthKey.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1, 15));
  return d.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}

function quantileSorted(sorted, q) {
  if (!sorted.length) return 0;
  if (sorted.length === 1) return sorted[0];
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  if (sorted[base + 1] !== undefined) {
    return sorted[base] + rest * (sorted[base + 1] - sorted[base]);
  }
  return sorted[base];
}

function buildSpreadFromRows(completedRows) {
  const byPlayer = new Map();
  for (const r of completedRows) {
    let p = byPlayer.get(r.player_id);
    if (!p) {
      p = {
        playerId: r.player_id,
        name: r.player_name || "Time Traveler",
        avatarUrl: r.avatar_url || null,
        points: [],
      };
      byPlayer.set(r.player_id, p);
    }
    p.name = r.player_name || p.name;
    if (r.avatar_url) p.avatarUrl = r.avatar_url;
    p.points.push({ dateKey: r.date_key, score: r.total_score || 0 });
  }

  const qualified = [];
  const underThreshold = [];

  for (const p of byPlayer.values()) {
    const scores = p.points.map((pt) => pt.score).sort((a, b) => a - b);
    const days = scores.length;
    const median = Math.round(quantileSorted(scores, 0.5));
    const best = scores[scores.length - 1] ?? 0;
    const avg = Math.round(scores.reduce((s, v) => s + v, 0) / Math.max(1, days));

    if (days < 4) {
      underThreshold.push({
        playerId: p.playerId,
        name: p.name,
        avatarUrl: p.avatarUrl,
        days,
        median,
        best,
        avg,
        points: p.points,
      });
      continue;
    }

    const q1 = Math.round(quantileSorted(scores, 0.25));
    const q3 = Math.round(quantileSorted(scores, 0.75));
    const iqr = Math.max(0, q3 - q1);
    const lowFence = q1 - 1.5 * iqr;
    const highFence = q3 + 1.5 * iqr;

    const inliers = scores.filter((v) => v >= lowFence && v <= highFence);
    const whiskerLow = inliers.length ? inliers[0] : scores[0];
    const whiskerHigh = inliers.length ? inliers[inliers.length - 1] : scores[scores.length - 1];

    const pointsWithFlags = p.points.map((pt) => ({
      ...pt,
      outlier: pt.score < lowFence || pt.score > highFence,
    }));

    qualified.push({
      playerId: p.playerId,
      name: p.name,
      avatarUrl: p.avatarUrl,
      days,
      q1,
      median,
      q3,
      iqr,
      best,
      avg,
      whiskerLow,
      whiskerHigh,
      points: pointsWithFlags,
    });
  }

  qualified.sort((a, b) => b.median - a.median || b.best - a.best);
  underThreshold.sort((a, b) => b.days - a.days || b.avg - a.avg);
  return { qualified, underThreshold };
}

export function getEraDashboard(requestedDate = null, requestedMonth = null) {
  const todayKey = getTodayKey();
  const dateKey =
    requestedDate && isValidDateKey(requestedDate) && requestedDate >= LAUNCH_DATE && requestedDate <= todayKey
      ? requestedDate
      : todayKey;

  const currentMonthKey = todayKey.slice(0, 7);
  const launchMonthKey = LAUNCH_DATE.slice(0, 7);
  const monthKey =
    requestedMonth && isValidMonthKey(requestedMonth) && requestedMonth >= launchMonthKey && requestedMonth <= currentMonthKey
      ? requestedMonth
      : dateKey.slice(0, 7);

  const { theme } = getDailyBundle(dateKey);

  // 1. Selected Day R1-R5 Grid & Today's Five
  const dayCompleted = stmtDayCompletedWithMeta.all(dateKey);
  const dayGuesses = stmtDayGuessesAll.all(dateKey);
  const guessByPlayer = new Map();
  for (const g of dayGuesses) {
    if (!guessByPlayer.has(g.player_id)) guessByPlayer.set(g.player_id, [null, null, null, null, null]);
    const arr = guessByPlayer.get(g.player_id);
    if (g.round_idx >= 0 && g.round_idx < ROUNDS_PER_RUN) {
      arr[g.round_idx] = {
        score: g.score,
        diff: g.diff,
        hintUsed: Boolean(g.hint_used),
        emoji: g.emoji,
        color: g.color,
      };
    }
  }

  const playedIds = new Set();
  const rows = dayCompleted.map((r) => {
    playedIds.add(r.player_id);
    return {
      playerId: r.player_id,
      name: r.player_name || "Time Traveler",
      avatarUrl: r.avatar_url || null,
      isSignedIn: Boolean(r.is_signed_in),
      played: true,
      rounds: guessByPlayer.get(r.player_id) || [null, null, null, null, null],
      totalScore: r.total_score || 0,
      exactCount: r.exact_count || 0,
      totalDiff: r.total_diff ?? 0,
      completedAt: r.completed_at,
    };
  });

  // Include signed-in group members who haven't played the selected day yet
  const signedInUsers = stmtAllSignedInUsers.all();
  for (const u of signedInUsers) {
    if (!playedIds.has(u.id)) {
      rows.push({
        playerId: u.id,
        name: u.display_name,
        avatarUrl: u.avatar_url || null,
        isSignedIn: true,
        played: false,
        rounds: [null, null, null, null, null],
        totalScore: null,
        exactCount: 0,
        totalDiff: null,
        completedAt: null,
      });
    }
  }

  const playedRows = rows.filter((r) => r.played);
  const groupTotal = playedRows.reduce((s, r) => s + r.totalScore, 0);
  const groupAvg = playedRows.length ? Math.round(groupTotal / playedRows.length) : 0;

  // Today's Five per-round stats (spoiler-free!)
  const roundSummary = [];
  for (let i = 0; i < ROUNDS_PER_RUN; i++) {
    const entries = playedRows
      .map((r) => ({ name: r.name, score: r.rounds[i]?.score }))
      .filter((e) => typeof e.score === "number");
    const avgScore = entries.length
      ? Math.round(entries.reduce((s, e) => s + e.score, 0) / entries.length)
      : 0;
    const bestScore = entries.length ? Math.max(...entries.map((e) => e.score)) : 0;
    const bestPlayers = entries.filter((e) => e.score === bestScore).map((e) => e.name);
    roundSummary.push({
      roundIdx: i,
      avgScore,
      bestScore,
      bestPlayers,
      count: entries.length,
    });
  }

  // Better Than Usual (compare selected day against each player's other completed days in trailing 30d)
  const windowStart = shiftDateKey(dateKey, -30);
  const trailing30 = stmtCompletedInDateRange.all(windowStart, dateKey);
  const baselineByPlayer = new Map();
  for (const r of trailing30) {
    if (r.date_key === dateKey) continue;
    let b = baselineByPlayer.get(r.player_id);
    if (!b) {
      b = { sum: 0, count: 0 };
      baselineByPlayer.set(r.player_id, b);
    }
    b.sum += r.total_score || 0;
    b.count += 1;
  }

  const betterPositive = [];
  let belowUsualCount = 0;
  for (const r of playedRows) {
    const base = baselineByPlayer.get(r.playerId);
    if (!base || base.count === 0) continue;
    const usual = Math.round(base.sum / base.count);
    const delta = r.totalScore - usual;
    if (delta > 0) {
      betterPositive.push({
        playerId: r.playerId,
        name: r.name,
        avatarUrl: r.avatarUrl,
        score: r.totalScore,
        usual,
        delta,
      });
    } else if (delta < 0) {
      belowUsualCount += 1;
    }
  }
  betterPositive.sort((a, b) => b.delta - a.delta);

  // 2. Monthly Standings (with 1st / 2nd / 3rd daily podium medals!)
  const monthStart = `${monthKey}-01`;
  const monthEnd = `${monthKey}-31`;
  const monthCompleted = stmtCompletedInDateRange.all(monthStart, monthEnd);

  // Group by date_key to award daily 1st/2nd/3rd placements
  const monthByDay = new Map();
  for (const r of monthCompleted) {
    if (!monthByDay.has(r.date_key)) monthByDay.set(r.date_key, []);
    monthByDay.get(r.date_key).push(r);
  }

  const standingsMap = new Map();
  for (const dayList of monthByDay.values()) {
    // Already ordered by total_score DESC, total_diff ASC, completed_at ASC
    dayList.forEach((r, idx) => {
      let p = standingsMap.get(r.player_id);
      if (!p) {
        p = {
          playerId: r.player_id,
          name: r.player_name || "Time Traveler",
          avatarUrl: r.avatar_url || null,
          totalScore: 0,
          games: 0,
          firsts: 0,
          seconds: 0,
          thirds: 0,
          exacts: 0,
        };
        standingsMap.set(r.player_id, p);
      }
      p.name = r.player_name || p.name;
      if (r.avatar_url) p.avatarUrl = r.avatar_url;
      p.totalScore += r.total_score || 0;
      p.games += 1;
      p.exacts += r.exact_count || 0;
      if (idx === 0) p.firsts += 1;
      else if (idx === 1) p.seconds += 1;
      else if (idx === 2) p.thirds += 1;
    });
  }

  const monthStandings = [...standingsMap.values()]
    .map((p) => ({
      ...p,
      avgScore: Math.round(p.totalScore / Math.max(1, p.games)),
    }))
    .sort((a, b) => b.totalScore - a.totalScore || b.avgScore - a.avgScore || b.firsts - a.firsts);

  const monthTotalScore = monthStandings.reduce((s, p) => s + p.totalScore, 0);
  const monthTotalGames = monthStandings.reduce((s, p) => s + p.games, 0);
  const monthTotalExacts = monthStandings.reduce((s, p) => s + p.exacts, 0);

  // Group streak: consecutive daily puzzle days (ending today or yesterday) where someone played
  const allDates = stmtDistinctCompletedDates.all().map((r) => r.date_key);
  let groupStreak = 0;
  if (allDates.length > 0) {
    const lastDate = allDates[allDates.length - 1];
    const yesterdayKey = shiftDateKey(todayKey, -1);
    if (lastDate === todayKey || lastDate === yesterdayKey) {
      groupStreak = 1;
      for (let i = allDates.length - 2; i >= 0; i--) {
        if (shiftDateKey(allDates[i], 1) === allDates[i + 1]) groupStreak += 1;
        else break;
      }
    }
  }

  // 3. Score Spread (both current month and all-time so boxplots work immediately across months!)
  const allCompletedRows = stmtAllTimeCompleted.all();
  const spreadMonth = buildSpreadFromRows(monthCompleted);
  const spreadAll = buildSpreadFromRows(allCompletedRows);

  // 4. Recent Group Activity (signed-in members)
  const activity = signedInUsers.slice(0, 10).map((u) => ({
    playerId: u.id,
    name: u.display_name,
    avatarUrl: u.avatar_url || null,
    joinedAt: u.created_at,
  }));

  const prevDateKey = dateKey > LAUNCH_DATE ? shiftDateKey(dateKey, -1) : null;
  const nextDateKey = dateKey < todayKey ? shiftDateKey(dateKey, 1) : null;
  const prevMonthKey = monthKey > launchMonthKey ? shiftMonthKey(monthKey, -1) : null;
  const nextMonthKey = monthKey < currentMonthKey ? shiftMonthKey(monthKey, 1) : null;

  return {
    todayKey,
    today: {
      dateKey,
      puzzleNumber: getPuzzleNumber(dateKey),
      theme,
      prevDateKey,
      nextDateKey,
      playedCount: playedRows.length,
      memberCount: Math.max(playedRows.length, signedInUsers.length),
      groupAvg,
      groupTotal,
      rows,
      roundSummary,
      betterThanUsual: {
        positive: betterPositive.slice(0, 6),
        belowCount: belowUsualCount,
      },
    },
    month: {
      monthKey,
      monthLabel: formatMonthLabel(monthKey),
      prevMonthKey,
      nextMonthKey,
      standings: monthStandings,
      totals: {
        totalScore: monthTotalScore,
        games: monthTotalGames,
        exacts: monthTotalExacts,
        avgScore: monthTotalGames ? Math.round(monthTotalScore / monthTotalGames) : 0,
        groupStreak,
      },
    },
    scoreSpread: {
      month: spreadMonth,
      allTime: spreadAll,
    },
    activity,
    catalogSize: ERA_EVENTS.length,
  };
}
