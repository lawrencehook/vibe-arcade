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
const LAUNCH_UTC_DATE = "2026-12-18"; // Daily #1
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

export function getTodayKey(now = new Date()) {
  return now.toISOString().slice(0, 10);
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
  const start = Date.parse(`${LAUNCH_UTC_DATE}T00:00:00Z`);
  const cur = Date.parse(`${dateKey}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(cur)) return 1;
  const diffDays = Math.floor((cur - start) / 86400000);
  return Math.max(1, diffDays + 1);
}

export function getMsUntilNextDaily(now = new Date()) {
  const tomorrow = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate() + 1,
    0,
    0,
    0
  );
  return Math.max(1000, tomorrow - now.getTime());
}

function getEraBucketIndex(year) {
  if (year < 500) return 0;
  if (year <= 1799) return 1;
  if (year <= 1919) return 2;
  if (year <= 1979) return 3;
  return 4;
}

function pickThemeForDate(dateKey) {
  const pNum = getPuzzleNumber(dateKey);
  const cycle = Math.floor((pNum - 1) / DAILY_THEMES.length);
  const idxInCycle = (pNum - 1) % DAILY_THEMES.length;
  const rng = mulberry32(hashStringToUint32(`era-theme-cycle-v2:${cycle}`));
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
  const usedCategories = new Set();
  const picked = [];

  for (const win of DIFFICULTY_WINDOWS) {
    const basePool = ERA_EVENTS.filter((ev) => !usedIds.has(ev.id));
    const inWindow = (ev) => ev.difficultyScore >= win.min && ev.difficultyScore <= win.max;
    const inWide = (ev) => ev.difficultyScore >= win.min - 10 && ev.difficultyScore <= win.max + 10;

    const tiers = [
      basePool.filter((ev) => ev.themes.includes(theme) && inWindow(ev) && !excludedIds.has(ev.id)),
      basePool.filter((ev) => ev.themes.includes(theme) && inWindow(ev)),
      basePool.filter((ev) => ev.themes.includes(theme) && inWide(ev) && !excludedIds.has(ev.id)),
      basePool.filter((ev) => inWindow(ev) && !excludedIds.has(ev.id)),
      basePool.filter((ev) => inWindow(ev)),
      basePool,
    ];

    const pool = tiers.find((t) => t.length > 0) || basePool;

    let best = null;
    let bestScore = -Infinity;
    for (const ev of pool) {
      const bucket = getEraBucketIndex(ev.year);
      const distPenalty = Math.abs(ev.difficultyScore - win.target) / 18;
      let s = rng() * 0.9 - distPenalty;
      if (!usedBuckets.has(bucket)) s += 1.8;
      if (!usedCategories.has(ev.category)) s += 0.9;
      if (ev.themes.includes(theme)) s += 1.4;
      if (s > bestScore) {
        bestScore = s;
        best = ev;
      }
    }

    if (best) {
      picked.push(best);
      usedIds.add(best.id);
      usedBuckets.add(getEraBucketIndex(best.year));
      usedCategories.add(best.category);
    }
  }

  picked.sort((a, b) => a.difficultyScore - b.difficultyScore);
  return picked;
}

const dailyDeckCache = new Map();

export function getDailyBundle(dateKey = getTodayKey(), depth = 0) {
  const key = isValidDateKey(dateKey) ? dateKey : getTodayKey();
  if (dailyDeckCache.has(key)) return dailyDeckCache.get(key);

  const theme = pickThemeForDate(key);

  const recentIds = new Set();
  if (depth < 4) {
    for (let d = 1; d <= 4; d++) {
      const prevKey = shiftDateKey(key, -d);
      const prevBundle = getDailyBundle(prevKey, depth + 1);
      for (const ev of prevBundle.events) recentIds.add(ev.id);
    }
  }

  const rng = mulberry32(hashStringToUint32(`era-daily-v3:${key}`));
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
    if (g) return serializeRevealed(ev, idx, g);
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
