import crypto from "node:crypto";
import { db, runInTransaction } from "./db.js";
import { generateGuestName } from "../public/guest-name.js";
import {
  ERA_EVENTS,
  ERA_EVENT_MAP,
  DAILY_THEMES,
  DIFFICULTY_LABELS,
  HINT_PENALTY_PCT,
  HINT_MULTIPLIER,
  MIN_PLAYS_FOR_DIFFICULTY,
  blendDifficultyScore,
  clampYear,
  formatYear,
  formatYearRange,
  scoreGuess,
} from "./data/era-events.js";

const ROUNDS_PER_RUN = 5;
// Target difficultyScore for each round (1 = easiest household anchor -> 100 = deepest cut).
// A soft preference only: the scheduler never repeats a recent event just to hit a target.
const ROUND_DIFFICULTY_TARGETS = [12, 28, 50, 70, 88];
const LAUNCH_DATE = "2026-12-18"; // Daily #1
const DAILY_TIME_ZONE = "America/New_York";
const DAILY_RESET_HOUR = 5; // 5:00 AM Eastern Time (handles EST/EDT automatically)
const MAX_PRACTICE_SESSIONS = 150;
const MAX_GROUP_GUESSES = 30;
const ARCHIVE_RUN_RETENTION_DAYS = 30; // unfinished or anonymous archive runs only

// --- Daily scheduling ---
const TOPIC_GAP_DAYS = 7; // e.g. the two Rosetta Stone events stay at least this far apart
const THEME_WINDOW = 4; // each theme returns after (number of themes - 3) days at the earliest
// Once a theme runs out of unseen events, the oldest ones are used. For a better difficulty ramp we
// may also consider a few slightly newer ones, provided they've rested this long.
const LRU_SLACK = 3;
const LRU_SLACK_MIN_REST_DAYS = 21;
// Practice never serves anything scheduled for today or the next PRACTICE_RESERVED_DAYS.
const PRACTICE_RESERVED_DAYS = 14;
// Upcoming decks are previewed before they are persisted, so a deck may only depend on data that
// can no longer change by then: plays from days before the whole preview window.
const DIFFICULTY_LAG_DAYS = PRACTICE_RESERVED_DAYS + 1;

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
    (SELECT GROUP_CONCAT(g.diff, '|') FROM era_daily_guesses g
     WHERE g.date_key = s.date_key AND g.player_id = s.player_id) AS diffs_concat,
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

const stmtGetDeck = db.prepare(`SELECT * FROM era_daily_decks WHERE date_key = ?`);

const stmtAllDecks = db.prepare(`SELECT * FROM era_daily_decks ORDER BY date_key ASC`);

const stmtInsertDeck = db.prepare(`
  INSERT OR IGNORE INTO era_daily_decks (date_key, theme, event_ids, created_at) VALUES (?, ?, ?, ?)
`);

const stmtPlayedEventsForDate = db.prepare(`
  SELECT round_idx, event_id FROM era_daily_guesses
  WHERE date_key = ?
  GROUP BY round_idx, event_id
  ORDER BY round_idx ASC, COUNT(*) DESC
`);

const stmtEventPlayStats = db.prepare(`
  SELECT event_id, COUNT(*) AS plays, AVG(score) AS avg_score
  FROM era_daily_guesses
  WHERE date_key <= ?
  GROUP BY event_id
  HAVING COUNT(*) >= ${MIN_PLAYS_FOR_DIFFICULTY}
`);

const stmtGroupGuesses = db.prepare(`
  SELECT
    g.player_id,
    COALESCE(u.display_name, s.player_name) AS player_name,
    u.avatar_url AS avatar_url,
    g.guess_year,
    g.diff,
    g.score,
    g.hint_used,
    g.emoji
  FROM era_daily_guesses g
  JOIN era_daily_sessions s ON s.date_key = g.date_key AND s.player_id = g.player_id
  LEFT JOIN users u ON u.id = g.player_id
  WHERE g.date_key = ? AND g.round_idx = ? AND g.event_id = ? AND g.player_id != ?
  ORDER BY g.score DESC, g.diff ASC, g.player_id ASC
  LIMIT ${MAX_GROUP_GUESSES}
`);

const stmtPlayerCompleted = db.prepare(`
  SELECT date_key, total_score FROM era_daily_sessions
  WHERE player_id = ? AND completed_at IS NOT NULL
  ORDER BY date_key ASC
`);

