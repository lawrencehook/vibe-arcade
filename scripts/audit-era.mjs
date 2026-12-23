import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Never audit against the real database: default to a throwaway one.
if (!process.env.VIBE_ARCADE_DB) {
  const tmpDb = path.join(os.tmpdir(), `era-audit-${process.pid}.db`);
  process.env.VIBE_ARCADE_DB = tmpDb;
  process.on("exit", () => {
    for (const suffix of ["", "-wal", "-shm"]) fs.rmSync(tmpDb + suffix, { force: true });
  });
}

const {
  ERA_EVENTS,
  ERA_MIN_YEAR,
  ERA_MAX_YEAR,
  DAILY_THEMES,
  VALID_CATEGORIES,
  VALID_THEMES,
  blendDifficultyScore,
  scoreGuess,
  yearDistance,
} = await import("../server/data/era-events.js");
const {
  createRandomBundle,
  getDailyBundle,
  getDailyState,
  getTodayKey,
  startPracticeRun,
  revealPracticeHint,
  submitPracticeGuess,
} = await import("../server/era-daily.js");
const { db } = await import("../server/db.js");

const errors = [];
const warnings = [];
const seenIds = new Set();
const seenTitles = new Set();
const catCounts = {};
const diffCounts = { 1: 0, 2: 0, 3: 0 };
const themeCounts = {};
let mediaCount = 0;

