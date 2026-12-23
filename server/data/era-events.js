import { ANCIENT_EVENTS } from "./era-pack-ancient.js";
import { MODERN_EVENTS } from "./era-pack-modern.js";
import { CONTEMPORARY_EVENTS } from "./era-pack-contemporary.js";
import { ICONIC_EVENTS } from "./era-pack-iconic.js";
import { EXP_ANCIENT_EVENTS } from "./era-pack-exp-ancient.js";
import { EXP_MODERN_EVENTS } from "./era-pack-exp-modern.js";
import { EXP_CONTEMPORARY_EVENTS } from "./era-pack-exp-contemporary.js";
import { ERA_MEDIA } from "./era-media.js";
import { ERA_CALIBRATION } from "./era-calibration.js";
import { DAILY_THEMES, ERA_THEMES } from "./era-themes.js";

export { DAILY_THEMES };

export const ERA_MIN_YEAR = -3500;
export const ERA_MAX_YEAR = 2026;

export const HINT_MULTIPLIER = 0.65; // -35% significant point cost
export const HINT_PENALTY_PCT = 35;

export const DIFFICULTY_LABELS = {
  1: "Iconic",
  2: "Medium",
  3: "Deep Cut",
};

export const VALID_CATEGORIES = new Set([
  "Science & Tech",
  "History",
  "Arts & Culture",
  "Exploration",
  "Everyday Life",
  "Nature & Space",
]);

export const VALID_THEMES = new Set(DAILY_THEMES);

/** Every authored event, before calibration, themes and media are attached. */
export const ERA_SOURCE_EVENTS = [
  ...ICONIC_EVENTS,
  ...ANCIENT_EVENTS,
  ...MODERN_EVENTS,
  ...CONTEMPORARY_EVENTS,
  ...EXP_ANCIENT_EVENTS,
  ...EXP_MODERN_EVENTS,
  ...EXP_CONTEMPORARY_EVENTS,
];

export const ERA_EVENTS = ERA_SOURCE_EVENTS.map((ev) => {
  const cal = ERA_CALIBRATION[ev.id] || null;
  const curatedThemes = ERA_THEMES[ev.id];
  const approx = Boolean(ev.approx);
  return {
    ...ev,
    approx,
    // Optional inclusive [minYear, maxYear]: any guess inside it earns full marks.
    yearRange: Array.isArray(ev.yearRange) ? ev.yearRange : null,
    // Optional: events sharing a topicGroup never appear in the same or neighbouring Dailies.
    topicGroup: ev.topicGroup || null,
    displayYear: `${approx ? "c. " : ""}${ev.displayYear || formatYear(ev.year)}`,
    wikiViews: cal?.wikiViews ?? 0,
    difficultyScore: cal?.difficultyScore ?? (ev.difficulty === 1 ? 25 : ev.difficulty === 3 ? 78 : 52),
    difficulty: cal?.difficulty ?? (ev.difficulty || 2),
    themes: Array.isArray(curatedThemes) ? curatedThemes : [],
    hint: ev.hint || "",
    media: ERA_MEDIA[ev.id] || null,
  };
});

export const ERA_EVENT_MAP = new Map(ERA_EVENTS.map((ev) => [ev.id, ev]));

// Real results only start to count once an event has this many guesses, then earn
// more weight as plays accumulate (never fully replacing the static calibration).
export const MIN_PLAYS_FOR_DIFFICULTY = 15;
const DIFFICULTY_PRIOR_PLAYS = 30;
const MAX_OBSERVED_WEIGHT = 0.75;

/**
 * Blends the static calibrated difficultyScore (1 easy -> 100 hard) with how players
 * actually scored (0-1000). Returns the static score when there are too few plays.
 */
export function blendDifficultyScore(staticScore, plays = 0, avgScore = null) {
  if (!Number.isFinite(avgScore) || !(plays >= MIN_PLAYS_FOR_DIFFICULTY)) return staticScore;
  const observed = Math.max(1, Math.min(100, 100 - avgScore / 10));
  const weight = Math.min(MAX_OBSERVED_WEIGHT, plays / (plays + DIFFICULTY_PRIOR_PLAYS));
  return Math.round(staticScore * (1 - weight) + observed * weight);
}

