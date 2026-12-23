import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ERA_EVENTS } from "../server/data/era-events.js";
import { ERA_MEDIA } from "../server/data/era-media.js";

// Usage:
//   node scripts/fetch-era-media.mjs                 only events with no media yet
//   node scripts/fetch-era-media.mjs --only=a,b      refetch specific event ids
//   node scripts/fetch-era-media.mjs --refresh       refetch everything (alias: --all)
//   node scripts/fetch-era-media.mjs --verify        just check every stored URL returns an image
//
// Lead images and file details are requested in batches of up to 50 titles, so hundreds of events
// take a couple of dozen API calls. Only events whose lead image is unusable need their own requests.

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_FILE = path.join(__dirname, "..", "server", "data", "era-media.js");

const UA = process.env.WIKI_USER_AGENT || "HistoryQuizTools/1.0";
const WIKIPEDIA_API = "https://en.wikipedia.org/w/api.php";
const COMMONS_API = "https://commons.wikimedia.org/w/api.php";
const REQUEST_GAP_MS = 400;
const BATCH_SIZE = 50; // MediaWiki's limit for anonymous clients
const IMAGE_WIDTH = 960;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** One request at a time, politely spaced, honouring Wikimedia's Retry-After on 429/503. */
async function politeFetch(url, options = {}) {
  let res;
  for (let attempt = 0; attempt < 6; attempt++) {
    await sleep(REQUEST_GAP_MS);
    res = await fetch(url, { ...options, headers: { "User-Agent": UA, ...options.headers } });
    if (res.status !== 429 && res.status !== 503) return res;
    await sleep((Number(res.headers.get("retry-after")) || 10 * (attempt + 1)) * 1000);
  }
  return res;
}

async function apiQuery(api, params) {
  const body = new URLSearchParams({ action: "query", format: "json", formatversion: "2", ...params });
  // POST keeps long title batches clear of URL length limits
  const res = await politeFetch(api, { method: "POST", body });
  if (!res.ok) throw new Error(`${api} failed: HTTP ${res.status}`);
  return (await res.json()).query || {};
}

function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

