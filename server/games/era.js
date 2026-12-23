import {
  DIFFICULTY_LABELS,
  HINT_PENALTY_PCT,
  clampYear,
  formatYear,
  formatYearRange,
  scoreGuess,
} from "../data/era-events.js";
import { createRandomBundle } from "../era-daily.js";

const ROUND_SECONDS = 35;

export const eraGame = {
  id: "era",
  name: "Era",
  tagline:
    "Pin 5 themed moments from human history on a zoomable timeline — scaling from iconic to deep cut.",
  minPlayers: 1,
  maxPlayers: 8,
  dropIn: false,
  supportsDaily: true,
  tickMs: 1000,

  createState(room) {
    const { theme, events: deck } = createRandomBundle();
    const scores = {};
    for (const p of room.players) {
      scores[p.id] = {
        id: p.id,
        name: p.name,
        color: p.color,
        totalScore: 0,
        totalDiff: 0,
        exactCount: 0,
        emojis: [],
      };
    }

    return {
      theme,
      deck,
      roundIdx: 0,
      phase: "guessing", // "guessing" | "reveal" | "finished"
      timeLeft: ROUND_SECONDS,
      roundGuesses: {}, // playerId -> { guessYear, lockedAt }
      roundHints: {}, // playerId -> true
      revealedRounds: [],
      readyNext: new Set(),
      scores,
      startedAt: Date.now(),
    };
  },

  onTick(room, helpers) {
    const st = room.state;
    if (!st || st.phase !== "guessing") return;
    st.timeLeft = Math.max(0, st.timeLeft - 1);
    if (st.timeLeft <= 0) {
      revealCurrentRound(room, helpers);
    } else {
      helpers.broadcastRoom();
    }
  },

  onAction(room, player, action, helpers) {
    const st = room.state;
    if (!st) return;

    if (action.type === "use_hint" && st.phase === "guessing") {
      if (st.roundGuesses[player.id] || st.roundHints[player.id]) return;
      st.roundHints[player.id] = true;
      helpers.broadcastRoom();
      return;
    }

    if (action.type === "submit_guess" && st.phase === "guessing") {
      if (st.roundGuesses[player.id]) return;
      const guessYear = clampYear(action.year);
      st.roundGuesses[player.id] = {
        guessYear,
        lockedAt: Date.now(),
      };

      const allLocked = room.players.every((p) => Boolean(st.roundGuesses[p.id]));
      if (allLocked) {
        revealCurrentRound(room, helpers);
      } else {
        helpers.broadcastRoom();
      }
      return;
    }

    if (action.type === "next_round" && st.phase === "reveal") {
      if (player.id === room.hostId) {
        advanceRound(room, helpers);
      } else {
        st.readyNext.add(player.id);
        if (room.players.every((p) => st.readyNext.has(p.id))) {
          advanceRound(room, helpers);
        } else {
          helpers.broadcastRoom();
        }
      }
    }
  },

  onLeave(room, leavingPlayer, helpers) {
    const st = room.state;
    if (!st || st.phase !== "guessing" || room.players.length === 0) return;
    const allLocked = room.players.every((p) => Boolean(st.roundGuesses[p.id]));
    if (allLocked) {
      revealCurrentRound(room, helpers);
    }
  },

  serialize(room, viewerId) {
    const st = room.state;
    if (!st) return null;

    const currentEv = st.deck[st.roundIdx] || null;
    const rounds = st.deck.map((ev, idx) => {
      const rev = st.revealedRounds[idx];
      if (rev) {
        const myGuess = rev.results[viewerId] || null;
        return {
          roundIdx: idx,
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
          hintUsed: Boolean(myGuess?.hintUsed),
          sourceTitle: ev.sourceTitle,
          sourceUrl: ev.sourceUrl,
          revealed: true,
          guess: myGuess,
          allGuesses: Object.values(rev.results),
        };
      }
      if (idx === st.roundIdx && currentEv) {
        const hintRevealed = Boolean(st.roundHints[viewerId]);
        return {
          roundIdx: idx,
          id: ev.id,
          title: ev.title,
          clue: ev.clue,
          category: ev.category,
          location: ev.location,
          difficulty: ev.difficulty || 2,
          difficultyLabel: DIFFICULTY_LABELS[ev.difficulty || 2] || "Medium",
          imageUrl: ev.media ? `./api/era/img/${encodeURIComponent(ev.id)}` : null,
          hasHint: Boolean(ev.hint),
          hintUsed: hintRevealed,
          hint: hintRevealed ? ev.hint : null,
          hintPenaltyPct: HINT_PENALTY_PCT,
          revealed: false,
          myLockedGuess: st.roundGuesses[viewerId]?.guessYear ?? null,
        };
      }
      return {
        roundIdx: idx,
        difficulty: ev.difficulty || 2,
        difficultyLabel: DIFFICULTY_LABELS[ev.difficulty || 2] || "Medium",
        locked: true,
        revealed: false,
      };
    });

    const standings = Object.values(st.scores).sort((a, b) => {
      if (b.totalScore !== a.totalScore) return b.totalScore - a.totalScore;
      return a.totalDiff - b.totalDiff;
    });

    return {
      mode: "versus",
      theme: st.theme,
      phase: st.phase,
      roundIdx: st.roundIdx,
      totalRounds: st.deck.length,
      timeLeft: st.timeLeft,
      hintPenaltyPct: HINT_PENALTY_PCT,
      lockedPlayerIds: Object.keys(st.roundGuesses),
      readyPlayerIds: [...st.readyNext],
      rounds,
      standings,
    };
  },
};

