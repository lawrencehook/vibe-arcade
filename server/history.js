import crypto from "node:crypto";
import { db, runInTransaction } from "./db.js";

const stmtInsertMatch = db.prepare(`
  INSERT INTO sprawl_matches
    (id, finished_at, game_id, game_name, room_code, round, duration_sec, ai_difficulty, win_reason, win_tiebreak, winner_json, standings_json)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

const stmtUpsertPlayer = db.prepare(`
  INSERT INTO sprawl_players
    (id, name, color, games, wins, apex_wins, best_score, total_score, citadels, stars, federations, last_played_at)
  VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(id) DO UPDATE SET
    name = excluded.name,
    color = excluded.color,
    games = sprawl_players.games + 1,
    wins = sprawl_players.wins + excluded.wins,
    apex_wins = sprawl_players.apex_wins + excluded.apex_wins,
    best_score = MAX(sprawl_players.best_score, excluded.best_score),
    total_score = sprawl_players.total_score + excluded.total_score,
    citadels = sprawl_players.citadels + excluded.citadels,
    stars = sprawl_players.stars + excluded.stars,
    federations = sprawl_players.federations + excluded.federations,
    last_played_at = excluded.last_played_at
`);

const stmtSelectMatchesAll = db.prepare(`
  SELECT * FROM sprawl_matches ORDER BY finished_at DESC LIMIT 15
`);

const stmtSelectMatchesByGame = db.prepare(`
  SELECT * FROM sprawl_matches WHERE game_id = ? ORDER BY finished_at DESC LIMIT 15
`);

const stmtTotalsAll = db.prepare(`
  SELECT
    COUNT(*) AS matches,
    SUM(CASE WHEN winner_json IS NOT NULL AND json_extract(winner_json, '$.isBot') = 0 THEN 1 ELSE 0 END) AS human_wins,
    SUM(CASE WHEN winner_json IS NOT NULL AND json_extract(winner_json, '$.isBot') = 0 AND ai_difficulty = 'apex' THEN 1 ELSE 0 END) AS apex_human_wins
  FROM sprawl_matches
`);

const stmtTotalsByGame = db.prepare(`
  SELECT
    COUNT(*) AS matches,
    SUM(CASE WHEN winner_json IS NOT NULL AND json_extract(winner_json, '$.isBot') = 0 THEN 1 ELSE 0 END) AS human_wins,
    SUM(CASE WHEN winner_json IS NOT NULL AND json_extract(winner_json, '$.isBot') = 0 AND ai_difficulty = 'apex' THEN 1 ELSE 0 END) AS apex_human_wins
  FROM sprawl_matches
  WHERE game_id = ?
`);

const stmtLeaderboard = db.prepare(`
  SELECT
    p.id, COALESCE(u.display_name, p.name) AS name, u.avatar_url, p.color, p.games, p.wins, p.apex_wins, p.best_score, p.total_score, p.citadels, p.stars, p.federations, p.last_played_at
  FROM sprawl_players p
  LEFT JOIN users u ON u.id = p.id
  ORDER BY p.wins DESC, p.best_score DESC, (CAST(p.total_score AS REAL) / MAX(1, p.games)) DESC
  LIMIT 25
`);

export function recordMatch(entry) {
  if (!entry || !Array.isArray(entry.standings) || entry.standings.length === 0) return null;

  // Only persist matches where at least one human participated (placed tiles or scored)
  const activeHumans = entry.standings.filter((s) => !s.isBot && (s.tiles > 0 || s.score > 0));
  if (activeHumans.length === 0) return null;

  const match = {
    id: crypto.randomUUID().slice(0, 8),
    finishedAt: entry.finishedAt || new Date().toISOString(),
    gameId: entry.gameId || "sprawl",
    gameName: entry.gameName || "Sprawl",
    roomCode: entry.roomCode || "MAIN",
    round: entry.round || 1,
    durationSec: Math.max(1, Math.round(entry.durationSec || 0)),
    aiDifficulty: entry.aiDifficulty || "normal",
    winReason: entry.winReason || "score",
    winTiebreak: entry.winTiebreak || null,
    winner: entry.winner
      ? {
          id: entry.winner.id,
          name: entry.winner.name,
          color: entry.winner.color,
          score: entry.winner.score,
          isBot: Boolean(entry.winner.isBot),
        }
      : null,
    standings: entry.standings.slice(0, 8).map((s) => ({
      id: s.id,
      name: s.name,
      color: s.color,
      isBot: Boolean(s.isBot),
      score: s.score || 0,
      citadels: s.citadels || 0,
      tradeLinks: s.tradeLinks || 0,
      stars: s.stars || 0,
      federations: s.federations || 0,
      overheats: s.overheats || 0,
    })),
  };

  runInTransaction(() => {
    stmtInsertMatch.run(
      match.id,
      match.finishedAt,
      match.gameId,
      match.gameName,
      match.roomCode,
      match.round,
      match.durationSec,
      match.aiDifficulty,
      match.winReason,
      match.winTiebreak,
      match.winner ? JSON.stringify(match.winner) : null,
      JSON.stringify(match.standings)
    );

    for (const s of entry.standings) {
      // Only track human players on the all-time leaderboard (skip bots and zero-tile idle spectators)
      if (s.isBot || (s.tiles === 0 && s.score === 0)) continue;
      const isWin = match.winner?.id === s.id ? 1 : 0;
      const isApexWin = isWin && match.aiDifficulty === "apex" ? 1 : 0;
      stmtUpsertPlayer.run(
        s.id,
        s.name || "Player",
        s.color || "#60a5fa",
        isWin,
        isApexWin,
        s.score || 0,
        s.score || 0,
        s.citadels || 0,
        s.stars || 0,
        s.federations || 0,
        match.finishedAt
      );
    }
  });

  return match;
}

function hydrateMatchRow(row) {
  return {
    id: row.id,
    finishedAt: row.finished_at,
    gameId: row.game_id,
    gameName: row.game_name,
    roomCode: row.room_code,
    round: row.round,
    durationSec: row.duration_sec,
    aiDifficulty: row.ai_difficulty,
    winReason: row.win_reason,
    winTiebreak: row.win_tiebreak || null,
    winner: row.winner_json ? JSON.parse(row.winner_json) : null,
    standings: row.standings_json ? JSON.parse(row.standings_json) : [],
  };
}

export function getHistorySummary(gameId = null) {
  const totRow = gameId ? stmtTotalsByGame.get(gameId) : stmtTotalsAll.get();
  const matchRows = gameId
    ? stmtSelectMatchesByGame.all(gameId)
    : stmtSelectMatchesAll.all();
  const playerRows = stmtLeaderboard.all();

  const leaderboard = playerRows.map((p) => ({
    id: p.id,
    name: p.name,
    avatarUrl: p.avatar_url || null,
    color: p.color,
    isBot: false,
    games: p.games,
    wins: p.wins,
    apexWins: p.apex_wins,
    bestScore: p.best_score,
    totalScore: p.total_score,
    citadels: p.citadels,
    stars: p.stars,
    federations: p.federations,
    lastPlayedAt: p.last_played_at,
    avgScore: p.games > 0 ? Math.round(p.total_score / p.games) : 0,
    winRate: p.games > 0 ? Math.round((p.wins / p.games) * 100) : 0,
  }));

  return {
    totals: {
      matches: Number(totRow?.matches || 0),
      humanWins: Number(totRow?.human_wins || 0),
      apexHumanWins: Number(totRow?.apex_human_wins || 0),
    },
    leaderboard,
    recentMatches: matchRows.map(hydrateMatchRow),
  };
}

export function _resetHistoryForTest() {
  db.exec("DELETE FROM sprawl_matches; DELETE FROM sprawl_players;");
}
