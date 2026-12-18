import {
  ERA_EVENTS,
  VALID_CATEGORIES,
  scoreGuess,
  yearDistance,
} from "../server/data/era-events.js";
import {
  getDailyDeck,
  getDailyState,
  getTodayKey,
  startPracticeRun,
  submitPracticeGuess,
} from "../server/era-daily.js";

const errors = [];
const warnings = [];
const seenIds = new Set();
const seenTitles = new Set();
const catCounts = {};
const bucketCounts = [0, 0, 0, 0, 0];

const LEAK_REGEXES = [
  { name: "4-digit year", re: /\b(1[0-9]{3}|20[0-2][0-9])\b/i },
  { name: "BCE/BC/CE/AD", re: /\b(BCE|B\.C\.E\.|B\.C\.|CE|C\.E\.|A\.D\.)\b/ },
  { name: "century", re: /\b\d+(st|nd|rd|th)[-\s]+century\b|\bcentury\b/i },
  { name: "decade", re: /\b(1[0-9]{2}0s|20[0-2]0s|'?[2-9]0s|millennium)\b/i },
];

for (const ev of ERA_EVENTS) {
  if (!ev.id || seenIds.has(ev.id)) {
    errors.push(`Duplicate or missing id: ${ev.id}`);
  }
  seenIds.add(ev.id);

  if (!ev.title || seenTitles.has(ev.title.toLowerCase())) {
    errors.push(`Duplicate or missing title: ${ev.id} (${ev.title})`);
  }
  seenTitles.add((ev.title || "").toLowerCase());

  if (!Number.isInteger(ev.year) || ev.year === 0 || ev.year < -3500 || ev.year > 2026) {
    errors.push(`Invalid year on ${ev.id}: ${ev.year}`);
  }
  if (!VALID_CATEGORIES.has(ev.category)) {
    errors.push(`Invalid category on ${ev.id}: ${ev.category}`);
  }
  catCounts[ev.category] = (catCounts[ev.category] || 0) + 1;

  if (ev.year < 500) bucketCounts[0]++;
  else if (ev.year <= 1799) bucketCounts[1]++;
  else if (ev.year <= 1919) bucketCounts[2]++;
  else if (ev.year <= 1979) bucketCounts[3]++;
  else bucketCounts[4]++;

  if (!ev.clue || ev.clue.length < 25 || ev.clue.length > 260) {
    warnings.push(`Clue length unusual on ${ev.id} (${ev.clue?.length})`);
  }
  if (!ev.story || ev.story.length < 40) {
    errors.push(`Story missing/short on ${ev.id}`);
  }
  if (!ev.location || ev.location.length < 2) {
    errors.push(`Location missing on ${ev.id}`);
  }
  if (!ev.sourceUrl || !ev.sourceUrl.startsWith("https://en.wikipedia.org/wiki/")) {
    errors.push(`Invalid Wikipedia URL on ${ev.id}: ${ev.sourceUrl}`);
  }

  for (const field of ["title", "clue"]) {
    const txt = ev[field] || "";
    for (const { name, re } of LEAK_REGEXES) {
      const m = txt.match(re);
      if (m) {
        errors.push(`LEAK (${name}: "${m[0]}") in ${ev.id}.${field}: "${txt}"`);
      }
    }
  }
}

// Unit-test scoring & no-year-0 distance
if (yearDistance(-1, 1) !== 1) errors.push(`yearDistance(-1, 1) expected 1, got ${yearDistance(-1, 1)}`);
if (yearDistance(1969, 1969) !== 0) errors.push(`yearDistance(1969, 1969) expected 0`);
const exact = scoreGuess(1969, 1969);
if (exact.score !== 1000 || exact.emoji !== "🎯") errors.push(`Exact score check failed: ${JSON.stringify(exact)}`);
const near = scoreGuess(1972, 1969);
if (near.score < 750 || near.score >= 1000) errors.push(`Near modern score unexpected: ${JSON.stringify(near)}`);
const ancNear = scoreGuess(-2500, -2560);
if (ancNear.score < 750) errors.push(`Ancient tolerance too harsh: ${JSON.stringify(ancNear)}`);

// Verify daily deck determinism & zero leaks in client payload
const today = getTodayKey();
const deckA = getDailyDeck(today);
const deckB = getDailyDeck(today);
if (deckA.length !== 5) errors.push(`Daily deck length expected 5, got ${deckA.length}`);
if (deckA.map((e) => e.id).join(",") !== deckB.map((e) => e.id).join(",")) {
  errors.push("Daily deck is not deterministic!");
}
const clientView = getDailyState("test_audit_player_1", "Auditor", today);
for (const r of clientView.rounds) {
  if (!r.revealed && ("year" in r || "displayYear" in r || "story" in r || "sourceUrl" in r)) {
    errors.push(`SPOILER LEAK in unrevealed round payload: ${JSON.stringify(r)}`);
  }
}

// Verify practice deck never contains today's daily events
const todayIds = new Set(deckA.map((e) => e.id));
const prac = startPracticeRun("test_audit_player_1");
const p0 = prac.rounds[0];
if (todayIds.has(p0.id)) {
  errors.push(`Practice round 0 collided with today's daily: ${p0.id}`);
}
const pGuess = submitPracticeGuess({ runId: prac.runId, guessYear: 1850, roundIdx: 0 });
if (!pGuess.reveal || typeof pGuess.reveal.year !== "number") {
  errors.push("Practice guess did not return reveal payload");
}

console.log(`Total events: ${ERA_EVENTS.length}`);
console.log("Categories:", catCounts);
console.log("Era buckets [<500, 500-1799, 1800-1919, 1920-1979, 1980+]:", bucketCounts);
console.log(`Today (${today}) Daily #${clientView.puzzleNumber} deck:`, deckA.map((e) => `${e.id}:${e.title} (${e.displayYear})`));
if (warnings.length) {
  console.log(`Warnings (${warnings.length}):`);
  for (const w of warnings) console.log("  -", w);
}
if (errors.length) {
  console.error(`ERRORS (${errors.length}):`);
  for (const e of errors) console.error("  !", e);
  process.exit(1);
} else {
  console.log("ALL AUDITS & UNIT TESTS PASSED!");
}