const stmtInsertArchiveRun = db.prepare(`
  INSERT INTO era_archive_runs (run_id, date_key, player_id, started_at, updated_at)
  VALUES (?, ?, ?, ?, ?)
`);

const stmtGetArchiveRun = db.prepare(`SELECT * FROM era_archive_runs WHERE run_id = ?`);

const stmtArchiveRunsForPlayer = db.prepare(`
  SELECT * FROM era_archive_runs WHERE player_id = ? ORDER BY started_at ASC, rowid ASC
`);

const stmtLatestArchiveRun = db.prepare(`
  SELECT * FROM era_archive_runs
  WHERE player_id = ? AND date_key = ?
  ORDER BY started_at DESC, rowid DESC LIMIT 1
`);

const stmtSaveArchiveRun = db.prepare(`
  UPDATE era_archive_runs
  SET guesses_json = ?, hints_json = ?, total_score = ?, updated_at = ?, completed_at = ?
  WHERE run_id = ?
`);

const stmtPruneArchiveRuns = db.prepare(`
  DELETE FROM era_archive_runs
  WHERE updated_at < ? AND (completed_at IS NULL OR player_id = '')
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
  if (typeof dateKey !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return false;
  // Reject impossible dates such as 2027-02-30, which would never have a deck
  const d = new Date(`${dateKey}T00:00:00Z`);
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === dateKey;
}

/** A Daily that has gone live: launch day through today. */
function isPlayedDate(dateKey) {
  return isValidDateKey(dateKey) && dateKey >= LAUNCH_DATE && dateKey <= getTodayKey();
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

// Days already played live before decks were persisted (Daily #1–#6). Frozen so existing scores stay exact.
const FROZEN_PAST_BUNDLES = {
  "2026-12-18": { theme: "Signals & Machines", ids: ["mod-36", "con-27", "anc-15", "con-11", "mod-12"] },
  "2026-12-19": { theme: "Sea, Ice & Voyages", ids: ["ico-06", "ico-05", "con-35", "anc-04", "con-14"] },
  "2026-12-20": { theme: "Sky & Cosmos", ids: ["con-15", "mod-07", "con-40", "mod-40", "anc-21"] },
  "2026-12-21": { theme: "Paper, Ink & Stories", ids: ["ico-11", "ico-12", "anc-05", "mod-33", "anc-23"] },
  "2026-12-22": { theme: "Art, Sound & Spectacle", ids: ["ico-27", "con-07", "mod-09", "anc-08", "anc-20"] },
  "2026-12-23": { theme: "Monuments & Architecture", ids: ["ico-25", "mod-14", "con-23", "anc-02", "anc-03"] },
};
const THEME_CYCLE_START = "2026-12-23";

function eventsFromIds(ids) {
  return ids.map((id) => ERA_EVENT_MAP.get(id)).filter(Boolean);
}

const themeCycles = [];

/**
 * Every cycle visits each theme once. After the first, each slot is drawn from the few themes that
 * have waited longest, so a theme never comes back right after a cycle boundary.
 */
function getThemeCycle(cycle) {
  while (themeCycles.length <= cycle) {
    const rng = mulberry32(hashStringToUint32(`era-theme-cycle-v4:${themeCycles.length}`));
    const prev = themeCycles[themeCycles.length - 1];
    let order = [...DAILY_THEMES];
    if (prev) {
      const waiting = [...prev];
      order = DAILY_THEMES.map(() => {
        const idx = Math.floor(rng() * Math.min(THEME_WINDOW, waiting.length));
        return waiting.splice(idx, 1)[0];
      });
    } else {
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
    }
    themeCycles.push(order);
  }
  return themeCycles[cycle];
}

function pickThemeForDate(dateKey) {
  const dayIdx = Math.max(0, getPuzzleNumber(dateKey) - getPuzzleNumber(THEME_CYCLE_START));
  return getThemeCycle(Math.floor(dayIdx / DAILY_THEMES.length))[dayIdx % DAILY_THEMES.length];
}

/** Calibrated difficulty blended with how players really scored on or before `throughDateKey`. */
export function getEffectiveDifficulties(throughDateKey = getTodayKey()) {
  const stats = new Map(stmtEventPlayStats.all(throughDateKey).map((r) => [r.event_id, r]));
  return new Map(
    ERA_EVENTS.map((ev) => {
      const st = stats.get(ev.id);
      return [ev.id, blendDifficultyScore(ev.difficultyScore, st?.plays, st?.avg_score)];
    })
  );
}

/**
 * Picks events for one deck. `tiers` is an ordered list of candidate pools; an earlier tier is
 * always used up before a later one is touched, which is how freshness beats difficulty.
 * Inside a tier, difficulty ramp and historical spread are soft preferences: we build several
 * randomised decks and keep the best. No two events in a deck ever share a topicGroup.
 */
function pickEvents({ rng, tiers, difficultyOf, pinned = [], attempts = 40, noise = 0.6 }) {
  let best = null;
  let bestTotal = -Infinity;

  for (let attempt = 0; attempt < attempts; attempt++) {
    const picked = [...pinned];
    const usedIds = new Set(pinned.map((ev) => ev.id));
    const usedTopics = new Set(pinned.map((ev) => ev.topicGroup).filter(Boolean));
    const usedBuckets = new Set(pinned.map((ev) => getEraBucketIndex(ev.year)));
    const targets = [...ROUND_DIFFICULTY_TARGETS];
    for (const ev of pinned) {
      const gaps = targets.map((t) => Math.abs(t - difficultyOf(ev)));
      targets.splice(gaps.indexOf(Math.min(...gaps)), 1);
    }
    let total = 0;

    for (const tier of tiers) {
      while (targets.length > 0) {
        const target = targets[Math.floor(rng() * targets.length)];
        let pick = null;
        let pickValue = -Infinity;
        for (const ev of tier) {
          if (usedIds.has(ev.id) || (ev.topicGroup && usedTopics.has(ev.topicGroup))) continue;
          let value = -Math.abs(difficultyOf(ev) - target) / 14;
          if (!usedBuckets.has(getEraBucketIndex(ev.year))) value += 0.8;
          // Save events that also belong to other themes so those themes stay fresh too
          value -= 0.6 * (ev.themes.length - 1);
          const noisy = value + rng() * noise;
          if (noisy > pickValue) {
            pickValue = noisy;
            pick = { ev, value };
          }
        }
        if (!pick) break;
        picked.push(pick.ev);
        usedIds.add(pick.ev.id);
        if (pick.ev.topicGroup) usedTopics.add(pick.ev.topicGroup);
        usedBuckets.add(getEraBucketIndex(pick.ev.year));
        targets.splice(targets.indexOf(target), 1);
        total += pick.value;
      }
    }

    const complete = picked.length >= ROUNDS_PER_RUN;
    if (!complete) total -= 1000;
    if (total > bestTotal) {
      best = picked;
      bestTotal = total;
    }
  }

  return best;
}

// --- Schedule history: which events and topics were used, and when ---
function createHistory() {
  return { eventLastUsed: new Map(), topicLastUsed: new Map() };
}

function recordDeck(history, dateKey, events) {
  for (const ev of events) {
    history.eventLastUsed.set(ev.id, dateKey);
    if (ev.topicGroup) history.topicLastUsed.set(ev.topicGroup, dateKey);
  }
}

/**
 * Plans the deck for a date from everything scheduled before it: strictly on theme, events never
 * used in a Daily first, then the least recently used.
 */
function planBundle(dateKey, history, { theme = pickThemeForDate(dateKey), pinned = [] } = {}) {
  const difficulties = getEffectiveDifficulties(shiftDateKey(dateKey, -DIFFICULTY_LAG_DAYS));
  const difficultyOf = (ev) => difficulties.get(ev.id);
  const rng = mulberry32(hashStringToUint32(`era-daily-v5:${dateKey}`));
  const topicCutoff = shiftDateKey(dateKey, -TOPIC_GAP_DAYS);
  const topicIsRecent = (ev) =>
    Boolean(ev.topicGroup) && (history.topicLastUsed.get(ev.topicGroup) || "") > topicCutoff;

  const pinnedIds = new Set(pinned.map((ev) => ev.id));
  const pool = ERA_EVENTS.filter((ev) => ev.themes.includes(theme) && !pinnedIds.has(ev.id));
  const available = pool.filter((ev) => !topicIsRecent(ev));
  const neverUsed = available.filter((ev) => !history.eventLastUsed.has(ev.id));
  const used = available
    .filter((ev) => history.eventLastUsed.has(ev.id))
    .sort(
      (a, b) =>
        history.eventLastUsed.get(a.id).localeCompare(history.eventLastUsed.get(b.id)) ||
        a.id.localeCompare(b.id)
    );

  const needed = Math.max(0, ROUNDS_PER_RUN - pinned.length - neverUsed.length);
  const restedCutoff = shiftDateKey(dateKey, -LRU_SLACK_MIN_REST_DAYS);
  const slack = used
    .slice(needed, needed + LRU_SLACK)
    .filter((ev) => history.eventLastUsed.get(ev.id) <= restedCutoff).length;
  const oldest = used.slice(0, needed + slack);
  const rest = used.slice(needed + slack).map((ev) => [ev]); // strict LRU order
  const tiers = [neverUsed, oldest, ...rest, pool];

  const picked = pickEvents({ rng, tiers, difficultyOf, pinned });
  const events = [...picked].sort((a, b) => difficultyOf(a) - difficultyOf(b));
  return { theme, events };
}

/**
 * A date can have been played before its deck was persisted (the previous scheduler computed decks
 * on the fly). Recorded guesses say exactly which event was in each round, so honour them.
 */
function recoverPlayedBundle(dateKey, history) {
  const byRound = new Map();
  const seen = new Set();
  for (const row of stmtPlayedEventsForDate.all(dateKey)) {
    const ev = ERA_EVENT_MAP.get(row.event_id);
    if (!ev || byRound.has(row.round_idx) || seen.has(ev.id)) continue;
    if (row.round_idx < 0 || row.round_idx >= ROUNDS_PER_RUN) continue;
    byRound.set(row.round_idx, ev);
    seen.add(ev.id);
  }
  if (byRound.size === 0) return null;

  const pinned = [...byRound.values()];
  const scheduled = pickThemeForDate(dateKey);
  const themes = [scheduled, ...DAILY_THEMES];
  const theme = themes.find((t) => pinned.every((ev) => ev.themes.includes(t))) || scheduled;
  const planned = planBundle(dateKey, history, { theme, pinned });
  const fillers = planned.events.filter((ev) => !seen.has(ev.id));
  const events = ROUND_DIFFICULTY_TARGETS.map((_, idx) => byRound.get(idx) || fillers.shift());
  return { theme, events: events.filter(Boolean) };
}

function bundleFromRow(row) {
  return row ? { theme: row.theme, events: eventsFromIds(JSON.parse(row.event_ids)) } : null;
}

/** Persists any missing decks from launch through `dateKey`, in order, and returns the history. */
function ensureDecksThrough(dateKey) {
  const rows = new Map(stmtAllDecks.all().map((r) => [r.date_key, r]));
  const history = createHistory();
  for (let day = LAUNCH_DATE; day <= dateKey; day = shiftDateKey(day, 1)) {
    let bundle = bundleFromRow(rows.get(day));
    if (!bundle) {
      const frozen = FROZEN_PAST_BUNDLES[day];
      const planned = frozen
        ? { theme: frozen.theme, events: eventsFromIds(frozen.ids) }
        : recoverPlayedBundle(day, history) || planBundle(day, history);
      stmtInsertDeck.run(
        day,
        planned.theme,
        JSON.stringify(planned.events.map((ev) => ev.id)),
        new Date().toISOString()
      );
      bundle = bundleFromRow(stmtGetDeck.get(day)); // whoever wrote first wins
    }
    recordDeck(history, day, bundle.events);
  }
  return history;
}

let previewCache = null;

/** Decks after today, planned but not persisted (used to keep Practice spoiler-free). */
function previewBundle(dateKey) {
  const todayKey = getTodayKey();
  if (previewCache?.todayKey !== todayKey) {
    previewCache = { todayKey, lastKey: todayKey, history: ensureDecksThrough(todayKey), bundles: new Map() };
  }
  while (previewCache.lastKey < dateKey) {
    const day = shiftDateKey(previewCache.lastKey, 1);
    const bundle = planBundle(day, previewCache.history);
    recordDeck(previewCache.history, day, bundle.events);
    previewCache.bundles.set(day, bundle);
    previewCache.lastKey = day;
  }
  return previewCache.bundles.get(dateKey);
}

/**
 * The deck for a date. Live dates are persisted once in era_daily_decks and never recomputed.
 * Future dates return an unpersisted preview, so never expose one to clients.
 */
export function getDailyBundle(dateKey = getTodayKey()) {
  let key = isValidDateKey(dateKey) ? dateKey : getTodayKey();
  if (key < LAUNCH_DATE) key = LAUNCH_DATE;

  const frozen = FROZEN_PAST_BUNDLES[key];
  if (frozen) return { theme: frozen.theme, events: eventsFromIds(frozen.ids) };

  const stored = bundleFromRow(stmtGetDeck.get(key));
  if (stored) return stored;
  if (key > getTodayKey()) return previewBundle(key);

  ensureDecksThrough(key);
  return bundleFromRow(stmtGetDeck.get(key));
}

export function getDailyDeck(dateKey = getTodayKey()) {
  return getDailyBundle(dateKey).events;
}

// --- Practice decks (never spoil today's or an upcoming Daily) ---
const PRACTICE_MIN_THEME_POOL = 7;
const PRACTICE_MIN_THEMES = 3;
const PRACTICE_MAX_REVIEW_EARLY = 3;

function getReservedIds(days) {
  const todayKey = getTodayKey();
  const reserved = new Set();
  for (let d = 0; d <= days; d++) {
    for (const ev of getDailyBundle(shiftDateKey(todayKey, d)).events) reserved.add(ev.id);
  }
  return reserved;
}

function themesWithAtLeast(events, count) {
  return DAILY_THEMES.filter((theme) => {
    const distinctTopics = new Set(
      events.filter((ev) => ev.themes.includes(theme)).map((ev) => ev.topicGroup || ev.id)
    );
    return distinctTopics.size >= count;
  });
}

export function createRandomBundle() {
  const rng = mulberry32(crypto.randomBytes(4).readUInt32BE(0));
  const todayKey = getTodayKey();
  ensureDecksThrough(todayKey);
  const debutedIds = new Set();
  for (const row of stmtAllDecks.all()) {
    if (row.date_key < todayKey) for (const id of JSON.parse(row.event_ids)) debutedIds.add(id);
  }

  const reserved = getReservedIds(PRACTICE_RESERVED_DAYS);
  const debuted = ERA_EVENTS.filter((ev) => debutedIds.has(ev.id) && !reserved.has(ev.id));

  // Preferred: a pure review mode, once enough events have debuted in a past Daily
  let themes = themesWithAtLeast(debuted, PRACTICE_MIN_THEME_POOL);
  let candidates = debuted;
  const reviewOnly = themes.length >= PRACTICE_MIN_THEMES;

  if (!reviewOnly) {
    // Early on: also allow unseen events that aren't coming up soon in Daily
    for (const days of [PRACTICE_RESERVED_DAYS, 7, 3, 1]) {
      const soon = getReservedIds(days);
      candidates = ERA_EVENTS.filter((ev) => !soon.has(ev.id));
      themes = themesWithAtLeast(candidates, ROUNDS_PER_RUN);
      if (themes.length >= PRACTICE_MIN_THEMES) break;
    }
  }

  const theme = themes[Math.floor(rng() * themes.length)];
  const pool = candidates.filter((ev) => ev.themes.includes(theme));
  let tiers = [pool];
  if (!reviewOnly) {
    const review = pool
      .filter((ev) => debutedIds.has(ev.id))
      .map((ev) => ({ ev, r: rng() }))
      .sort((a, b) => a.r - b.r)
      .slice(0, PRACTICE_MAX_REVIEW_EARLY)
      .map((x) => x.ev);
    tiers = [review, pool];
  }

  const picked = pickEvents({
    rng,
    tiers,
    difficultyOf: (ev) => ev.difficultyScore,
    attempts: 3,
    noise: 3,
  });
  const events = [...picked].sort((a, b) => a.difficultyScore - b.difficultyScore);
  return { theme, events };
}

export function createRandomDeck() {
  return createRandomBundle().events;
}

function sanitizePlayerName(raw, playerId = null) {
  const cleaned = String(raw || "")
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, 20);
  return cleaned || generateGuestName(playerId);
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
    stmtInsertSession.run(dateKey, pid, sanitizePlayerName(playerName, pid), new Date().toISOString());
  } else if (playerName && String(playerName).trim()) {
    const nextName = sanitizePlayerName(playerName, pid);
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

function serializeRevealed(ev, roundIdx, guessRecord, groupGuesses = null) {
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
    approx: ev.approx,
    yearRange: ev.yearRange,
    yearRangeLabel: formatYearRange(ev.yearRange),
    story: ev.story,
    hint: ev.hint || null,
    hintUsed: Boolean(guessRecord?.hintUsed),
    sourceTitle: ev.sourceTitle,
    sourceUrl: ev.sourceUrl,
    revealed: true,
    guess: guessRecord,
    ...(groupGuesses ? { groupGuesses } : {}),
  };
}

/**
 * How everyone else who played that Daily live guessed a round. Only ever attach this to a round
 * the requesting player has already locked in.
 */
function loadGroupGuesses(dateKey, roundIdx, eventId, playerId) {
  return stmtGroupGuesses.all(dateKey, roundIdx, eventId, playerId || "").map((r) => ({
    playerId: r.player_id,
    name: r.player_name || generateGuestName(r.player_id),
    avatarUrl: r.avatar_url || null,
    guessYear: r.guess_year,
    diff: r.diff,
    score: r.score,
    hintUsed: Boolean(r.hint_used),
    emoji: r.emoji,
  }));
}

function scoreCurrentRound(deck, session, guessYear) {
  const roundIdx = session.guesses.length;
  const ev = deck[roundIdx];
  const usedHint = Boolean(session.hintsUsed?.[roundIdx]);
  const scored = scoreGuess(clampYear(guessYear), ev.year, usedHint, ev.yearRange);
  return { ev, guessRecord: { roundIdx, eventId: ev.id, ...scored } };
}

/** `groupDateKey` (Daily and Archive only) attaches that day's group guesses to revealed rounds. */
function buildRunPayload(deck, session, { groupDateKey = null } = {}) {
  const guesses = session?.guesses || [];
  const hintsUsed = session?.hintsUsed || {};
  const currentRound = guesses.length;
  const finished = currentRound >= deck.length;

  const rounds = deck.map((ev, idx) => {
    const g = guesses[idx];
    if (g) {
      const recordedEv = (g.eventId && ERA_EVENT_MAP.get(g.eventId)) || ev;
      const group = groupDateKey
        ? loadGroupGuesses(groupDateKey, idx, recordedEv.id, session.playerId)
        : null;
      return serializeRevealed(recordedEv, idx, g, group);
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
  };
}

export function getDailyState(playerIdRaw, playerNameRaw = "", requestedDate = null) {
  const dateKey = isPlayedDate(requestedDate) ? requestedDate : getTodayKey();
  const { theme, events: deck } = getDailyBundle(dateKey);
  const pid = sanitizePlayerId(playerIdRaw);
  const session = pid ? loadDailySession(dateKey, pid) : null;

  if (session && playerNameRaw && String(playerNameRaw).trim()) {
    const nextName = sanitizePlayerName(playerNameRaw, pid);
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
    ...buildRunPayload(deck, session, { groupDateKey: dateKey }),
    playerStreak: getPlayerStreak(pid),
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

  const { ev, guessRecord } = scoreCurrentRound(deck, session, guessYear);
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
      guessRecord.guessYear,
      guessRecord.trueYear,
      guessRecord.diff,
      guessRecord.tolerance,
      guessRecord.rawScore,
      guessRecord.score,
      guessRecord.hintUsed ? 1 : 0,
      guessRecord.hintPenalty,
      guessRecord.tier,
      guessRecord.emoji,
      guessRecord.color
    );
    stmtUpdateSessionTotals.run(totalScore, totalDiff, exactCount, completedAt, dateKey, pid);
  });

  const state = getDailyState(pid, session.playerName, dateKey);
  return {
    justCompleted,
    playerStreak: state.playerStreak,
    reveal: serializeRevealed(
      ev,
      expectedRound,
      guessRecord,
      loadGroupGuesses(dateKey, expectedRound, ev.id, pid)
    ),
    state,
  };
}

// --- Practice Mode ---
export function startPracticeRun(playerIdRaw) {
  const runId = crypto.randomBytes(6).toString("hex");
  const { theme, events: deck } = createRandomBundle();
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

/** Current state of an in-memory Practice run, so a page reload can pick it back up. */
export function getPracticeRun(runId) {
  const session = practiceSessions.get(String(runId || ""));
  if (!session) return { error: "Practice session expired. Start a new practice run." };
  return {
    mode: "practice",
    runId: session.runId,
    theme: session.theme,
    ...buildRunPayload(session.deck, session),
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

  const { ev, guessRecord } = scoreCurrentRound(deck, session, guessYear);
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

// --- Daily Archive (past Dailies, off-leaderboard; stored in era_archive_runs only) ---
function isArchiveDate(dateKey) {
  return isPlayedDate(dateKey) && dateKey < getTodayKey();
}

function archiveSessionFromRow(row) {
  if (!row) return null;
  return {
    runId: row.run_id,
    dateKey: row.date_key,
    playerId: row.player_id,
    guesses: JSON.parse(row.guesses_json),
    hintsUsed: Object.fromEntries(JSON.parse(row.hints_json).map((idx) => [idx, true])),
    completedAt: row.completed_at,
  };
}

function saveArchiveSession(session) {
  const hints = Object.keys(session.hintsUsed).map(Number);
  const totalScore = session.guesses.reduce((sum, g) => sum + g.score, 0);
  stmtSaveArchiveRun.run(
    JSON.stringify(session.guesses),
    JSON.stringify(hints),
    totalScore,
    new Date().toISOString(),
    session.completedAt,
    session.runId
  );
}

function buildArchiveState(session) {
  const { theme, events: deck } = getDailyBundle(session.dateKey);
  return {
    mode: "archive",
    runId: session.runId,
    dateKey: session.dateKey,
    puzzleNumber: getPuzzleNumber(session.dateKey),
    theme,
    ...buildRunPayload(deck, session, { groupDateKey: session.dateKey }),
    dailyStats: getDailyStats(session.dateKey, theme),
  };
}

/** Every past Daily (newest first) with how this player did live and in the archive. */
export function getEraArchive(playerIdRaw) {
  const pid = sanitizePlayerId(playerIdRaw);
  const todayKey = getTodayKey();
  ensureDecksThrough(todayKey);
  const live = new Map(pid ? stmtPlayerCompleted.all(pid).map((r) => [r.date_key, r.total_score]) : []);
  const archived = new Map(pid ? stmtArchiveRunsForPlayer.all(pid).map((r) => [r.date_key, r]) : []);

  const puzzles = stmtAllDecks
    .all()
    .filter((row) => isArchiveDate(row.date_key))
    .reverse()
    .map((row) => {
      const run = archived.get(row.date_key);
      return {
        dateKey: row.date_key,
        puzzleNumber: getPuzzleNumber(row.date_key),
        theme: row.theme,
        eventCount: JSON.parse(row.event_ids).length,
        playedLive: live.has(row.date_key),
        liveScore: live.get(row.date_key) ?? null,
        archiveStatus: run ? (run.completed_at ? "finished" : "playing") : null,
        archiveScore: run?.completed_at ? run.total_score : null,
        archiveRunId: run?.run_id || null,
      };
    });
  return { todayKey, launchDate: LAUNCH_DATE, puzzles };
}

/** Starts (or resumes) an archive run. Pass restart: true to replay from the first round. */
export function startArchiveRun({ playerId, dateKey, restart = false }) {
  if (!isArchiveDate(dateKey)) {
    return { error: "Pick a past Daily to play from the archive." };
  }
  const pid = sanitizePlayerId(playerId);
  const existing = pid && !restart ? stmtLatestArchiveRun.get(pid, dateKey) : null;
  if (existing) return buildArchiveState(archiveSessionFromRow(existing));

  const now = new Date();
  stmtPruneArchiveRuns.run(
    new Date(now.getTime() - ARCHIVE_RUN_RETENTION_DAYS * 86400000).toISOString()
  );
  const runId = crypto.randomBytes(12).toString("hex");
  stmtInsertArchiveRun.run(runId, dateKey, pid || "", now.toISOString(), now.toISOString());
  return buildArchiveState(archiveSessionFromRow(stmtGetArchiveRun.get(runId)));
}

const ARCHIVE_EXPIRED = "Archive run not found. Start it again from the archive.";

export function getArchiveRun(runId) {
  const session = archiveSessionFromRow(stmtGetArchiveRun.get(String(runId || "")));
  return session ? buildArchiveState(session) : { error: ARCHIVE_EXPIRED };
}

export function revealArchiveHint({ runId, roundIdx }) {
  const session = archiveSessionFromRow(stmtGetArchiveRun.get(String(runId || "")));
  if (!session) return { error: ARCHIVE_EXPIRED };
  const deck = getDailyDeck(session.dateKey);
  const expectedRound = session.guesses.length;
  if (expectedRound >= deck.length) return { error: "Archive run already finished." };
  if (roundIdx !== undefined && Number(roundIdx) !== expectedRound) {
    return { error: "Round out of sync.", state: buildArchiveState(session) };
  }
  session.hintsUsed[expectedRound] = true;
  saveArchiveSession(session);
  return {
    ok: true,
    roundIdx: expectedRound,
    hint: deck[expectedRound].hint || "",
    penaltyPct: HINT_PENALTY_PCT,
    maxScore: Math.round(1000 * HINT_MULTIPLIER),
    state: buildArchiveState(session),
  };
}

export function submitArchiveGuess({ runId, guessYear, roundIdx }) {
  const session = archiveSessionFromRow(stmtGetArchiveRun.get(String(runId || "")));
  if (!session) return { error: ARCHIVE_EXPIRED };
  const deck = getDailyDeck(session.dateKey);
  const expectedRound = session.guesses.length;
  if (expectedRound >= deck.length) {
    return { alreadyFinished: true, state: buildArchiveState(session) };
  }
  if (roundIdx !== undefined && Number(roundIdx) !== expectedRound) {
    return { error: "Round out of sync.", state: buildArchiveState(session) };
  }

  const { ev, guessRecord } = scoreCurrentRound(deck, session, guessYear);
  session.guesses.push(guessRecord);
  if (session.guesses.length >= deck.length) session.completedAt = new Date().toISOString();
  saveArchiveSession(session);

  return {
    reveal: serializeRevealed(
      ev,
      expectedRound,
      guessRecord,
      loadGroupGuesses(session.dateKey, expectedRound, ev.id, session.playerId)
    ),
    state: buildArchiveState(session),
  };
}

function medianOf(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

function splitEmojis(concatStr) {
  if (!concatStr) return [];
  return String(concatStr).split("|").filter(Boolean);
}

/** Consecutive completed Dailies ending today or yesterday. `days` must be sorted and unique. */
function countActiveStreak(days) {
  const todayKey = getTodayKey();
  const lastDay = days[days.length - 1];
  if (lastDay !== todayKey && lastDay !== shiftDateKey(todayKey, -1)) return 0;
  let streak = 1;
  for (let i = days.length - 2; i >= 0 && shiftDateKey(days[i], 1) === days[i + 1]; i--) streak += 1;
  return streak;
}

function getPlayerStreak(pid) {
  return pid ? countActiveStreak(stmtPlayerCompleted.all(pid).map((r) => r.date_key)) : 0;
}

function getDailyStats(dateKey, theme) {
  const row = stmtDailyStats.get(dateKey);
  return {
    dateKey,
    puzzleNumber: getPuzzleNumber(dateKey),
    theme,
    playersFinished: Number(row?.players_finished || 0),
    avgScore: Number(row?.avg_score || 0),
    highestScore: Number(row?.highest_score || 0),
  };
}

// --- Leaderboards (Humans Only, Indexed SQLite Queries) ---
export function getEraLeaderboard(dateKey = getTodayKey()) {
  const key = isPlayedDate(dateKey) ? dateKey : getTodayKey();
  const { theme } = getDailyBundle(key);

  const dailyRows = stmtDailyLeaderboard.all(key);

  const daily = dailyRows.map((r) => ({
    playerId: r.player_id,
    name: r.player_name || generateGuestName(r.player_id),
    avatarUrl: r.avatar_url || null,
    totalScore: r.total_score || 0,
    exactCount: r.exact_count || 0,
    hintsCount: Number(r.hints_count || 0),
    totalDiff: r.total_diff ?? 0,
    medianDiff: medianOf(String(r.diffs_concat || "").split("|").filter(Boolean).map(Number)),
    emojis: splitEmojis(r.emojis_concat),
    completedAt: r.completed_at,
  }));

  const dailyStats = getDailyStats(key, theme);

  // All-time daily aggregation + streak calculation
  const allRows = stmtAllTimeCompleted.all();
  const byPlayer = new Map();
  for (const r of allRows) {
    let p = byPlayer.get(r.player_id);
    if (!p) {
      p = {
        playerId: r.player_id,
        name: r.player_name || generateGuestName(r.player_id),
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

      const currentStreak = countActiveStreak(uniqueDays);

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
        name: r.player_name || generateGuestName(r.player_id),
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
  const dateKey = isPlayedDate(requestedDate) ? requestedDate : todayKey;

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
      name: r.player_name || generateGuestName(r.player_id),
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
          name: r.player_name || generateGuestName(r.player_id),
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
  const groupStreak = countActiveStreak(allDates);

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
    // Distinct players with at least one completed Daily, so the UI can simplify for tiny groups
    activePlayerCount: {
      month: standingsMap.size,
      allTime: new Set(allCompletedRows.map((r) => r.player_id)).size,
    },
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
