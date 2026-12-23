import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ERA_SOURCE_EVENTS as ALL } from "../server/data/era-events.js";
import { DAILY_THEMES, ERA_THEMES } from "../server/data/era-themes.js";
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
  "anc-17": +20, // Vesuvius / Pompeii 79 CE
  "anc-37": +10, // Gutenberg Printing Press 1440
  "mod-35": +10, // First Modern Olympics 1896
  "mod-36": +14, // Wright Brothers 1903
  "con-03": +20, // Tutankhamun's tomb 1922
  "con-04": +8,  // Penicillin 1928
  "con-15": +14, // Sputnik 1957
  "con-18": +14, // Berlin Wall 1961
  "con-29": +10, // World Wide Web 1989
  "con-31": +10, // Dolly the Sheep 1996
  "con-34": +16, // First iPhone 2007
  "con-38": +10, // First Black Hole Image 2019
  "con-39": +14, // James Webb First Deep Field 2022
  // Expansion packs: famous subject (or broad article), but the year itself is hard to place
  "exp-001": -8, // Cahokia Peaks as North America's Great City (c. 1100 CE)
  "exp-003": -12, // Hollywood Sign Goes Up (1923 CE)
  "exp-004": -14, // Forbidden City Completed in Beijing (1420 CE)
  "exp-013": -16, // Alice's Adventures in Wonderland Published (1865 CE)
  "exp-014": -14, // Venus de Milo Is Carved (c. 125 BCE)
  "exp-019": -8, // Channel Tunnel Links Britain and France (1994 CE)
  "exp-023": -4, // Mickey Mouse Whistles in Steamboat Willie (1928 CE)
  "exp-025": -24, // Dutch Crew Sights the Statues of Rapa Nui (1722 CE)
  "exp-029": -6, // Darius Founds Persepolis (c. 518 BCE)
  "exp-030": -12, // Lighthouse of Alexandria Lit (c. 280 BCE)
  "exp-031": -8, // Molasses Flood Engulfs Boston (1919 CE)
  "exp-032": -18, // Bayer Trademarks Aspirin (1899 CE)
  "exp-036": -8, // Suez Canal Opens (1869 CE)
  "exp-046": -8, // Typhoid Mary Tracked Down in New York (1907 CE)
  "exp-048": -12, // Dickens Publishes A Christmas Carol (1843 CE)
  "exp-058": -10, // Spirited Away Opens in Japan (2001 CE)
  "exp-060": -10, // Parker Brothers Starts Selling Monopoly (1935 CE)
  "exp-063": -12, // Barbie Doll Debuts at the New York Toy Fair (1959 CE)
  "exp-065": -14, // Voyager 1 Enters Interstellar Space (2012 CE)
  "exp-083": -14, // Dome of the Rock Completed (c. 691 CE)
  "exp-086": -12, // Dungeons & Dragons Goes on Sale (1974 CE)
  "exp-087": -18, // First Emperor Joins Up the Great Wall (c. 221 BCE)
  "exp-090": -16, // Library of Alexandria Founded (c. 283 BCE)
  "exp-091": -6, // Empire State Building Opens (1931 CE)
  "exp-093": -6, // Bhopal Gas Leak Kills Thousands (1984 CE)
  "exp-098": -20, // Michelangelo's David Unveiled (1504 CE)
  "exp-099": -12, // Van Gogh Paints The Starry Night (1889 CE)
  "exp-103": -8, // Tokugawa Ieyasu Triumphs at Sekigahara (1600 CE)
  "exp-104": -12, // Archimedes' War Machines Defend Syracuse (c. 212 BCE)
  "exp-107": -10, // Virgil's Unfinished Aeneid Saved From the Fire (19 BCE)
  "exp-110": -6, // Vasco da Gama Reaches India by Sea (1498 CE)
  "exp-111": -6, // Great Mosque of Djenné Rebuilt in Mud (1907 CE)
  "exp-116": -10, // Burj Khalifa Opens as World's Tallest Building (2010 CE)
  "exp-122": -6, // Galen Dazzles Rome With Anatomy Shows (162 CE)
  "exp-125": -14, // Florence Nightingale Arrives in the Crimean War (1854 CE)
  "exp-127": -22, // Excavations Begin at Göbekli Tepe (1995 CE)
  "exp-128": -24, // William Herschel Discovers Uranus (1781 CE)
  "exp-130": -10, // Chinua Achebe Publishes Things Fall Apart (1958 CE)
  "exp-131": -14, // Jane Goodall Begins Studying Chimpanzees (1960 CE)
  "exp-135": -8, // Hippocratic Physicians Swear an Oath (c. 400 BCE)
  "exp-137": -6, // Chess's Ancestor Emerges in India (c. 600 CE)
  "exp-139": -20, // Marie and Pierre Curie Discover Radium (1898 CE)
  "exp-147": -8, // Thutmose Sculpts the Bust of Nefertiti (c. 1345 BCE)
  "exp-149": -8, // Amelia Earhart Disappears (1937 CE)
  "exp-150": -6, // Mesoamerica's First Known Ball Court Is Built (c. 1400 BCE)
  "exp-151": -20, // Builders Begin the Tower of Pisa (1173 CE)
  "exp-157": -12, // eBay Sells Its First Item, a Broken Laser Pointer (1995 CE)
  "exp-158": -26, // Genghis Khan Unites the Mongols (1206 CE)
  "exp-159": -4, // Lalibela's Churches Carved From Solid Rock (c. 1200 CE)
  "exp-165": -12, // Harper Lee Publishes To Kill a Mockingbird (1960 CE)
  "exp-166": -12, // Two Jumbo Jets Collide at Tenerife (1977 CE)
  "exp-168": -16, // One Hundred Years of Solitude Published (1967 CE)
  "exp-171": -16, // Colosseum Opens With 100 Days of Games (80 CE)
  "exp-176": -24, // Rabindranath Tagore Wins the Nobel Prize (1913 CE)
  "exp-183": -14, // CN Tower Opens in Toronto (1976 CE)
  "exp-184": -8, // Mozart's Magic Flute Premieres (1791 CE)
  "exp-185": -6, // First Text Message Sent (1992 CE)
  "exp-191": -12, // Bram Stoker Publishes Dracula (1897 CE)
  "exp-195": -22, // Last Confirmed Sighting of a Dodo (1662 CE)
  "exp-196": -24, // First Coca-Cola Sold in Atlanta (1886 CE)
  "exp-198": -12, // Marco Polo Sets Off for China (1271 CE)
  "exp-200": -18, // Work Ends on Mount Rushmore (1941 CE)
  "exp-203": -14, // Chaucer Begins The Canterbury Tales (c. 1387 CE)
  "exp-204": -4, // Napoleon Defeated at Waterloo (1815 CE)
  "exp-205": -4, // Potato Blight Triggers Ireland's Great Famine (1845 CE)
  "exp-208": -22, // Indus Valley Civilization Announced to the World (1924 CE)
  "exp-212": -12, // Petronas Towers Crowned World's Tallest (1998 CE)
  "exp-215": -10, // Charlemagne Crowned Emperor in Rome (800 CE)
  "exp-219": -22, // Neptune Found by Mathematics (1846 CE)
  "exp-222": -6, // Orwell Publishes Nineteen Eighty-Four (1949 CE)
  "exp-225": -20, // Statue of Liberty Dedicated (1886 CE)
  "exp-226": -14, // Edvard Munch Paints The Scream (1893 CE)
  "exp-242": -8, // Wright's Guggenheim Museum Opens (1959 CE)
  "exp-254": -8, // Abu Simbel Temples Rescued From the Nile (1968 CE)
  "exp-257": -12, // Hassan II Mosque Rises Over the Atlantic (1993 CE)
  "exp-263": -8, // Brasília Inaugurated as Brazil's Capital (1960 CE)
  "exp-264": -6, // Sequoyah Completes the Cherokee Syllabary (1821 CE)
  "exp-268": -10, // India Unveils the Statue of Unity (2018 CE)
  "exp-271": -24, // Stonehenge's Giant Sarsens Are Raised (c. 2500 BCE)
  "exp-274": -12, // Mary Shelley Publishes Frankenstein (1818 CE)
  "exp-276": -28, // Big Ben Rings Out for the First Time (1859 CE)
  "exp-277": -6, // Tolkien Publishes The Hobbit (1937 CE)
  "exp-288": -8, // Plague of Justinian Reaches Constantinople (c. 541 CE)
  "exp-295": -32, // Richard Owen Coins the Word 'Dinosaur' (1842 CE)
  "exp-298": -6, // Last Known Tasmanian Tiger Dies (1936 CE)
  "exp-300": -6, // James Naismith Invents Basketball (1891 CE)
  "exp-301": -14, // Vermeer Paints Girl with a Pearl Earring (c. 1665 CE)
  "exp-302": -14, // Brooklyn Bridge Opens (1883 CE)
  "exp-305": -14, // Piazzi Discovers Ceres (1801 CE)
  "exp-308": -12, // Borobudur Temple Completed on Java (c. 825 CE)
  "exp-310": -6, // Hadrian Orders a Wall Across Britain (122 CE)
  "exp-312": -12, // Linnaeus Publishes His System of Nature (1735 CE)
  "exp-318": -24, // Huygens Spots Saturn's Moon Titan (1655 CE)
  "exp-321": -26, // First Stone Laid for the Sagrada Família (1882 CE)
  "exp-328": -22, // Burckhardt Rediscovers Petra (1812 CE)
  "exp-331": -14, // Schliemann Unearths 'Priam's Treasure' at Troy (1873 CE)
  "exp-332": -12, // Dutch East India Company Founded (1602 CE)
  "exp-333": -16, // Justinian Dedicates the Hagia Sophia (537 CE)
  "exp-338": -18, // Neuschwanstein Castle Opens to Tourists (1886 CE)
  "exp-343": -26, // Ray Kroc Opens His First McDonald's (1955 CE)
  "exp-347": -10, // Viagra Approved in the United States (1998 CE)
  "exp-349": -20, // Bob Dylan Wins the Literature Nobel (2016 CE)
  "exp-350": -8, // Botticelli Paints The Birth of Venus (c. 1485 CE)
  "exp-352": -6, // The Wizard of Oz Premieres in Hollywood (1939 CE)
  "exp-356": -10, // Bitcoin's First Block Is Mined (2009 CE)
  "exp-361": -8, // Parthenon Dedicated in Athens (c. 438 BCE)
  "exp-364": -12, // SS Edmund Fitzgerald Lost on Lake Superior (1975 CE)
  "exp-365": -20, // Toni Morrison Wins the Nobel Prize (1993 CE)
  "exp-372": -4, // Rosa Parks Refuses to Give Up Her Bus Seat (1955 CE)
  "exp-375": -16, // Standard Epic of Gilgamesh Compiled (c. 1200 BCE)
  "exp-376": -6, // Sophocles Stages Oedipus Rex (c. 429 BCE)
  "exp-377": -8, // Nan Madol Built on a Coral Reef (c. 1180 CE)
  "exp-383": -22, // Chinese Scribes Log Halley's Comet (240 BCE)
  // Expansion packs: well-known or very recent date behind a modest article
  "exp-012": +18, // Britain Votes to Leave the European Union (2016 CE)
  "exp-020": +6, // Richard III Found Under a Parking Lot (2012 CE)
  "exp-035": +10, // Hiram Bingham Is Led to Machu Picchu (1911 CE)
  "exp-061": +12, // Alexander Graham Bell Makes the First Phone Call (1876 CE)
  "exp-078": +6, // Athenians Win the Battle of Marathon (490 BCE)
  "exp-097": +26, // Wall Street Crash (1929 CE)
  "exp-100": +4, // Domesday Book Surveys England (1086 CE)
  "exp-142": +10, // First Space Shuttle Blasts Off (1981 CE)
  "exp-160": +12, // Pluto Loses Its Planet Status (2006 CE)
  "exp-172": +22, // Mao Proclaims the People's Republic of China (1949 CE)
  "exp-174": +6, // Apple Introduces the Macintosh (1984 CE)
  "exp-207": +16, // Grand Egyptian Museum Opens Beside the Pyramids (2025 CE)
  "exp-249": +10, // Lindbergh Flies Solo Across the Atlantic (1927 CE)
  "exp-303": +4, // Einstein Presents General Relativity (1915 CE)
  "exp-326": +12, // Normans Win the Battle of Hastings (1066 CE)
  "exp-336": +10, // Shackleton's Endurance Found Under the Ice (2022 CE)
  "exp-339": +6, // Copernicus Publishes His Sun-Centered Cosmos (1543 CE)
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

  // Datability calibration: household anchors carry `datability`, everything else `difficulty`
  if (ev.datability) {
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
const mid = Math.max(0, Math.floor(rows.length / 2) - 7);
for (const r of rows.slice(mid, mid + 15)) {
  console.log(`  [${String(r.score).padStart(2)}] D${r.d} ${r.id} | ${r.title} (${r.year}) — ${r.views.toLocaleString()} views`);
}
console.log("\n--- HARDEST 20 (R4/R5 Deep Cuts) ---");
for (const r of rows.slice(-20)) {
  console.log(`  [${String(r.score).padStart(2)}] D${r.d} ${r.id} | ${r.title} (${r.year}) — ${r.views.toLocaleString()} views`);
}

// Every Daily needs easy openers and hard closers, so each theme should cover the whole scale
console.log("\n--- SPREAD PER THEME (events scoring 1-20 / 21-40 / 41-60 / 61-80 / 81-100) ---");
for (const theme of DAILY_THEMES) {
  const scores = rows.filter((r) => ERA_THEMES[r.id]?.includes(theme)).map((r) => r.score);
  const bands = [0, 0, 0, 0, 0];
  for (const score of scores) bands[Math.min(4, Math.floor((score - 1) / 20))]++;
  console.log(`  ${theme.padEnd(30)} ${String(scores.length).padStart(3)} events  ${bands.join(" / ")}`);
}
