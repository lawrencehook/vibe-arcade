import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ANCIENT_EVENTS } from "../server/data/era-pack-ancient.js";
import { MODERN_EVENTS } from "../server/data/era-pack-modern.js";
import { CONTEMPORARY_EVENTS } from "../server/data/era-pack-contemporary.js";
import { ICONIC_EVENTS } from "../server/data/era-pack-iconic.js";
import { ERA_CALIBRATION } from "../server/data/era-calibration.js";

// Usage: node scripts/calibrate-era-difficulty.mjs [--refresh] [--allow-low-views]
// Pageviews cover a fixed period (2024), so stored counts are reused unless the event is new, its
// article changed, or the stored count is implausible. --refresh refetches every article.

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_FILE = path.join(__dirname, "..", "server", "data", "era-calibration.js");
const UA = process.env.WIKI_USER_AGENT || "HistoryQuizTools/1.0";

// No article in this catalog should be this obscure, so a lower count means a broken link
// (e.g. "iPhone_(1st_generation)" once recorded 34 views and made the iPhone a deep cut).
// The script refuses to write the file unless you pass --allow-low-views.
const MIN_PLAUSIBLE_ANNUAL_VIEWS = 500;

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
  "ico-12": -22, // Magna Carta (1215) - household name, few people know the year
  "ico-27": -24, // Mona Lisa stolen (1911) - views are for the painting, not the theft
  "ico-29": -12, // Dead Sea Scrolls (1947)
  "con-05": -10, // Pluto (1930) - views are for the (dwarf) planet itself
  "con-12": -18, // First transistor (1947)
  "con-19": -12, // Shinkansen (1964) - views are for the modern network
  "con-24": -12, // Terracotta Army (1974) - easily confused with when it was made
  "con-26": -6,  // Smallpox eradicated (1980) - views are for the disease
  "mod-07": -20, // Gregorian calendar (1582)
  "mod-10": -12, // Don Quixote (1605)
  "mod-18": -16, // Pompeii excavations begin (1748) - views are for the city
  "mod-23": -12, // Rosetta Stone found (1799)
  "mod-26": -16, // The Great Wave (1831)
  "mod-28": -14, // Ada Lovelace's algorithm (1843)
  "mod-29": -12, // Carrington Event (1859)
  "mod-31": -8,  // Meiji Restoration (1868)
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

async function politeFetch(url) {
  let res;
  for (let attempt = 0; attempt < 5; attempt++) {
    await sleep(120);
    res = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" } });
    if (res.status !== 429 && res.status !== 503) return res;
    await sleep((Number(res.headers.get("retry-after")) || 5 * (attempt + 1)) * 1000);
  }
  return res;
}

function titleFromUrl(sourceUrl) {
  return decodeURIComponent(sourceUrl.replace(/^https:\/\/en\.wikipedia\.org\/wiki\//, "")).replace(/_/g, " ");
}

/** Maps each article title to its canonical title, following normalisation and redirects. */
async function resolveCanonicalTitles(titles) {
  const canonical = new Map();
  const unique = [...new Set(titles)];
  for (let i = 0; i < unique.length; i += 50) {
    const batch = unique.slice(i, i + 50);
    const params = new URLSearchParams({
      action: "query",
      titles: batch.join("|"),
      redirects: "1",
      format: "json",
      formatversion: "2",
    });
    const res = await politeFetch(`https://en.wikipedia.org/w/api.php?${params}`);
    if (!res.ok) throw new Error(`Title lookup failed: HTTP ${res.status}`);
    const { query } = await res.json();
    const steps = new Map([...(query.normalized || []), ...(query.redirects || [])].map((r) => [r.from, r.to]));
    const missing = new Set(query.pages.filter((p) => p.missing).map((p) => p.title));
    for (const title of batch) {
      let current = title;
      for (let hop = 0; hop < 5 && steps.has(current); hop++) current = steps.get(current);
      canonical.set(title, missing.has(current) ? null : current);
    }
  }
  return canonical;
}

async function fetchAnnualPageviews(title) {
  const slug = encodeURIComponent(title.replace(/ /g, "_"));
  const url = `https://wikimedia.org/api/rest_v1/metrics/pageviews/per-article/en.wikipedia/all-access/user/${slug}/monthly/2024010100/2024123100`;
  const res = await politeFetch(url);
  if (res.status === 404) return 0; // no recorded views under this title
  if (!res.ok) throw new Error(`Pageviews failed for ${title}: HTTP ${res.status}`);
  const data = await res.json();
  return (data?.items || []).reduce((sum, it) => sum + (it.views || 0), 0);
}

const refresh = process.argv.includes("--refresh");
const canonicalTitles = await resolveCanonicalTitles(ALL.map((ev) => titleFromUrl(ev.sourceUrl)));
const viewsByTitle = new Map();
const problems = [];
const rawViews = {};
const articles = {};

for (const ev of ALL) {
  const linked = titleFromUrl(ev.sourceUrl);
  const canonical = canonicalTitles.get(linked);
  if (!canonical) {
    problems.push(`${ev.id}: article not found: ${ev.sourceUrl}`);
    continue;
  }
  const stored = ERA_CALIBRATION[ev.id];
  const sameArticle = stored && (stored.article ?? linked) === canonical;
  if (!refresh && sameArticle && stored.wikiViews >= MIN_PLAUSIBLE_ANNUAL_VIEWS) {
    rawViews[ev.id] = stored.wikiViews;
    articles[ev.id] = canonical;
    continue;
  }

  // Views are logged under whichever title was requested, so a redirect or an article renamed
  // since 2024 needs both titles counted.
  let views = 0;
  for (const title of new Set([canonical, linked[0].toUpperCase() + linked.slice(1)])) {
    if (!viewsByTitle.has(title)) viewsByTitle.set(title, await fetchAnnualPageviews(title));
    views += viewsByTitle.get(title);
  }
  console.log(`  ${ev.id}: ${views.toLocaleString()} views${canonical === linked ? "" : ` (redirect: "${linked}" -> "${canonical}")`}`);
  if (views < MIN_PLAUSIBLE_ANNUAL_VIEWS) {
    problems.push(`${ev.id}: only ${views} views/year for "${canonical}" (${ev.sourceUrl})`);
  }
  rawViews[ev.id] = views;
  articles[ev.id] = canonical;
}

if (problems.length) {
  console.error(`\nIMPLAUSIBLE PAGEVIEWS (${problems.length}) - check these source links:`);
  for (const p of problems) console.error(`  ! ${p}`);
  if (!process.argv.includes("--allow-low-views")) {
    console.error("Calibration NOT written.");
    process.exit(1);
  }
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
    article: articles[ev.id],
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
console.log("Difficulty tiers (D1<=36, D2 37..64, D3>=65):", counts);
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
