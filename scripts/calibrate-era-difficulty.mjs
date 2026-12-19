import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ANCIENT_EVENTS } from "../server/data/era-pack-ancient.js";
import { MODERN_EVENTS } from "../server/data/era-pack-modern.js";
import { CONTEMPORARY_EVENTS } from "../server/data/era-pack-contemporary.js";
import { ICONIC_EVENTS } from "../server/data/era-pack-iconic.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_FILE = path.join(__dirname, "..", "server", "data", "era-calibration.js");
const UA = "VibeArcadeEraGame/1.0 (https://github.com/lawrencehook/vibe-arcade)";

const ALL = [
  ...ICONIC_EVENTS.map((e) => ({ ...e, _pack: "iconic" })),
  ...ANCIENT_EVENTS.map((e) => ({ ...e, _pack: "ancient" })),
  ...MODERN_EVENTS.map((e) => ({ ...e, _pack: "modern" })),
  ...CONTEMPORARY_EVENTS.map((e) => ({ ...e, _pack: "contemporary" })),
];

// Explicit datability overrides for events whose *subject* is super famous on Wikipedia
// (high pageviews!) even though the *exact year* of the event is hard for most people to know.
const DATABILITY_OVERRIDES = {
  // Famous subjects with tricky/fuzzy dates (penalize difficulty upward so they don't hijack R1!)
  "anc-02": -22, // Great Pyramid (2560 BCE) - everyone knows it, hard to pin exact millennium/century
  "anc-08": -18, // First Ancient Olympics (776 BCE)
  "anc-12": -18, // Eratosthenes (240 BCE)
  "anc-13": -20, // Rosetta Stone Carved (196 BCE) - people confuse carving with 1799 discovery!
  "anc-16": -18, // Julian calendar 445-day year (46 BCE)
  "anc-26": -16, // L'Anse aux Meadows (1021)
  "anc-29": -26, // Oxford University (1096) - huge pageviews, almost nobody knows 1096!
  "anc-30": -20, // Angkor Wat (1150)
  "anc-33": -18, // Mansa Musa (1324)
  "anc-34": -18, // Tenochtitlan (1325)
  "anc-36": -20, // Zheng He (1405)
  "anc-39": -20, // Machu Picchu (1450)
  "mod-02": -14, // Sistine Chapel (1512)
  "mod-14": -18, // Taj Mahal (1653) - huge views, tricky exact completion year
  "mod-30": -18, // London Underground (1863) - huge modern pageviews, tricky founding year!
  "mod-33": -24, // Nintendo founded (1889) - HUGE pageviews for modern Switch, surprising 1889 date!
  "con-01": -14, // Band-Aid (1920)
  "con-06": -16, // Christ the Redeemer (1931)
  "con-07": -10, // Golden Gate Bridge (1937)
  "con-11": -14, // Microwave oven (1945)
  "con-13": -8,  // DNA article has huge general biology pageviews
  "con-23": -14, // Sydney Opera House (1973)
  "con-32": -16, // Emoji (1999) - huge pageviews, tricky exact year
  "con-33": -6,  // Wikipedia (2001) - huge pageviews, reasonably datable
  // Genuine household-date events whose specific Wikipedia sub-article gets fewer views than the parent topic
  "anc-17": +14, // Vesuvius / Pompeii 79 CE
  "anc-37": +10, // Gutenberg Printing Press 1440
  "mod-35": +10, // First Modern Olympics 1896
  "mod-36": +14, // Wright Brothers 1903
  "con-04": +8,  // Penicillin 1928
  "con-15": +14, // Sputnik 1957
  "con-18": +14, // Berlin Wall 1961
  "con-29": +10, // World Wide Web 1989
  "con-31": +10, // Dolly the Sheep 1996
  "con-34": +16, // First iPhone 2007
  "con-38": +10, // First Black Hole Image 2019
  "con-39": +14, // James Webb First Deep Field 2022
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchAnnualPageviews(sourceUrl) {
  const slug = sourceUrl.replace(/^https:\/\/en\.wikipedia\.org\/wiki\//, "");
  const url = `https://wikimedia.org/api/rest_v1/metrics/pageviews/per-article/en.wikipedia/all-access/user/${slug}/monthly/2024010100/2024123100`;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" } });
      if (res.status === 429) {
        await sleep(600 * (attempt + 1));
        continue;
      }
      if (!res.ok) return 0;
      const data = await res.json();
      const items = data?.items || [];
      return items.reduce((sum, it) => sum + (it.views || 0), 0);
    } catch {
      await sleep(300);
    }
  }
  return 0;
}