export function clampYear(raw) {
  let y = Math.round(Number(raw));
  if (!Number.isFinite(y)) y = 1900;
  if (y < ERA_MIN_YEAR) y = ERA_MIN_YEAR;
  if (y > ERA_MAX_YEAR) y = ERA_MAX_YEAR;
  if (y === 0) y = 1;
  return y;
}

export function formatYear(year) {
  const y = Math.round(Number(year));
  if (!Number.isFinite(y) || y === 0) return "1 CE";
  if (y < 0) return `${Math.abs(y)} BCE`;
  if (y < 1000) return `${y} CE`;
  return String(y);
}

/** "1650–1500 BCE", "1420–1460", or null when the event has a single accepted year. */
export function formatYearRange(yearRange) {
  if (!yearRange) return null;
  const [min, max] = yearRange;
  if (min === max) return formatYear(min);
  if (max < 0) return `${Math.abs(min)}–${formatYear(max)}`;
  if (min > 0) return `${min}–${formatYear(max)}`;
  return `${formatYear(min)} – ${formatYear(max)}`;
}

/**
 * Historical year distance (no year 0 between 1 BCE and 1 CE).
 */
export function yearDistance(a, b) {
  const ya = clampYear(a);
  const yb = clampYear(b);
  if ((ya < 0 && yb > 0) || (ya > 0 && yb < 0)) {
    return Math.abs(ya - yb) - 1;
  }
  return Math.abs(ya - yb);
}

/**
 * Distance from a guess to the accepted answer: 0 anywhere inside yearRange,
 * otherwise measured from the nearest endpoint of the range.
 */
export function yearError(guessYear, trueYear, yearRange = null) {
  if (!yearRange) return yearDistance(guessYear, trueYear);
  const g = clampYear(guessYear);
  const [min, max] = yearRange;
  if (g < min) return yearDistance(g, min);
  if (g > max) return yearDistance(g, max);
  return 0;
}

/**
 * Smooth age-proportional tolerance (Weber-Fechner scaling):
 * an error of N years is judged relative to how long ago the event occurred.
 */
export function eraTolerance(trueYear) {
  const t = clampYear(trueYear);
  const age = Math.max(1, yearDistance(t, ERA_MAX_YEAR));
  return 4 + 0.2 * age;
}

export function scoreGuess(guessYear, trueYear, hintUsed = false, yearRange = null) {
  const g = clampYear(guessYear);
  const t = clampYear(trueYear);
  const diff = yearError(g, t, yearRange);
  const tolerance = eraTolerance(t);

  let rawScore;
  if (diff === 0) {
    rawScore = 1000;
  } else {
    rawScore = Math.min(
      999,
      Math.max(0, Math.round(1000 * Math.exp(-Math.pow(diff / tolerance, 1.25))))
    );
  }

  const score = hintUsed ? Math.round(rawScore * HINT_MULTIPLIER) : rawScore;
  const hintPenalty = rawScore - score;

  let tier = "Way Off";
  let emoji = "🟥";
  let color = "#f87171";

  if (diff === 0 && !hintUsed) {
    tier = "Exact!";
    emoji = "🎯";
    color = "#34d399";
  } else if (diff === 0 && hintUsed) {
    tier = "Exact (Hint)";
    emoji = "🟨";
    color = "#fbbf24";
  } else if (score >= 900) {
    tier = "Bullseye";
    emoji = "🟩";
    color = "#34d399";
  } else if (score >= 720) {
    tier = "Sharp";
    emoji = "🟩";
    color = "#4ade80";
  } else if (score >= 500) {
    tier = "Close";
    emoji = "🟨";
    color = "#fbbf24";
  } else if (score >= 250) {
    tier = "In the Era";
    emoji = "🟧";
    color = "#fb923c";
  }

  return {
    guessYear: g,
    trueYear: t,
    diff,
    tolerance,
    rawScore,
    score,
    hintUsed: Boolean(hintUsed),
    hintPenalty,
    tier,
    emoji,
    color,
  };
}