// Hand-picked Commons files for events whose article image was a spoiler (printed year, dated map),
// misleading, non-free, or graphic. Each was checked by eye: no readable dates.
const CURATED_COMMONS_FILES = {
  "ico-10": { file: "Charles Darwin seated crop.jpg", alt: "Charles Darwin" },
  "ico-11": { file: "J. K. Rowling 2010.jpg", alt: "J. K. Rowling" },
  "ico-21": { file: "Polio vaccine, 1956 (16635529011).jpg", alt: "Children lining up for polio vaccine injections" },
  "ico-22": { file: "BerlinWall-BrandenburgGate.jpg", alt: "Crowds at the Berlin Wall and Brandenburg Gate" },
  "ico-24": { file: "Declaration of Independence (1819), by John Trumbull.jpg", alt: "Declaration of Independence, by John Trumbull" },
  "ico-26": { file: "Star Wars - Darth Vader.jpg", alt: "Darth Vader costume" },
  "anc-04": { file: "Woolly mammoth model Royal BC Museum in Victoria.jpg", alt: "Woolly mammoth model, Royal BC Museum" },
  "anc-13": { file: "RosettaStoneDetail.jpg", alt: "Hieroglyphs carved into the Rosetta Stone" },
  "anc-22": { file: "MtCleveland ISS013-E-24184.jpg", alt: "Volcanic ash plume seen from orbit" },
  "anc-32": { file: "00 0524 Te Aurere, ein Doppelrumpf-Kanu (Waka Hourua) der Maoris.jpg", alt: "Te Aurere, a modern double-hulled voyaging canoe (waka hourua)" },
  "mod-10": { file: "Don Quijote Illustration by Gustave Dore VII.jpg", alt: "Don Quixote and the windmill, by Gustave Doré" },
  "mod-23": { file: "Rosetta Stone.JPG", alt: "The Rosetta Stone in the British Museum" },
  "mod-28": { file: "Ada Lovelace portrait.jpg", alt: "Ada Lovelace" },
  "mod-29": { file: "Magnificent CME Erupts on the Sun - August 31.jpg", alt: "A solar eruption" },
  "mod-30": { file: "Metropolitan Railway, Praed Street Junction.jpg", alt: "Metropolitan Railway steam train at Praed Street Junction" },
  "mod-35": { file: "Games of the I Olympiad, Panathenaic Stadium, Athens, Greece - DPLA - 8c8f5be2734a5c18237a4c2b9a730e69.jpg", alt: "Panathenaic Stadium during the first modern Olympics" },
  "mod-38": { file: "Aan de Zuidpool - p1913-160.jpg", alt: "Amundsen's team at the South Pole" },
  "mod-40": { file: "Arthur Stanley Eddington.jpg", alt: "Arthur Eddington" },
  "con-20": { file: "Aankomst Dr. Chris Barnard op Schiphol. Hier tijdens persconferentie, Bestanddeelnr 921-3308.jpg", alt: "Surgeon Christiaan Barnard at a press conference" },
  "con-26": { file: "Fighting smallpox in Niger, 1969.jpg", alt: "Smallpox vaccination campaign in Niger" },
  "con-30": { file: "Nelson Mandela-2008 (edit).jpg", alt: "Nelson Mandela" },
  "con-32": { file: "N502it.jpg", alt: "NTT DoCoMo i-mode phone" },
  "exp-021": { file: "Supermarket check out.JPG", alt: "Supermarket checkout" },
  "exp-033": { file: "Romulus Augustulus and Odoacer.jpg", alt: "Romulus Augustulus resigns the crown" },
  "exp-057": { file: "Moon South Pole.jpg", alt: "The Moon's south pole region" },
  "exp-062": { file: "Dimorphos from DART aprox. 3 sec before impact.jpg", alt: "Asteroid Dimorphos seconds before impact" },
  "exp-069": { file: "Louisianatransfer exposition1904 (cropped).jpg", alt: "Flag ceremony marking the transfer of Louisiana" },
  "exp-077": { file: "Аркаим 2015.jpg", alt: "Site of Arkaim, a Sintashta fortified settlement" },
  "exp-088": { file: "COVID-19 mass vaccination in Ratina, Tampere, Finland.jpg", alt: "COVID-19 vaccination center" },
  "exp-108": { file: "DC-10-30 resting on its tail due to Pinatubo ashfall.jpg", alt: "Airliner tipped onto its tail by the weight of volcanic ash" },
  "exp-119": { file: "Views of the LHC tunnel sector 3-4, tirage 2.jpg", alt: "Tunnel of the Large Hadron Collider" },
  "exp-130": { file: "Chinua Achebe, 1966.jpg", alt: "Chinua Achebe" },
  "exp-132": { file: "NectaneboI-Stele.png", alt: "Stele of Nectanebo I from Heracleion" },
  "exp-138": { file: "Allen Lane.jpg", alt: "Allen Lane, founder of Penguin Books" },
  "exp-144": { file: "Sutton Hoo helmet reconstructed.jpg", alt: "Replica of the Sutton Hoo helmet" },
  "exp-161": { file: "Ganges River Delta, Bangladesh, India.jpg", alt: "The Ganges Delta from space" },
  "exp-163": { file: "KatrinaNewOrleansFlooded edit2.jpg", alt: "New Orleans under water after Hurricane Katrina" },
  "exp-173": { file: "Corazon Aquino inauguration.jpg", alt: "Corazon Aquino takes the oath of office" },
  "exp-174": { file: "Macintosh 128k transparency.png", alt: "Macintosh 128K" },
  "exp-182": { file: "Icsi.JPG", alt: "Egg cell being fertilized under a microscope" },
  "exp-193": { file: "Pixaranimationstudios.jpg", alt: "Pixar Animation Studios" },
  "exp-202": { file: "Manproposesgoddisposes.jpg", alt: "Man Proposes, God Disposes, by Edwin Landseer" },
  "exp-204": { file: "Scotland Forever!.jpg", alt: "Scotland Forever!, by Elizabeth Thompson" },
  "exp-208": { file: "IndusValleySeals.JPG", alt: "Seals of the Indus Valley Civilization" },
  "exp-210": { file: "Relief of Hatshepsut's expedition to the Land of Punt by Σταύρος.jpg", alt: "Relief of Hatshepsut's expedition to Punt" },
  "exp-216": { file: "KnossosNorthEntranceCropped.jpg", alt: "North entrance of the palace of Knossos" },
  "exp-217": { file: "Logitech F710, forward.jpg", alt: "Video game controller of the type used to steer the Titan" },
  "exp-221": { file: "Der Anschlag von Luthers 95 Thesen.jpg", alt: "Luther posting his Ninety-five Theses" },
  "exp-226": { file: "Edvard Munch - The Scream - Google Art Project.jpg", alt: "The Scream, by Edvard Munch" },
  "exp-236": { file: "AmazonKindleUser2.jpg", alt: "Amazon Kindle" },
  "exp-238": { file: "Anne Frank lacht naar de schoolfotograaf.jpg", alt: "Anne Frank" },
  "exp-241": { file: "Suffragists Parade Down Fifth Avenue, 1917.JPG", alt: "Suffragists parading in New York" },
  "exp-244": { file: "Woodstock redmond stage.JPG", alt: "The stage at Woodstock" },
  "exp-258": { file: "Felix Baumgartner 2013.jpg", alt: "Felix Baumgartner" },
  "exp-259": { file: "Asymmetric Ashes (artist's impression).jpg", alt: "Artist's impression of an exploding white dwarf" },
  "exp-262": { file: "Ptolemy 16century.jpg", alt: "Ptolemy, as imagined by a later artist" },
  "exp-269": { file: "Homo sapiens neanderthalensis-Mr. N.jpg", alt: "Reconstruction of a Neanderthal man" },
  "exp-270": { file: "AssyrianWarship.jpg", alt: "Relief of a warship built by Phoenicians" },
  "exp-277": { file: "J. R. R. Tolkien, ca. 1925.jpg", alt: "J. R. R. Tolkien" },
  "exp-289": { file: "Killing the Scholars, Burning the Books.jpg", alt: "Killing the Scholars, Burning the Books" },
  "exp-291": { file: "Coca-Cola Glas mit Eis.jpg", alt: "A glass of cola with ice" },
  "exp-292": { file: "SatyajitRay.jpg", alt: "Satyajit Ray" },
  "exp-297": { file: "Dhauli Shanti Stupa, Bhubaneswar.jpg", alt: "Shanti Stupa at Dhauli, near the Kalinga battlefield" },
  "exp-301": { file: "Meisje met de parel.jpg", alt: "Girl with a Pearl Earring, by Johannes Vermeer" },
  "exp-303": { file: "Einstein 1921 by F Schmutzer - restoration.jpg", alt: "Albert Einstein" },
  "exp-307": { file: "Ljubljana Marshes Wheel with axle (oldest wooden wheel yet discovered).jpg", alt: "Ljubljana Marshes Wheel" },
  "exp-329": { file: "PortVilaLapita.jpg", alt: "Lapita pottery in Port Vila, Vanuatu" },
  "exp-340": { file: "Harare secondst.jpg", alt: "Second Street in Harare" },
  "exp-341": { file: "Medinet Habu Ramses III. Tempel Nordostwand Abzeichnung 01.jpg", alt: "Relief of Ramesses III fighting the Sea Peoples" },
  "exp-346": { file: "Bong Joon-ho 2017.jpg", alt: "Director Bong Joon Ho" },
  "exp-351": { file: "Potala Palace, August 2009.jpg", alt: "The Potala Palace in Lhasa" },
  "exp-352": { file: "Dorothy's Ruby Slippers, Wizard of Oz 1938.jpg", alt: "Dorothy's ruby slippers" },
  "exp-354": { file: "Jupiter showing SL9 impact sites.jpg", alt: "Dark impact scars on Jupiter" },
  "exp-358": { file: "Gas Stealers Beware 1974.jpg", alt: "Sign warning off gasoline thieves" },
  "exp-362": { file: "Dan Brown bookjacket cropped.jpg", alt: "Dan Brown" },
  "exp-367": { file: "VHS-cassette.jpg", alt: "VHS videocassette" },
  "exp-374": { file: "The angel of death striking a door during the plague of Rome Wellcome V0010664.jpg", alt: "The angel of death striking a door during a plague of Rome" },
  "exp-381": { file: "Elizabeth Cady Stanton and Susan B. Anthony.jpg", alt: "Elizabeth Cady Stanton and Susan B. Anthony" },
};

