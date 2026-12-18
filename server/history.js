import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, "..", "data");
const HISTORY_FILE = path.join(DATA_DIR, "history.json");
const MAX_MATCHES = 60;

function emptyStore() {
  return { version: 1, players: {}, matches: [] };
}

function loadStore() {
  try {
    if (!fs.existsSync(HISTORY_FILE)) return emptyStore();
    const parsed = JSON.parse(fs.readFileSync(HISTORY_FILE, "utf8"));
    return {
      version: 1,
      players: parsed?.players && typeof parsed.players === "object" ? parsed.players : {},
      matches: Array.isArray(parsed?.matches) ? parsed.matches : [],
    };
  } catch {
    return emptyStore();
  }
}

let store = loadStore();

function saveStore() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = `${HISTORY_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2), "utf8");
    fs.renameSync(tmp, HISTORY_FILE);
  } catch (err) {
    console.error("Failed to save match history:", err.message);
  }
}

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

  store.matches.unshift(match);
  if (store.matches.length > MAX_MATCHES) {
    store.matches.length = MAX_MATCHES;
  }

  for (const s of entry.standings) {
    // Only track human players on the all-time leaderboard (skip bots and zero-tile idle spectators)
    if (s.isBot || (s.tiles === 0 && s.score === 0)) continue;
    const prev = store.players[s.id] || {
      id: s.id,
      name: s.name,
      color: s.color,
      isBot: Boolean(s.isBot),
      games: 0,
      wins: 0,
      apexWins: 0,
      bestScore: 0,
      totalScore: 0,
      citadels: 0,
      stars: 0,
      federations: 0,
      lastPlayedAt: match.finishedAt,
    };
    const isWin = match.winner?.id === s.id;
    prev.name = s.name || prev.name;
    prev.color = s.color || prev.color;
    prev.isBot = Boolean(s.isBot);
    prev.games += 1;
    if (isWin) {
      prev.wins += 1;
      if (match.aiDifficulty === "apex" && !s.isBot) prev.apexWins += 1;
    }
    prev.bestScore = Math.max(prev.bestScore, s.score || 0);
    prev.totalScore += s.score || 0;
    prev.citadels += s.citadels || 0;
    prev.stars += s.stars || 0;
    prev.federations += s.federations || 0;
    prev.lastPlayedAt = match.finishedAt;
    store.players[s.id] = prev;
  }

  saveStore();
  return match;
}

export function getHistorySummary(gameId = null) {
  const matches = gameId
    ? store.matches.filter((m) => m.gameId === gameId)
    : store.matches;

  const allPlayers = Object.values(store.players)
    .filter((p) => !p.isBot)
    .map((p) => ({
      ...p,
      avgScore: p.games > 0 ? Math.round(p.totalScore / p.games) : 0,
      winRate: p.games > 0 ? Math.round((p.wins / p.games) * 100) : 0,
    }))
    .sort((a, b) => b.wins - a.wins || b.bestScore - a.bestScore || b.avgScore - a.avgScore);

  return {
    totals: {
      matches: matches.length,
      humanWins: matches.filter((m) => m.winner && !m.winner.isBot).length,
      apexHumanWins: matches.filter(
        (m) => m.winner && !m.winner.isBot && m.aiDifficulty === "apex"
      ).length,
    },
    leaderboard: allPlayers.slice(0, 25),
    recentMatches: matches.slice(0, 15),
  };
}

export function _resetHistoryForTest() {
  store = emptyStore();
}