const LEAK_REGEXES = [
  { name: "4-digit year", re: /\b(1[0-9]{3}|20[0-2][0-9])\b/i },
  { name: "BCE/BC/CE/AD", re: /\b(BCE|B\.C\.E\.|B\.C\.|CE|C\.E\.|A\.D\.)\b/ },
  { name: "century", re: /\b\d+(st|nd|rd|th)[-\s]+century\b|\bcentury\b/i },
  { name: "decade", re: /\b(1[0-9]{2}0s|20[0-2]0s|'?[2-9]0s|millennium)\b/i },
];

// Hints should narrow the range, never hand over the year to anyone who knows one other date
const GIVEAWAY_REGEXES = [
  /\b(same|exact|very) (exact |same )*(year|month|week|day|spring|summer|autumn|fall|winter)\b/i,
  /\b(an?|one|two|three|four|five|six|seven|eight|nine|ten|a few|\d+) (years?|months?|weeks?|days?) (before|after|later|earlier)\b/i,
  /\b(years?|months|weeks|days) (before|after)\b/i,
  /\bthe year (that |when )?[A-Z]/,
  /\b(bi|tri)?centennial\b|\banniversary\b/i,
];
const MIN_THEME_EVENTS = 15;
const topicGroups = {};

for (const ev of ERA_EVENTS) {
  if (!ev.id || seenIds.has(ev.id)) errors.push(`Duplicate/missing id: ${ev.id}`);
  seenIds.add(ev.id);

  if (!ev.title || seenTitles.has(ev.title.toLowerCase())) {
    errors.push(`Duplicate/missing title: ${ev.id}`);
  }
  seenTitles.add((ev.title || "").toLowerCase());

  if (!Number.isInteger(ev.year) || ev.year === 0 || ev.year < -3500 || ev.year > 2026) {
    errors.push(`Invalid year on ${ev.id}: ${ev.year}`);
  }
  if (!VALID_CATEGORIES.has(ev.category)) {
    errors.push(`Invalid category on ${ev.id}: ${ev.category}`);
  }
  catCounts[ev.category] = (catCounts[ev.category] || 0) + 1;

  if (![1, 2, 3].includes(ev.difficulty)) {
    errors.push(`Invalid difficulty on ${ev.id}: ${ev.difficulty}`);
  } else {
    diffCounts[ev.difficulty]++;
  }

  if (!Array.isArray(ev.themes) || ev.themes.length < 1 || ev.themes.length > 3) {
    errors.push(`Invalid themes array on ${ev.id}: ${JSON.stringify(ev.themes)}`);
  } else {
    for (const t of ev.themes) {
      if (!VALID_THEMES.has(t)) errors.push(`Unknown theme "${t}" on ${ev.id}`);
      themeCounts[t] = (themeCounts[t] || 0) + 1;
    }
  }

  if (!ev.hint || ev.hint.length < 25) {
    errors.push(`Missing/short hint on ${ev.id}`);
  }
  for (const re of GIVEAWAY_REGEXES) {
    const m = (ev.hint || "").match(re);
    if (m) errors.push(`GIVEAWAY HINT ("${m[0]}") on ${ev.id}: "${ev.hint}"`);
  }

  if (ev.yearRange) {
    const [min, max] = ev.yearRange;
    const valid =
      ev.yearRange.length === 2 &&
      ev.yearRange.every((y) => Number.isInteger(y) && y !== 0 && y >= ERA_MIN_YEAR && y <= ERA_MAX_YEAR) &&
      min < max &&
      ev.year >= min &&
      ev.year <= max;
    if (!valid) errors.push(`Invalid yearRange on ${ev.id}: ${JSON.stringify(ev.yearRange)}`);
  }
  if (ev.approx && !ev.yearRange) errors.push(`${ev.id} is approx but has no yearRange`);
  if (ev.approx !== ev.displayYear.startsWith("c. ")) {
    errors.push(`${ev.id} displayYear does not match approx flag: ${ev.displayYear}`);
  }
  if (ev.topicGroup) (topicGroups[ev.topicGroup] ||= []).push(ev.id);

  if (ev.media?.imageUrl) mediaCount++;
  else errors.push(`Missing curated media on ${ev.id}`);

  if (!ev.sourceUrl || !ev.sourceUrl.startsWith("https://en.wikipedia.org/wiki/")) {
    errors.push(`Invalid Wikipedia URL on ${ev.id}: ${ev.sourceUrl}`);
  }

  for (const field of ["title", "clue", "hint"]) {
    const txt = ev[field] || "";
    for (const { name, re } of LEAK_REGEXES) {
      const m = txt.match(re);
      if (m) errors.push(`LEAK (${name}: "${m[0]}") in ${ev.id}.${field}: "${txt}"`);
    }
  }
}

for (const [group, ids] of Object.entries(topicGroups)) {
  if (ids.length < 2) errors.push(`topicGroup "${group}" has only one event: ${ids[0]}`);
}
for (const theme of DAILY_THEMES) {
  if ((themeCounts[theme] || 0) < MIN_THEME_EVENTS) {
    errors.push(`Theme "${theme}" has only ${themeCounts[theme] || 0} events (need ${MIN_THEME_EVENTS})`);
  }
}
const imageOwners = new Map();
for (const ev of ERA_EVENTS) {
  const url = ev.media?.imageUrl;
  if (url && imageOwners.has(url)) errors.push(`${ev.id} and ${imageOwners.get(url)} share an image`);
  imageOwners.set(url, ev.id);
}

// Accepted ranges: full marks inside, distance from the nearest endpoint outside
const inRange = scoreGuess(-1510, -1600, false, [-1650, -1500]);
if (inRange.diff !== 0 || inRange.score !== 1000 || inRange.emoji !== "🎯") {
  errors.push(`In-range guess should be exact: ${JSON.stringify(inRange)}`);
}
if (scoreGuess(-1450, -1600, false, [-1650, -1500]).diff !== 50) errors.push("Late-side range distance wrong");
if (scoreGuess(-1700, -1600, false, [-1650, -1500]).diff !== 50) errors.push("Early-side range distance wrong");

// Real results only count once there are enough plays
if (blendDifficultyScore(20, 14, 100) !== 20) errors.push("Difficulty blended with too few plays");
if (!(blendDifficultyScore(20, 60, 100) > 50)) errors.push("Difficulty ignores plentiful real results");

// Scoring + -35% hint penalty unit tests
if (yearDistance(-1, 1) !== 1) errors.push("yearDistance(-1,1) failed");
const pureExact = scoreGuess(1969, 1969, false);
if (pureExact.score !== 1000 || pureExact.emoji !== "🎯") {
  errors.push(`Pure exact check failed: ${JSON.stringify(pureExact)}`);
}
const hintExact = scoreGuess(1969, 1969, true);
if (hintExact.score !== 650 || hintExact.hintPenalty !== 350 || hintExact.emoji === "🎯") {
  errors.push(`Hint -35% exact check failed: ${JSON.stringify(hintExact)}`);
}
// Verify smooth age-proportional scaling for a fixed 10y error
const e2022 = scoreGuess(2012, 2022).score;
const e1995 = scoreGuess(1985, 1995).score;
const e1960 = scoreGuess(1950, 1960).score;
const e1CE = scoreGuess(11, 1).score;
if (!(e2022 < 100 && e1995 < 420 && e1960 > 550 && e1CE >= 985)) {
  errors.push(`Age-proportional 10y scaling check failed: 2022=${e2022}, 1995=${e1995}, 1960=${e1960}, 1CE=${e1CE}`);
}

// Verify the schedule from Daily #6: strict 5/5 on-theme, no early repeats, related topics kept apart
const SCHEDULE_DAYS = 60;
const MIN_REPEAT_GAP_DAYS = 10;
const MIN_TOPIC_GAP_DAYS = 7;
const seenThemes = new Set();
const sampleDates = [];
const eventLastDay = new Map();
const topicLastDay = new Map();
const addDays = (key, n) => new Date(Date.parse(`${key}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

for (let i = 0; i < SCHEDULE_DAYS; i++) {
  const dk = addDays("2026-12-23", i);
  const b = getDailyBundle(dk);
  if (i < DAILY_THEMES.length) seenThemes.add(b.theme);
  const scores = b.events.map((e) => e.difficultyScore);
  if (new Set(b.events.map((e) => e.id)).size !== 5) errors.push(`Daily ${dk} does not have 5 distinct events`);
  if (scores[4] - scores[0] < 25) {
    warnings.push(`Daily ${dk} (${b.theme}) has a flat difficulty ramp (${scores.join(",")})`);
  }
  const onTheme = b.events.filter((e) => e.themes.includes(b.theme)).length;
  if (onTheme !== 5) {
    errors.push(`Daily ${dk} (${b.theme}) only had ${onTheme}/5 on-theme events — strict 5/5 required!`);
  }
  for (const ev of b.events) {
    if (eventLastDay.has(ev.id) && i - eventLastDay.get(ev.id) < MIN_REPEAT_GAP_DAYS) {
      errors.push(`${ev.id} repeats on ${dk} after only ${i - eventLastDay.get(ev.id)} day(s)`);
    }
    if (ev.topicGroup && topicLastDay.has(ev.topicGroup) && i - topicLastDay.get(ev.topicGroup) < MIN_TOPIC_GAP_DAYS) {
      errors.push(`Topic "${ev.topicGroup}" repeats on ${dk} after only ${i - topicLastDay.get(ev.topicGroup)} day(s)`);
    }
    if (ev.topicGroup) topicLastDay.set(ev.topicGroup, i);
    eventLastDay.set(ev.id, i);
  }
  if (i === 29 && eventLastDay.size < 120) {
    errors.push(`Only ${eventLastDay.size} unique events in the first 30 scheduled days`);
  }
  if (i < DAILY_THEMES.length) {
    sampleDates.push({
      dk,
      theme: b.theme,
      onTheme,
      events: b.events.map((e) => `[${e.difficultyScore}] ${e.title} (${e.displayYear})`),
    });
  }
}
if (seenThemes.size !== DAILY_THEMES.length) {
  errors.push(`Expected ${DAILY_THEMES.length} distinct themes across ${DAILY_THEMES.length} days, got ${seenThemes.size}`);
}

// Persistence: today is stored exactly as served, future decks are never stored
{
  const rows = db.prepare("SELECT * FROM era_daily_decks ORDER BY date_key").all();
  const stored = rows.find((r) => r.date_key === getTodayKey());
  const served = JSON.stringify(getDailyBundle(getTodayKey()).events.map((e) => e.id));
  if (stored?.event_ids !== served) errors.push(`Today's deck is not persisted as served: ${stored?.event_ids}`);
  if (rows.some((r) => r.date_key > getTodayKey())) errors.push("Future decks must not be persisted");
}

// Practice must never show anything from today's or the next few Dailies
{
  const upcoming = new Set();
  for (let d = 0; d <= 3; d++) {
    for (const ev of getDailyBundle(addDays(getTodayKey(), d)).events) upcoming.add(ev.id);
  }
  for (let i = 0; i < 200; i++) {
    const { theme, events } = createRandomBundle();
    if (events.length !== 5 || !events.every((ev) => ev.themes.includes(theme))) {
      errors.push(`Practice deck is not 5/5 on-theme (${theme}): ${events.map((e) => e.id)}`);
    }
    const spoiled = events.find((ev) => upcoming.has(ev.id));
    if (spoiled) errors.push(`Practice spoils an upcoming Daily: ${spoiled.id}`);
  }
}

// Verify unrevealed prompt hides hint + year + story
const today = getTodayKey();
const clientView = getDailyState("test_audit_player_2", "Auditor", today);
const r0 = clientView.rounds[0];
if (r0.hint !== null || "year" in r0 || "story" in r0 || "sourceUrl" in r0) {
  errors.push(`SPOILER LEAK in unrevealed round 0: ${JSON.stringify(r0)}`);
}
if ("groupGuesses" in r0 || "yearRange" in r0 || "approx" in r0) {
  errors.push("Unrevealed round 0 exposes reveal-only fields");
}
if (!r0.imageUrl?.startsWith("./api/era/img/")) {
  errors.push(`Expected proxied spoiler-free imageUrl, got: ${r0.imageUrl}`);
}

// Verify Practice hint server enforcement
const prac = startPracticeRun("test_audit_player_2");
if (prac.rounds[0].hint !== null) errors.push("Practice hint leaked before reveal!");
const hRes = revealPracticeHint({ runId: prac.runId, roundIdx: 0 });
if (!hRes.ok || !hRes.hint || !hRes.state.rounds[0].hintUsed) {
  errors.push(`Practice hint reveal failed: ${JSON.stringify(hRes)}`);
}
const gRes = submitPracticeGuess({ runId: prac.runId, guessYear: 1900, roundIdx: 0 });
if (!gRes.reveal?.guess?.hintUsed || gRes.reveal.guess.score > 650) {
  errors.push(`Practice hint penalty not applied: ${JSON.stringify(gRes.reveal?.guess)}`);
}

console.log(`Total events: ${ERA_EVENTS.length} | Media verified: ${mediaCount}/${ERA_EVENTS.length}`);
console.log("Difficulties:", diffCounts);
console.log("Themes:", themeCounts);
console.log(`Today (${today}) Daily #${clientView.puzzleNumber} — Theme: ${clientView.theme}`);
for (const s of sampleDates) {
  console.log(`  ${s.dk} [${s.theme}] (${s.onTheme}/5 on-theme):`, s.events);
}
if (warnings.length) {
  console.log(`Warnings (${warnings.length}):`);
  for (const w of warnings) console.log("  -", w);
}
if (errors.length) {
  console.error(`ERRORS (${errors.length}):`);
  for (const e of errors) console.error("  !", e);
  process.exit(1);
} else {
  console.log("ALL ERA v2 AUDITS & UNIT TESTS PASSED!");
}