const rawViews = {};
const CONCURRENCY = 3;
for (let i = 0; i < ALL.length; i += CONCURRENCY) {
  const batch = ALL.slice(i, i + CONCURRENCY);
  const res = await Promise.all(
    batch.map(async (ev) => [ev.id, await fetchAnnualPageviews(ev.sourceUrl)])
  );
  for (const [id, views] of res) rawViews[id] = views;
  await sleep(140);
}

const zeroCount = Object.values(rawViews).filter((v) => v === 0).length;
if (zeroCount > 3) {
  console.warn(`Warning: ${zeroCount} articles returned 0 views.`);
}

// Robust log10 bounds so outliers (e.g., YouTube 42M) don't squash the entire scale
const minLog = 4.0; // 10k views/yr
const maxLog = 6.5; // ~3.16M views/yr

const calibration = {};
const rows = [];

for (const ev of ALL) {
  const views = rawViews[ev.id] || 0;
  const logV = views > 0 ? Math.log10(views) : 4.5;
  const familiarity = Math.max(0, Math.min(1, (logV - minLog) / (maxLog - minLog)));

  // Base difficulty from Wikipedia familiarity: 16 (super famous) -> 84 (obscure)
  let score = 84 - familiarity * 66;

  // Era distance adjustment: deeper ancient dates are inherently harder to pinpoint accurately
  if (ev.year < -500) score += 16;
  else if (ev.year < 500) score += 12;
  else if (ev.year < 1450) score += 8;
  else if (ev.year < 1750) score += 4;
  else if (ev.year >= 1950) score -= 5;

  // Pack / datability calibration
  if (ev._pack === "iconic") {
    score -= ev.datability === 5 ? 20 : 12;
  } else {
    if (ev.difficulty === 3) score += 11;
    else if (ev.difficulty === 2) score += 3;
  }

  if (DATABILITY_OVERRIDES[ev.id]) {
    score -= DATABILITY_OVERRIDES[ev.id];
  }

  const difficultyScore = Math.max(1, Math.min(100, Math.round(score)));
  const difficulty = difficultyScore <= 36 ? 1 : difficultyScore <= 64 ? 2 : 3;

  calibration[ev.id] = {
    wikiViews: views,
    difficultyScore,
    difficulty,
  };
  rows.push({
    id: ev.id,
    title: ev.title,
    year: ev.displayYear,
    views,
    score: difficultyScore,
    d: difficulty,
  });
}

rows.sort((a, b) => a.score - b.score);

const content = `// Objective Wikipedia-pageviews + datability difficulty calibration for all ${ALL.length} Era events.\n// difficultyScore: 1 (easiest household anchor) -> 100 (deepest obscure cut).\n\nexport const ERA_CALIBRATION = ${JSON.stringify(calibration, null, 2)};\n`;
fs.writeFileSync(OUT_FILE, content, "utf8");

const counts = { 1: 0, 2: 0, 3: 0 };
for (const r of rows) counts[r.d]++;
console.log(`Calibrated ${rows.length} events -> ${OUT_FILE}`);
console.log("Difficulty tiers (D1<=34, D2 35..64, D3>=65):", counts);
console.log("\n--- EASIEST 25 (R1/R2 Warmups) ---");
for (const r of rows.slice(0, 25)) {
  console.log(`  [${String(r.score).padStart(2)}] D${r.d} ${r.id} | ${r.title} (${r.year}) — ${r.views.toLocaleString()} views`);
}
console.log("\n--- MIDDLE 15 (R3 Bridge) ---");
for (const r of rows.slice(68, 83)) {
  console.log(`  [${String(r.score).padStart(2)}] D${r.d} ${r.id} | ${r.title} (${r.year}) — ${r.views.toLocaleString()} views`);
}
console.log("\n--- HARDEST 20 (R4/R5 Deep Cuts) ---");
for (const r of rows.slice(-20)) {
  console.log(`  [${String(r.score).padStart(2)}] D${r.d} ${r.id} | ${r.title} (${r.year}) — ${r.views.toLocaleString()} views`);
}