const FALLBACK_SLUGS = {
  "mod-08": "Timbuktu",
  "mod-24": "Steel_and_tin_cans",
  "anc-09": "Lydian_stater",
  "anc-10": "Solar_eclipse",
  "mod-05": "Small_Wild_Goose_Pagoda",
  "mod-17": "Ghost_forest",
  "mod-25": "Mount_Tambora",
  "con-04": "Alexander_Fleming",
  "con-13": "Photo_51",
  "con-19": "0_Series_Shinkansen",
  "con-21": "Interface_Message_Processor",
  "con-29": "NeXTcube",
  "con-35": "Svalbard_Global_Seed_Vault",
  "ico-06": "Panama_Canal_locks",
  "ico-13": "Me_at_the_zoo",
  "ico-18": "DNA_sequencing",
};

const FORCE_MEDIA_LIST_IDS = new Set([
  "con-35",
  "ico-06",
  "ico-13",
  "ico-18",
  "anc-09",
  "anc-10",
  "mod-05",
  "mod-17",
  "mod-25",
  "con-04",
  "con-13",
  "con-19",
  "con-21",
  "con-29",
]);

const BANNED_FILENAME_PARTS = [
  // Not a picture of the event
  "flag_of_", "coat_of_arms", "seal_of_", "locator_map", "location_map", "_map.", "_map_", "-map.",
  "map_of_", "commons-logo", "logo_", "_logo", "logo.", "wordmark", "ambox", "icon", "diagram", "chart",
  "signature", "subduction", "codepage", "interface,_showing", "chrome_on_", "labelled",
  "penicillin-g_3d", "1816_summer", "kingdom_of_lydia", "colombusmap",
  // Likely to print the date
  "title_page", "titlepage", "title-page", "frontispiece", "poster", "cover", "stamp", "coin_18", "coin_19",
  "coin_20", "newspaper", "front_page", "plaque", "banknote", "timeline",
  // Graphic
  "corpse", "autopsy", "cadaver", "lesion", "burn_victim", "dead_bod",
];

