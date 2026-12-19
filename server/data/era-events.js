import { ANCIENT_EVENTS } from "./era-pack-ancient.js";
import { MODERN_EVENTS } from "./era-pack-modern.js";
import { CONTEMPORARY_EVENTS } from "./era-pack-contemporary.js";
import { ERA_MEDIA } from "./era-media.js";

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

export const DAILY_THEMES = [
  "Sky & Cosmos",
  "Earth & Cataclysm",
  "Sea, Ice & Voyages",
  "Paper, Ink & Stories",
  "Signals & Machines",
  "Medicine & Mind",
  "Everyday Firsts",
  "Empires & Revolutions",
  "Art, Sound & Spectacle",
  "Hidden Worlds",
];

export const VALID_THEMES = new Set(DAILY_THEMES);

export const ERA_EVENTS = [
  ...ANCIENT_EVENTS,
  ...MODERN_EVENTS,
  ...CONTEMPORARY_EVENTS,
].map((ev) => ({
  ...ev,
  difficulty: ev.difficulty || 2,
  themes: Array.isArray(ev.themes) ? ev.themes : [],
  hint: ev.hint || "",
  media: ERA_MEDIA[ev.id] || null,
}));

export const ERA_EVENT_MAP = new Map(ERA_EVENTS.map((ev) => [ev.id, ev]));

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
 * Era-scaled tolerance in years so ancient and modern events feel equally fair.
 */
export function eraTolerance(trueYear) {
  const y = clampYear(trueYear);
  if (y >= 1900) return 12;
  if (y >= 1750) return 25;
  if (y >= 1450) return 55;
  if (y >= 500) return 110;
  if (y >= -500) return 180;
  return 350;
}

export function scoreGuess(guessYear, trueYear, hintUsed = false) {
  const g = clampYear(guessYear);
  const t = clampYear(trueYear);
  const diff = yearDistance(g, t);
  const tolerance = eraTolerance(t);

  let rawScore;
  if (diff === 0) {
    rawScore = 1000;
  } else {
    rawScore = Math.min(
      999,
      Math.max(0, Math.round(1000 * Math.exp(-Math.pow(diff / tolerance, 1.15))))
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
