import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { generateGuestName } from "../public/guest-name.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = path.join(__dirname, "..", "data");
export const DB_PATH = process.env.VIBE_ARCADE_DB || path.join(DATA_DIR, "vibe-arcade.db");

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

export const db = new DatabaseSync(DB_PATH);

// WAL mode for durability, concurrent reads, and low memory overhead
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  PRAGMA temp_store = FILE;
  PRAGMA cache_size = -2000;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 3000;

  CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS era_daily_sessions (
    date_key TEXT NOT NULL,
    player_id TEXT NOT NULL,
    player_name TEXT NOT NULL,
    started_at TEXT NOT NULL,
    completed_at TEXT,
    total_score INTEGER NOT NULL DEFAULT 0,
    total_diff INTEGER NOT NULL DEFAULT 0,
    exact_count INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (date_key, player_id)
  );

  CREATE INDEX IF NOT EXISTS idx_era_sessions_daily
    ON era_daily_sessions (date_key, completed_at, total_score DESC, total_diff ASC);

  CREATE INDEX IF NOT EXISTS idx_era_sessions_player
    ON era_daily_sessions (player_id, completed_at);

  CREATE TABLE IF NOT EXISTS era_daily_guesses (
    date_key TEXT NOT NULL,
    player_id TEXT NOT NULL,
    round_idx INTEGER NOT NULL,
    event_id TEXT NOT NULL,
    guess_year INTEGER NOT NULL,
    true_year INTEGER NOT NULL,
    diff INTEGER NOT NULL,
    tolerance REAL NOT NULL DEFAULT 0,
    raw_score INTEGER NOT NULL DEFAULT 0,
    score INTEGER NOT NULL,
    hint_used INTEGER NOT NULL DEFAULT 0,
    hint_penalty INTEGER NOT NULL DEFAULT 0,
    tier TEXT NOT NULL,
    emoji TEXT NOT NULL,
    color TEXT NOT NULL,
    PRIMARY KEY (date_key, player_id, round_idx)
  );

  CREATE TABLE IF NOT EXISTS era_daily_hints (
    date_key TEXT NOT NULL,
    player_id TEXT NOT NULL,
    round_idx INTEGER NOT NULL,
    revealed_at TEXT NOT NULL,
    PRIMARY KEY (date_key, player_id, round_idx)
  );

  -- Every Daily deck that has gone live: written once, never recomputed.
  CREATE TABLE IF NOT EXISTS era_daily_decks (
    date_key TEXT PRIMARY KEY,
    theme TEXT NOT NULL,
    event_ids TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  -- Off-leaderboard replays of past Dailies. Deliberately separate from era_daily_sessions
  -- so archive play can never touch leaderboards, medals, streaks or group stats.
  CREATE TABLE IF NOT EXISTS era_archive_runs (
    run_id TEXT PRIMARY KEY,
    date_key TEXT NOT NULL,
    player_id TEXT NOT NULL DEFAULT '',
    guesses_json TEXT NOT NULL DEFAULT '[]',
    hints_json TEXT NOT NULL DEFAULT '[]',
    total_score INTEGER NOT NULL DEFAULT 0,
    started_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    completed_at TEXT
  );

  CREATE INDEX IF NOT EXISTS idx_era_archive_player
    ON era_archive_runs (player_id, date_key, started_at);

  CREATE TABLE IF NOT EXISTS sprawl_matches (
    id TEXT PRIMARY KEY,
    finished_at TEXT NOT NULL,
    game_id TEXT NOT NULL,
    game_name TEXT NOT NULL,
    room_code TEXT NOT NULL,
    round INTEGER NOT NULL DEFAULT 1,
    duration_sec INTEGER NOT NULL,
    ai_difficulty TEXT NOT NULL,
    win_reason TEXT NOT NULL,
    win_tiebreak TEXT,
    winner_json TEXT,
    standings_json TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_sprawl_matches_game_time
    ON sprawl_matches (game_id, finished_at DESC);

  CREATE TABLE IF NOT EXISTS sprawl_players (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    color TEXT,
    games INTEGER NOT NULL DEFAULT 0,
    wins INTEGER NOT NULL DEFAULT 0,
    apex_wins INTEGER NOT NULL DEFAULT 0,
    best_score INTEGER NOT NULL DEFAULT 0,
    total_score INTEGER NOT NULL DEFAULT 0,
    citadels INTEGER NOT NULL DEFAULT 0,
    stars INTEGER NOT NULL DEFAULT 0,
    federations INTEGER NOT NULL DEFAULT 0,
    last_played_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    display_name TEXT NOT NULL,
    avatar_url TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS user_identities (
    provider TEXT NOT NULL,
    provider_sub TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    username TEXT,
    email TEXT,
    avatar_url TEXT,
    linked_at TEXT NOT NULL,
    PRIMARY KEY (provider, provider_sub)
  );

  CREATE INDEX IF NOT EXISTS idx_identities_user ON user_identities (user_id);

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions (user_id);
`);

export function getMeta(key) {
  const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(key);
  return row ? row.value : null;
}

export function setMeta(key, value) {
  db.prepare(
    "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
  ).run(key, String(value));
}

export function runInTransaction(fn) {
  db.exec("BEGIN");
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // ignore rollback failure
    }
    throw err;
  }
}

// --- One-Time Automatic Migration from Legacy JSON Files ---
function migrateLegacyEraJson() {
  if (getMeta("migrated_era_daily_json") === "1") return;
  const legacyPath = path.join(DATA_DIR, "era-daily.json");
  if (!fs.existsSync(legacyPath)) {
    setMeta("migrated_era_daily_json", "1");
    return;
  }

  try {
    const raw = fs.readFileSync(legacyPath, "utf8");
    const parsed = JSON.parse(raw);
    const sessions = parsed?.dailySessions || {};

    const insertSession = db.prepare(`
      INSERT OR IGNORE INTO era_daily_sessions
        (date_key, player_id, player_name, started_at, completed_at, total_score, total_diff, exact_count)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertGuess = db.prepare(`
      INSERT OR IGNORE INTO era_daily_guesses
        (date_key, player_id, round_idx, event_id, guess_year, true_year, diff, tolerance, raw_score, score, hint_used, hint_penalty, tier, emoji, color)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertHint = db.prepare(`
      INSERT OR IGNORE INTO era_daily_hints (date_key, player_id, round_idx, revealed_at)
      VALUES (?, ?, ?, ?)
    `);

    let migratedCount = 0;
    runInTransaction(() => {
      for (const [dateKey, dayBucket] of Object.entries(sessions)) {
        if (!dayBucket || typeof dayBucket !== "object") continue;
        for (const s of Object.values(dayBucket)) {
          if (!s || !s.playerId) continue;
          insertSession.run(
            dateKey,
            s.playerId,
            s.playerName || generateGuestName(s.playerId),
            s.startedAt || new Date().toISOString(),
            s.completedAt || null,
            s.totalScore || 0,
            s.totalDiff || 0,
            s.exactCount || 0
          );
          if (Array.isArray(s.guesses)) {
            for (const g of s.guesses) {
              insertGuess.run(
                dateKey,
                s.playerId,
                g.roundIdx ?? 0,
                g.eventId || "",
                g.guessYear ?? 0,
                g.trueYear ?? 0,
                g.diff ?? 0,
                g.tolerance ?? 0,
                g.rawScore ?? g.score ?? 0,
                g.score ?? 0,
                g.hintUsed ? 1 : 0,
                g.hintPenalty ?? 0,
                g.tier || "Close",
                g.emoji || "🟨",
                g.color || "#fbbf24"
              );
            }
          }
          if (s.hintsUsed && typeof s.hintsUsed === "object") {
            for (const [rIdx, used] of Object.entries(s.hintsUsed)) {
              if (used) {
                insertHint.run(dateKey, s.playerId, Number(rIdx), s.startedAt || new Date().toISOString());
              }
            }
          }
          migratedCount += 1;
        }
      }
      setMeta("migrated_era_daily_json", "1");
    });
    if (migratedCount > 0) {
      console.log(`[db] Migrated ${migratedCount} Era daily session(s) from era-daily.json into SQLite.`);
    }
  } catch (err) {
    console.warn("[db] Failed migrating era-daily.json:", err.message);
  }
}

function migrateLegacyHistoryJson() {
  if (getMeta("migrated_history_json") === "1") return;
  const legacyPath = path.join(DATA_DIR, "history.json");
  if (!fs.existsSync(legacyPath)) {
    setMeta("migrated_history_json", "1");
    return;
  }

  try {
    const raw = fs.readFileSync(legacyPath, "utf8");
    const parsed = JSON.parse(raw);
    const matches = Array.isArray(parsed?.matches) ? parsed.matches : [];
    const players = parsed?.players && typeof parsed.players === "object" ? parsed.players : {};

    const insertMatch = db.prepare(`
      INSERT OR IGNORE INTO sprawl_matches
        (id, finished_at, game_id, game_name, room_code, round, duration_sec, ai_difficulty, win_reason, win_tiebreak, winner_json, standings_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertPlayer = db.prepare(`
      INSERT OR IGNORE INTO sprawl_players
        (id, name, color, games, wins, apex_wins, best_score, total_score, citadels, stars, federations, last_played_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    let mCount = 0;
    runInTransaction(() => {
      for (const m of matches) {
        if (!m || !m.id) continue;
        insertMatch.run(
          m.id,
          m.finishedAt || new Date().toISOString(),
          m.gameId || "sprawl",
          m.gameName || "Sprawl",
          m.roomCode || "MAIN",
          m.round || 1,
          m.durationSec || 1,
          m.aiDifficulty || "normal",
          m.winReason || "score",
          m.winTiebreak || null,
          m.winner ? JSON.stringify(m.winner) : null,
          JSON.stringify(m.standings || [])
        );
        mCount += 1;
      }
      for (const p of Object.values(players)) {
        if (!p || !p.id || p.isBot) continue;
        insertPlayer.run(
          p.id,
          p.name || "Player",
          p.color || "#60a5fa",
          p.games || 0,
          p.wins || 0,
          p.apexWins || 0,
          p.bestScore || 0,
          p.totalScore || 0,
          p.citadels || 0,
          p.stars || 0,
          p.federations || 0,
          p.lastPlayedAt || new Date().toISOString()
        );
      }
      setMeta("migrated_history_json", "1");
    });
    if (mCount > 0) {
      console.log(`[db] Migrated ${mCount} Sprawl match(es) from history.json into SQLite.`);
    }
  } catch (err) {
    console.warn("[db] Failed migrating history.json:", err.message);
  }
}

migrateLegacyEraJson();
migrateLegacyHistoryJson();

/**
 * Merges all Era daily sessions/guesses/hints and Sprawl player stats from a
 * legacy/guest player_id into a canonical user_id.
 * On same-day Era conflicts, keeps completed over incomplete, or higher score.
 */
export function mergePlayerIntoUser(sourcePlayerId, targetUserId, targetDisplayName) {
  if (!sourcePlayerId || !targetUserId || sourcePlayerId === targetUserId) {
    return { eraMerged: 0, eraDroppedDupes: 0, sprawlMerged: false };
  }

  let eraMerged = 0;
  let eraDroppedDupes = 0;
  let sprawlMerged = false;

  runInTransaction(() => {
    const srcSessions = db
      .prepare("SELECT * FROM era_daily_sessions WHERE player_id = ?")
      .all(sourcePlayerId);

    for (const src of srcSessions) {
      const dst = db
        .prepare("SELECT * FROM era_daily_sessions WHERE date_key = ? AND player_id = ?")
        .get(src.date_key, targetUserId);

      if (!dst) {
        // Move cleanly to targetUserId
        db.prepare(
          "UPDATE era_daily_sessions SET player_id = ?, player_name = ? WHERE date_key = ? AND player_id = ?"
        ).run(targetUserId, targetDisplayName, src.date_key, sourcePlayerId);
        db.prepare(
          "UPDATE era_daily_guesses SET player_id = ? WHERE date_key = ? AND player_id = ?"
        ).run(targetUserId, src.date_key, sourcePlayerId);
        db.prepare(
          "UPDATE OR IGNORE era_daily_hints SET player_id = ? WHERE date_key = ? AND player_id = ?"
        ).run(targetUserId, src.date_key, sourcePlayerId);
        db.prepare(
          "DELETE FROM era_daily_hints WHERE date_key = ? AND player_id = ?"
        ).run(src.date_key, sourcePlayerId);
        eraMerged += 1;
      } else {
        // Conflict on same date_key: decide whether src should replace dst
        const srcDone = Boolean(src.completed_at);
        const dstDone = Boolean(dst.completed_at);
        const srcBetter =
          (srcDone && !dstDone) ||
          (srcDone === dstDone &&
            (src.total_score > dst.total_score ||
              (src.total_score === dst.total_score && src.total_diff < dst.total_diff)));

        if (srcBetter) {
          db.prepare("DELETE FROM era_daily_sessions WHERE date_key = ? AND player_id = ?").run(
            src.date_key,
            targetUserId
          );
          db.prepare("DELETE FROM era_daily_guesses WHERE date_key = ? AND player_id = ?").run(
            src.date_key,
            targetUserId
          );
          db.prepare("DELETE FROM era_daily_hints WHERE date_key = ? AND player_id = ?").run(
            src.date_key,
            targetUserId
          );
          db.prepare(
            "UPDATE era_daily_sessions SET player_id = ?, player_name = ? WHERE date_key = ? AND player_id = ?"
          ).run(targetUserId, targetDisplayName, src.date_key, sourcePlayerId);
          db.prepare(
            "UPDATE era_daily_guesses SET player_id = ? WHERE date_key = ? AND player_id = ?"
          ).run(targetUserId, src.date_key, sourcePlayerId);
          db.prepare(
            "UPDATE era_daily_hints SET player_id = ? WHERE date_key = ? AND player_id = ?"
          ).run(targetUserId, src.date_key, sourcePlayerId);
          eraMerged += 1;
        } else {
          // Keep existing dst, drop duplicate src
          db.prepare("DELETE FROM era_daily_sessions WHERE date_key = ? AND player_id = ?").run(
            src.date_key,
            sourcePlayerId
          );
          db.prepare("DELETE FROM era_daily_guesses WHERE date_key = ? AND player_id = ?").run(
            src.date_key,
            sourcePlayerId
          );
          db.prepare("DELETE FROM era_daily_hints WHERE date_key = ? AND player_id = ?").run(
            src.date_key,
            sourcePlayerId
          );
        }
        eraDroppedDupes += 1;
      }
    }

    // Archive runs are off-leaderboard, so they simply follow the player.
    db.prepare("UPDATE era_archive_runs SET player_id = ? WHERE player_id = ?").run(
      targetUserId,
      sourcePlayerId
    );

    // Merge Sprawl player stats if present
    const srcSprawl = db.prepare("SELECT * FROM sprawl_players WHERE id = ?").get(sourcePlayerId);
    if (srcSprawl) {
      const dstSprawl = db.prepare("SELECT * FROM sprawl_players WHERE id = ?").get(targetUserId);
      if (!dstSprawl) {
        db.prepare("UPDATE sprawl_players SET id = ?, name = ? WHERE id = ?").run(
          targetUserId,
          targetDisplayName,
          sourcePlayerId
        );
      } else {
        db.prepare(`
          UPDATE sprawl_players SET
            name = ?,
            games = games + ?,
            wins = wins + ?,
            apex_wins = apex_wins + ?,
            best_score = MAX(best_score, ?),
            total_score = total_score + ?,
            citadels = citadels + ?,
            stars = stars + ?,
            federations = federations + ?,
            last_played_at = MAX(last_played_at, ?)
          WHERE id = ?
        `).run(
          targetDisplayName,
          srcSprawl.games,
          srcSprawl.wins,
          srcSprawl.apex_wins,
          srcSprawl.best_score,
          srcSprawl.total_score,
          srcSprawl.citadels,
          srcSprawl.stars,
          srcSprawl.federations,
          srcSprawl.last_played_at,
          targetUserId
        );
        db.prepare("DELETE FROM sprawl_players WHERE id = ?").run(sourcePlayerId);
      }
      sprawlMerged = true;
    }
  });

  return { eraMerged, eraDroppedDupes, sprawlMerged };
}