/** True when the event's own year appears in the filename as a standalone number. */
function filenameLeaksYear(name, year) {
  return Math.abs(year) >= 100 && new RegExp(`(?<!\\d)${Math.abs(year)}(?!\\d)`).test(name);
}

function isGoodImage(file, w, h, eventYear) {
  if (!file) return false;
  const lower = file.toLowerCase().replace(/ /g, "_");
  if (!/\.(jpe?g|png|webp|tiff?)$/.test(lower)) return false;
  if (BANNED_FILENAME_PARTS.some((b) => lower.includes(b))) return false;
  if (filenameLeaksYear(lower, eventYear)) return false;
  if (w && h && (w < 240 || h < 180)) return false;
  if (w && h && (w / h > 3.2 || h / w > 2.6)) return false;
  return true;
}

function cleanUrl(u) {
  return String(u || "").split("?")[0];
}

const fileKey = (name) => name.replace(/^File:/i, "").replace(/_/g, " ").trim();

const fileInfoCache = new Map();

/** Loads size, rendered URL and licence for many files at once. */
async function loadFileInfo(api, names) {
  const wanted = [...new Set(names.map(fileKey))].filter((n) => !fileInfoCache.has(n));
  for (const batch of chunk(wanted, BATCH_SIZE)) {
    const { pages = [], normalized = [], redirects = [] } = await apiQuery(api, {
      titles: batch.map((n) => `File:${n}`).join("|"),
      prop: "imageinfo",
      iiprop: "url|size|mime|extmetadata",
      iiextmetadatafilter: "Artist|LicenseShortName",
      iiurlwidth: String(IMAGE_WIDTH),
      redirects: "1",
    });
    const steps = new Map([...normalized, ...redirects].map((r) => [r.from, r.to]));
    const byTitle = new Map(pages.map((p) => [p.title, p.imageinfo?.[0] || null]));
    for (const name of batch) {
      let title = `File:${name}`;
      for (let hop = 0; hop < 5 && steps.has(title); hop++) title = steps.get(title);
      fileInfoCache.set(name, byTitle.get(title) || null);
    }
  }
}