function revealCurrentRound(room, helpers) {
  const st = room.state;
  const ev = st.deck[st.roundIdx];
  if (!ev) return;

  const results = {};
  for (const p of room.players) {
    const raw = st.roundGuesses[p.id];
    const usedHint = Boolean(st.roundHints[p.id]);
    const scoreEntry = st.scores[p.id] || {
      id: p.id,
      name: p.name,
      color: p.color,
      totalScore: 0,
      totalDiff: 0,
      exactCount: 0,
      emojis: [],
    };
    st.scores[p.id] = scoreEntry;

    if (raw) {
      const scored = scoreGuess(raw.guessYear, ev.year, usedHint, ev.yearRange);
      results[p.id] = {
        ...scored,
        playerId: p.id,
        name: p.name,
        playerColor: p.color,
      };
      scoreEntry.totalScore += scored.score;
      scoreEntry.totalDiff += scored.diff;
      if (scored.diff === 0 && !usedHint) scoreEntry.exactCount += 1;
      scoreEntry.emojis.push(scored.emoji);
    } else {
      results[p.id] = {
        playerId: p.id,
        name: p.name,
        playerColor: p.color,
        guessYear: null,
        trueYear: ev.year,
        diff: null,
        rawScore: 0,
        score: 0,
        hintUsed: usedHint,
        hintPenalty: 0,
        tier: "Timed Out",
        emoji: "⬛",
        color: "#64748b",
      };
      scoreEntry.emojis.push("⬛");
    }
  }

  st.revealedRounds[st.roundIdx] = {
    roundIdx: st.roundIdx,
    eventId: ev.id,
    results,
  };
  st.phase = "reveal";
  st.readyNext = new Set();
  helpers.broadcastRoom();
}

function advanceRound(room, helpers) {
  const st = room.state;
  if (st.roundIdx + 1 >= st.deck.length) {
    st.phase = "finished";
    const standings = Object.values(st.scores).sort((a, b) => {
      if (b.totalScore !== a.totalScore) return b.totalScore - a.totalScore;
      return a.totalDiff - b.totalDiff;
    });
    helpers.endGame({ standings });
    return;
  }

  st.roundIdx += 1;
  st.phase = "guessing";
  st.timeLeft = ROUND_SECONDS;
  st.roundGuesses = {};
  st.roundHints = {};
  st.readyNext = new Set();
  helpers.broadcastRoom();
}
