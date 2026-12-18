import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  ERA_EVENTS,
  ERA_EVENT_MAP,
  clampYear,
  formatYear,
  scoreGuess,
} from "./data/era-events.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, "..", "data");
const ERA_DAILY_FILE = path.join(DATA_DIR, "era-daily.json");

const ROUNDS_PER_RUN = 5;
const LAUNCH_UTC_DATE = "2026-12-18"; // Daily #1
const MAX_STORED_DAYS = 120;
const MAX_PRACTICE_SESSIONS = 250;

let store = {
  version: 1,
  dailySessions: {}, // dateKey -> { [playerId]: session }
};

// Ephemeral in-memory practice sessions (never pollute daily leaderboards)
const practiceSessions = new Map();

function loadStore() {
  try {
    if (!fs.existsSync(ERA_DAILY_FILE)) return;
    const raw = fs.readFileSync(ERA_DAILY_FILE, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && parsed.dailySessions) {
      store = {
        version: 1,
        dailySessions: parsed.dailySessions || {},
      };
    }
  } catch (err) {
    console.warn("[era-daily] Failed to load store:", err.message);
  }
}

function saveStore() {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    // Prune very old days if needed
    const keys = Object.keys(store.dailySessions).sort();
    if (keys.length > MAX_STORED_DAYS) {
      for (const oldKey of keys.slice(0, keys.length - MAX_STORED_DAYS)) {
        delete store.dailySessions[oldKey];
      }
    }
    const tmp = `${ERA_DAILY_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2), "utf8");
    fs.renameSync(tmp, ERA_DAILY_FILE);
  } catch (err) {
    console.warn("[era-daily] Failed to save store:", err.message);
  }
}

loadStore();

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

function shuffleWithRng(arr, rng) {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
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

/**
 * 5 balanced era buckets so every daily spans deep history through modern times.
 */
const ERA_BUCKETS = [
  (ev) => ev.year < 500, // Ancient & Classical
  (ev) => ev.year >= 500 && ev.year <= 1799, // Medieval & Early Modern
  (ev) => ev.year >= 1800 && ev.year <= 1919, // Long 19th Century
  (ev) => ev.year >= 1920 && ev.year <= 1979, // Mid-20th Century
  (ev) => ev.year >= 1980, // Contemporary
];

function pickDeckWithRng(rng, excludedIds = new Set()) {
  const usedIds = new Set();
  const usedCategories = new Set();
  const picked = [];

  for (const predicate of ERA_BUCKETS) {
    let candidates = ERA_EVENTS.filter(
      (ev) => predicate(ev) && !usedIds.has(ev.id) && !excludedIds.has(ev.id)
    );
    if (candidates.length === 0) {
      candidates = ERA_EVENTS.filter((ev) => predicate(ev) && !usedIds.has(ev.id));
    }
    if (candidates.length === 0) {
      candidates = ERA_EVENTS.filter((ev) => !usedIds.has(ev.id));
    }

    // Prefer fresh categories for thematic variety
    const freshCat = candidates.filter((ev) => !usedCategories.has(ev.category));
    const pool = freshCat.length > 0 ? freshCat : candidates;
    const chosen = pool[Math.floor(rng() * pool.length)];
    if (chosen) {
      picked.push(chosen);
      usedIds.add(chosen.id);
      usedCategories.add(chosen.category);
    }
  }

  return shuffleWithRng(picked, rng);
}

const dailyDeckCache = new Map();

export function getDailyDeck(dateKey = getTodayKey()) {
  const key = isValidDateKey(dateKey) ? dateKey : getTodayKey();
  if (dailyDeckCache.has(key)) return dailyDeckCache.get(key);

  // Exclude events used in the prior 7 days to keep daily runs fresh
  const recentIds = new Set();
  for (let d = 1; d <= 7; d++) {
    const prevKey = shiftDateKey(key, -d);
    const prevRng = mulberry32(hashStringToUint32(`era-daily-v1:${prevKey}`));
    const prevDeck = pickDeckWithRng(prevRng, new Set());
    for (const ev of prevDeck) recentIds.add(ev.id);
  }

  const rng = mulberry32(hashStringToUint32(`era-daily-v1:${key}`));
  const deck = pickDeckWithRng(rng, recentIds);
  dailyDeckCache.set(key, deck);
  return deck;
}

export function createRandomDeck(excludeToday = true) {
  const excluded = new Set();
  if (excludeToday) {
    for (const ev of getDailyDeck(getTodayKey())) {
      excluded.add(ev.id);
    }
  }
  const seed = crypto.randomBytes(4).readUInt32BE(0);
  const rng = mulberry32(seed);
  return pickDeckWithRng(rng, excluded);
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

function serializePromptOnly(ev, roundIdx) {
  return {
    roundIdx,
    id: ev.id,
    title: ev.title,
    clue: ev.clue,
    category: ev.category,
    location: ev.location,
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
    year: ev.year,
    displayYear: ev.displayYear || formatYear(ev.year),
    story: ev.story,
    sourceTitle: ev.sourceTitle,
    sourceUrl: ev.sourceUrl,
    revealed: true,
    guess: guessRecord,
  };
}

function buildRunPayload(deck, session, extra = {}) {
  const guesses = session?.guesses || [];
  const currentRound = guesses.length;
  const finished = currentRound >= deck.length;

  const rounds = deck.map((ev, idx) => {
    const g = guesses[idx];
    if (g) return serializeRevealed(ev, idx, g);
    if (idx === currentRound) return serializePromptOnly(ev, idx);
    return { roundIdx: idx, locked: true, revealed: false };
  });

  const totalScore = guesses.reduce((sum, g) => sum + (g.score || 0), 0);
  const totalDiff = guesses.reduce((sum, g) => sum + (g.diff || 0), 0);
  const exactCount = guesses.filter((g) => g.diff === 0).length;

  return {
    totalRounds: deck.length,
    status: finished ? "finished" : "playing",
    currentRound: finished ? deck.length : currentRound,
    totalScore,
    maxScore: deck.length * 1000,
    totalDiff,
    exactCount,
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
  const deck = getDailyDeck(dateKey);
  const pid = sanitizePlayerId(playerIdRaw);
  const dayBucket = store.dailySessions[dateKey] || {};
  const session = pid ? dayBucket[pid] || null : null;

  if (session && playerNameRaw && String(playerNameRaw).trim()) {
    const nextName = sanitizePlayerName(playerNameRaw);
    if (session.playerName !== nextName) {
      session.playerName = nextName;
      saveStore();
    }
  }

  const lb = getEraLeaderboard(dateKey);
  return {
    mode: "daily",
    dateKey,
    puzzleNumber: getPuzzleNumber(dateKey),
    nextResetMs: getMsUntilNextDaily(),
    ...buildRunPayload(deck, session),
    leaderboard: lb.daily,
    allTime: lb.allTime,
    dailyStats: lb.dailyStats,
  };
}

export function submitDailyGuess({ playerId, playerName, guessYear, roundIdx, dateKey: reqDate }) {
  const pid = sanitizePlayerId(playerId);
  if (!pid) {
    return { error: "Missing valid player ID." };
  }
  const dateKey =
    reqDate && isValidDateKey(reqDate) && reqDate === getTodayKey()
      ? reqDate
      : getTodayKey();
  const deck = getDailyDeck(dateKey);

  if (!store.dailySessions[dateKey]) {
    store.dailySessions[dateKey] = {};
  }
  let session = store.dailySessions[dateKey][pid];
  if (!session) {
    session = {
      playerId: pid,
      playerName: sanitizePlayerName(playerName),
      startedAt: new Date().toISOString(),
      completedAt: null,
      guesses: [],
      totalScore: 0,
      totalDiff: 0,
      exactCount: 0,
    };
    store.dailySessions[dateKey][pid] = session;
  } else if (playerName && String(playerName).trim()) {
    session.playerName = sanitizePlayerName(playerName);
  }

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
  const scored = scoreGuess(clampYear(guessYear), ev.year);
  const guessRecord = {
    roundIdx: expectedRound,
    eventId: ev.id,
    ...scored,
  };

  session.guesses.push(guessRecord);
  session.totalScore = session.guesses.reduce((s, g) => s + g.score, 0);
  session.totalDiff = session.guesses.reduce((s, g) => s + g.diff, 0);
  session.exactCount = session.guesses.filter((g) => g.diff === 0).length;

  let justCompleted = false;
  if (session.guesses.length >= deck.length && !session.completedAt) {
    session.completedAt = new Date().toISOString();
    justCompleted = true;
  }

  saveStore();

  return {
    justCompleted,
    reveal: serializeRevealed(ev, expectedRound, guessRecord),
    state: getDailyState(pid, session.playerName, dateKey),
  };
}

// --- Practice Mode ---
export function startPracticeRun(playerIdRaw) {
  const runId = crypto.randomBytes(6).toString("hex");
  const deck = createRandomDeck(true);
  const session = {
    runId,
    playerId: sanitizePlayerId(playerIdRaw),
    deck,
    guesses: [],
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
    ...buildRunPayload(deck, session),
  };
}

export function submitPracticeGuess({ runId, guessYear, roundIdx }) {
  const session = practiceSessions.get(String(runId || ""));
  if (!session) {
    return { error: "Practice session expired. Start a new practice run." };
  }
  const { deck } = session;
  if (session.guesses.length >= deck.length) {
    return {
      alreadyFinished: true,
      state: { mode: "practice", runId, ...buildRunPayload(deck, session) },
    };
  }
  const expectedRound = session.guesses.length;
  if (roundIdx !== undefined && Number(roundIdx) !== expectedRound) {
    return {
      error: "Round out of sync.",
      state: { mode: "practice", runId, ...buildRunPayload(deck, session) },
    };
  }

  const ev = deck[expectedRound];
  const scored = scoreGuess(clampYear(guessYear), ev.year);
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
      ...buildRunPayload(deck, session),
    },
  };
}

// --- Leaderboards (Humans Only) ---
export function getEraLeaderboard(dateKey = getTodayKey()) {
  const key = isValidDateKey(dateKey) ? dateKey : getTodayKey();
  const dayBucket = store.dailySessions[key] || {};

  const daily = Object.values(dayBucket)
    .filter((s) => s.completedAt && Array.isArray(s.guesses) && s.guesses.length >= ROUNDS_PER_RUN)
    .map((s) => ({
      playerId: s.playerId,
      name: s.playerName || "Time Traveler",
      totalScore: s.totalScore || 0,
      exactCount: s.exactCount || 0,
      totalDiff: s.totalDiff ?? 0,
      emojis: s.guesses.map((g) => g.emoji),
      completedAt: s.completedAt,
    }))
    .sort((a, b) => {
      if (b.totalScore !== a.totalScore) return b.totalScore - a.totalScore;
      if (a.totalDiff !== b.totalDiff) return a.totalDiff - b.totalDiff;
      return String(a.completedAt).localeCompare(String(b.completedAt));
    });

  const dailyStats = {
    dateKey: key,
    puzzleNumber: getPuzzleNumber(key),
    playersFinished: daily.length,
    avgScore:
      daily.length > 0
        ? Math.round(daily.reduce((s, r) => s + r.totalScore, 0) / daily.length)
        : 0,
    highestScore: daily.length > 0 ? daily[0].totalScore : 0,
  };

  // All-time daily aggregation
  const byPlayer = new Map();
  const sortedDays = Object.keys(store.dailySessions).sort();

  for (const dKey of sortedDays) {
    const bucket = store.dailySessions[dKey] || {};
    for (const s of Object.values(bucket)) {
      if (!s.completedAt || !Array.isArray(s.guesses) || s.guesses.length < ROUNDS_PER_RUN) {
        continue;
      }
      let p = byPlayer.get(s.playerId);
      if (!p) {
        p = {
          playerId: s.playerId,
          name: s.playerName || "Time Traveler",
          dailiesPlayed: 0,
          totalPoints: 0,
          bestScore: 0,
          totalExact: 0,
          days: [],
        };
        byPlayer.set(s.playerId, p);
      }
      p.name = s.playerName || p.name;
      p.dailiesPlayed += 1;
      p.totalPoints += s.totalScore || 0;
      if ((s.totalScore || 0) > p.bestScore) p.bestScore = s.totalScore || 0;
      p.totalExact += s.exactCount || 0;
      p.days.push(dKey);
    }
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
    daily: daily.slice(0, 30),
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

  let updatedCount = 0;
  for (const dayBucket of Object.values(store.dailySessions)) {
    const session = dayBucket?.[pid];
    if (session && session.playerName !== cleaned) {
      session.playerName = cleaned;
      updatedCount += 1;
    }
  }
  if (updatedCount > 0) {
    saveStore();
  }
  return {
    ok: true,
    playerName: cleaned,
    updatedCount,
    eraLeaderboard: getEraLeaderboard(),
  };
}