function describeCredit(info) {
  const artist = String(info.extmetadata?.Artist?.value || "")
    .replace(/<[^>]*>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .replace(/^(Unknown author|Unknown)\1$/, "$1") // Commons nests a hidden copy of the label
    .trim();
  const license = info.extmetadata?.LicenseShortName?.value;
  return [artist.length <= 60 ? artist : "", license].filter(Boolean).join(", ");
}

function mediaFromFile(info, alt) {
  const credit = describeCredit(info);
  return {
    imageUrl: cleanUrl(info.width > IMAGE_WIDTH || !/^image\/(jpeg|png|webp|gif)$/.test(info.mime) ? info.thumburl : info.url),
    imageAlt: alt,
    imageCredit: `Wikimedia Commons · ${alt}${credit ? ` (${credit})` : ""}`,
  };
}

const usedUrls = new Set();

/** First file in the list that is usable for this event and not already another event's image. */
async function firstGoodFile(api, names, ev) {
  const plausible = names.filter((n) => isGoodImage(fileKey(n), 0, 0, ev.year)).slice(0, BATCH_SIZE);
  await loadFileInfo(api, plausible);
  for (const name of plausible) {
    const info = fileInfoCache.get(fileKey(name));
    if (!info || !isGoodImage(fileKey(name), info.width, info.height, ev.year)) continue;
    if (/fair use|non-?free/i.test(info.extmetadata?.LicenseShortName?.value || "")) continue;
    const media = mediaFromFile(info, ev.sourceTitle || ev.title);
    if (usedUrls.has(media.imageUrl)) continue;
    return media;
  }
  return null;
}

const slugOf = (ev) => ev.sourceUrl.replace(/^https:\/\/en\.wikipedia\.org\/wiki\//, "");
const titleOf = (slug) => decodeURIComponent(slug).replace(/_/g, " ");

/** Articles to take an image from, best first. */
function articleSlugs(ev) {
  const fallback = FALLBACK_SLUGS[ev.id];
  if (!fallback) return [slugOf(ev)];
  return FORCE_MEDIA_LIST_IDS.has(ev.id) ? [fallback, slugOf(ev)] : [slugOf(ev), fallback];
}

/** Maps article titles to the filename of their (free) lead image. */
async function loadLeadImages(titles) {
  const lead = new Map();
  for (const batch of chunk([...new Set(titles)], BATCH_SIZE)) {
    const { pages = [], normalized = [], redirects = [] } = await apiQuery(WIKIPEDIA_API, {
      titles: batch.join("|"),
      prop: "pageimages|info",
      piprop: "name|thumbnail",
      pithumbsize: "900",
      pilimit: String(BATCH_SIZE),
      redirects: "1",
    });
    const steps = new Map([...normalized, ...redirects].map((r) => [r.from, r.to]));
    const byTitle = new Map(pages.map((p) => [p.title, p.pageimage || null]));
    for (const title of batch) {
      let current = title;
      for (let hop = 0; hop < 5 && steps.has(current); hop++) current = steps.get(current);
      lead.set(title, byTitle.get(current) || null);
    }
  }
  return lead;
}

/** Slow path for one event: other pictures in the article, then a Commons search. */
async function findFallbackMedia(ev) {
  for (const slug of articleSlugs(ev)) {
    const res = await politeFetch(`https://en.wikipedia.org/api/rest_v1/page/media-list/${slug}`, {
      headers: { Accept: "application/json" },
    });
    const items = res.ok ? (await res.json()).items || [] : [];
    const names = items
      .filter((it) => it.type === "image" && it.title)
      .map((it) => it.title)
      // Photographs are usually .jpg, charts and screenshots .png
      .sort((a, b) => Number(!/\.jpe?g$/i.test(a)) - Number(!/\.jpe?g$/i.test(b)));
    const media = await firstGoodFile(WIKIPEDIA_API, names, ev);
    if (media) return media;
  }

  const { pages = [] } = await apiQuery(COMMONS_API, {
    generator: "search",
    gsrsearch: `${ev.sourceTitle || ev.title} filetype:bitmap`,
    gsrnamespace: "6",
    gsrlimit: "20",
  });
  const names = pages.sort((a, b) => a.index - b.index).map((p) => p.title);
  return firstGoodFile(COMMONS_API, names, ev);
}

const args = process.argv.slice(2);

/**
 * Requests every stored URL. Wikimedia rate-limits files its caches haven't seen (Retry-After is
 * often 10 minutes), so throttled files are confirmed through the API instead of being hammered.
 */
async function verifyMedia() {
  let bad = 0;
  const complain = (id, why) => {
    bad++;
    console.error(`  ! ${id}: ${why}`);
  };
  const throttled = [];
  for (const ev of ERA_EVENTS) {
    if (!ev.media) {
      complain(ev.id, "no media");
      continue;
    }
    const url = ev.media.imageUrl;
    const file = decodeURIComponent(url.split("/").pop());
    if (filenameLeaksYear(file, ev.year)) complain(ev.id, `filename contains the year: ${file}`);
    await sleep(REQUEST_GAP_MS);
    const res = await fetch(url, { method: "HEAD", headers: { "User-Agent": UA } });
    if (res.status === 429 || res.status === 503) {
      throttled.push({ ev, url });
      continue;
    }
    const type = res.headers.get("content-type") || "";
    if (!res.ok || !type.startsWith("image/")) complain(ev.id, `${res.status} ${type} ${url}`);
  }

  // A thumbnail URL is ".../thumb/a/ab/<file>/960px-<file>"; both forms contain "/a/ab/<file>"
  const storagePath = (url) => decodeURIComponent(url).match(/\/[0-9a-f]\/[0-9a-f]{2}\/[^/]+/)?.[0];
  const nameOf = (url) => storagePath(url)?.split("/").pop() || "";
  await loadFileInfo(WIKIPEDIA_API, throttled.map(({ url }) => nameOf(url)).filter(Boolean));
  for (const { ev, url } of throttled) {
    const info = fileInfoCache.get(fileKey(nameOf(url)));
    if (!info || storagePath(cleanUrl(info.url)) !== storagePath(url)) complain(ev.id, `file not found: ${url}`);
  }
  console.log(
    `Verified ${ERA_EVENTS.length} image URLs (${throttled.length} throttled, checked via the API instead), ${bad} problems.`
  );
  return bad === 0;
}

if (args.includes("--verify")) process.exit((await verifyMedia()) ? 0 : 1);

const only = args.find((a) => a.startsWith("--only="))?.slice(7).split(",").filter(Boolean);
const refresh = args.includes("--refresh") || args.includes("--all");
const targets = ERA_EVENTS.filter((ev) => (only ? only.includes(ev.id) : refresh || !ERA_MEDIA[ev.id]));
const targetIds = new Set(targets.map((ev) => ev.id));

const found = new Map();
for (const ev of ERA_EVENTS) {
  if (ERA_MEDIA[ev.id] && !targetIds.has(ev.id)) usedUrls.add(ERA_MEDIA[ev.id].imageUrl);
}
function accept(ev, media) {
  if (!media) return false;
  usedUrls.add(media.imageUrl);
  found.set(ev.id, media);
  return true;
}

// 1. Hand-picked files
const curated = targets.filter((ev) => CURATED_COMMONS_FILES[ev.id]);
await loadFileInfo(COMMONS_API, curated.map((ev) => CURATED_COMMONS_FILES[ev.id].file));
for (const ev of curated) {
  const { file, alt } = CURATED_COMMONS_FILES[ev.id];
  const info = fileInfoCache.get(fileKey(file));
  if (info) accept(ev, mediaFromFile(info, alt));
}

// 2. Lead image of each article, in batches
const uncurated = targets.filter((ev) => !CURATED_COMMONS_FILES[ev.id]);
const lead = await loadLeadImages(uncurated.map((ev) => titleOf(articleSlugs(ev)[0])));
await loadFileInfo(WIKIPEDIA_API, [...lead.values()].filter(Boolean));
const needFallback = [];
for (const ev of uncurated) {
  const name = lead.get(titleOf(articleSlugs(ev)[0]));
  if (!accept(ev, name ? await firstGoodFile(WIKIPEDIA_API, [name], ev) : null)) needFallback.push(ev);
}
console.log(`${found.size} images from ${targets.length} events in batches; ${needFallback.length} need a closer look`);

// 3. Everything else, one event at a time
const missing = [];
for (const ev of needFallback) {
  const media = await findFallbackMedia(ev).catch((err) => console.error(`  ${ev.id}: ${err.message}`));
  if (accept(ev, media)) console.log(`  ${ev.id} (fallback): ${decodeURIComponent(media.imageUrl.split("/").pop())}`);
  else missing.push(`${ev.id}: ${ev.title} (${ev.sourceUrl})`); // keeps any existing image
}
for (const ev of curated) if (!found.has(ev.id)) missing.push(`${ev.id}: curated file not found`);

const mediaMap = {};
for (const ev of ERA_EVENTS) {
  const media = found.get(ev.id) || ERA_MEDIA[ev.id];
  if (media) mediaMap[ev.id] = media;
}
const content = `// Curated Wikimedia Commons artwork & historical photography for Era events.\n// Generated from verified Wikipedia article sources.\n\nexport const ERA_MEDIA = ${JSON.stringify(mediaMap, null, 2)};\n`;
fs.writeFileSync(OUT_FILE, content, "utf8");

console.log(`Fetched ${found.size}; media for ${Object.keys(mediaMap).length}/${ERA_EVENTS.length} events -> ${OUT_FILE}`);
if (missing.length) {
  console.error(`Failed to fetch (${missing.length}):`);
  for (const m of missing) console.error("  -", m);
  process.exit(1);
}
