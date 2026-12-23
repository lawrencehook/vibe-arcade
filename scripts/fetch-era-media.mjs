import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ERA_EVENTS } from "../server/data/era-events.js";
import { ERA_MEDIA } from "../server/data/era-media.js";

// Usage:
//   node scripts/fetch-era-media.mjs                 only events with no media yet
//   node scripts/fetch-era-media.mjs --only=a,b      refetch specific event ids
//   node scripts/fetch-era-media.mjs --all           refetch everything
//   node scripts/fetch-era-media.mjs --verify        just check every stored URL returns 200

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_FILE = path.join(__dirname, "..", "server", "data", "era-media.js");

const UA = process.env.WIKI_USER_AGENT || "HistoryQuizTools/1.0";
const REQUEST_GAP_MS = 350;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** One request at a time, politely spaced, honouring Wikimedia's Retry-After on 429. */
async function politeFetch(url, options = {}) {
  let res;
  for (let attempt = 0; attempt < 5; attempt++) {
    await sleep(REQUEST_GAP_MS);
    res = await fetch(url, { ...options, headers: { "User-Agent": UA, ...options.headers } });
    if (res.status !== 429 && res.status !== 503) return res;
    await sleep((Number(res.headers.get("retry-after")) || 10 * (attempt + 1)) * 1000);
  }
  return res;
}

// Hand-picked Commons files for events whose article image was a spoiler (printed year),
// misleading, or graphic. Each was checked by eye at full size: no readable dates.
const CURATED_COMMONS_FILES = {
  "ico-10": { file: "Charles Darwin seated crop.jpg", alt: "Charles Darwin" },
  "ico-21": { file: "Polio vaccine, 1956 (16635529011).jpg", alt: "Children lining up for polio vaccine injections" },
  "ico-24": { file: "Declaration of Independence (1819), by John Trumbull.jpg", alt: "Declaration of Independence, by John Trumbull" },
  "anc-04": { file: "Woolly mammoth model Royal BC Museum in Victoria.jpg", alt: "Woolly mammoth model, Royal BC Museum" },
  "anc-13": { file: "RosettaStoneDetail.jpg", alt: "Hieroglyphs carved into the Rosetta Stone" },
  "anc-32": { file: "00 0524 Te Aurere, ein Doppelrumpf-Kanu (Waka Hourua) der Maoris.jpg", alt: "Te Aurere, a modern double-hulled voyaging canoe (waka hourua)" },
  "mod-10": { file: "Don Quijote Illustration by Gustave Dore VII.jpg", alt: "Don Quixote and the windmill, by Gustave Doré" },
  "mod-23": { file: "Rosetta Stone.JPG", alt: "The Rosetta Stone in the British Museum" },
  "mod-30": { file: "Metropolitan Railway, Praed Street Junction.jpg", alt: "Metropolitan Railway steam train at Praed Street Junction" },
  "mod-35": { file: "Games of the I Olympiad, Panathenaic Stadium, Athens, Greece - DPLA - 8c8f5be2734a5c18237a4c2b9a730e69.jpg", alt: "Panathenaic Stadium during the first modern Olympics" },
  "con-20": { file: "Aankomst Dr. Chris Barnard op Schiphol. Hier tijdens persconferentie, Bestanddeelnr 921-3308.jpg", alt: "Surgeon Christiaan Barnard at a press conference" },
  "con-26": { file: "Fighting smallpox in Niger, 1969.jpg", alt: "Smallpox vaccination campaign in Niger" },
  "con-32": { file: "N502it.jpg", alt: "NTT DoCoMo i-mode phone" },
};

async function fetchCuratedMedia({ file, alt }) {
  const params = new URLSearchParams({
    action: "query",
    titles: `File:${file}`,
    prop: "imageinfo",
    iiprop: "url|size|extmetadata",
    iiextmetadatafilter: "Artist|LicenseShortName",
    iiurlwidth: "960",
    format: "json",
    formatversion: "2",
  });
  const res = await politeFetch(`https://commons.wikimedia.org/w/api.php?${params}`);
  const info = res.ok ? (await res.json()).query?.pages?.[0]?.imageinfo?.[0] : null;
  if (!info) return null;
  const imageUrl = cleanUrl(info.width > 960 ? info.thumburl : info.url);
  const head = await politeFetch(imageUrl, { method: "HEAD" });
  if (!head.ok) return null;
  const artist = String(info.extmetadata?.Artist?.value || "")
    .replace(/<[^>]*>/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const license = info.extmetadata?.LicenseShortName?.value;
  const credit = [artist.length <= 60 ? artist : "", license].filter(Boolean).join(", ");
  return {
    imageUrl,
    imageAlt: alt,
    imageCredit: `Wikimedia Commons · ${alt}${credit ? ` (${credit})` : ""}`,
  };
}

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

function isGoodImage(url, w, h, evYear) {
  if (!url || typeof url !== "string") return false;
  const lower = url.toLowerCase();
  if (lower.endsWith(".svg") || lower.includes(".svg.png") || lower.endsWith(".gif")) return false;
  const banned = [
    "flag_of_",
    "coat_of_arms",
    "locator_map",
    "location_map",
    "_map.",
    "_map_",
    "-map.",
    "map_of_",
    "commons-logo",
    "logo_",
    "_logo",
    "wordmark",
    "ambox",
    "icon",
    "diagram",
    "chart",
    "subduction",
    "codepage",
    "interface,_showing",
    "chrome_on_",
    "labelled",
    "penicillin-g_3d",
    "1816_summer",
    "kingdom_of_lydia",
    "colombusmap",
  ];
  if (banned.some((b) => lower.includes(b))) return false;
  if (w && h && (w < 240 || h < 180)) return false;
  if (w && h && (w / h > 3.2 || h / w > 2.6)) return false;
  return true;
}

function cleanUrl(u) {
  return String(u || "").split("?")[0];
}

function resizeWikimediaThumb(srcUrl, targetWidth = 960) {
  if (!srcUrl) return srcUrl;
  return cleanUrl(srcUrl).replace(/\/(\d+)px-([^/]+)$/, `/${targetWidth}px-$2`);
}

async function fetchJson(url) {
  const res = await politeFetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) return null;
  return res.json();
}

async function resolveWorkingImageUrl(thumbSrc, origSrc, origWidth) {
  const candidates = [];
  if (thumbSrc) {
    if (!origWidth || origWidth >= 960) candidates.push(resizeWikimediaThumb(thumbSrc, 960));
    if (!origWidth || origWidth >= 500) candidates.push(resizeWikimediaThumb(thumbSrc, 500));
    candidates.push(cleanUrl(thumbSrc));
  }
  if (origSrc) candidates.push(cleanUrl(origSrc));

  for (const url of [...new Set(candidates)]) {
    try {
      const r = await politeFetch(url, { method: "HEAD" });
      if (r.ok) return url;
    } catch {
      // try next candidate
    }
  }
  return null;
}

async function pickMediaForEvent(ev) {
  if (CURATED_COMMONS_FILES[ev.id]) return fetchCuratedMedia(CURATED_COMMONS_FILES[ev.id]);

  const rawSlug = ev.sourceUrl.replace(/^https:\/\/en\.wikipedia\.org\/wiki\//, "");
  const slugs = FALLBACK_SLUGS[ev.id]
    ? FORCE_MEDIA_LIST_IDS.has(ev.id)
      ? [FALLBACK_SLUGS[ev.id], rawSlug]
      : [rawSlug, FALLBACK_SLUGS[ev.id]]
    : [rawSlug];

  for (const slug of slugs) {
    const summary = await fetchJson(`https://en.wikipedia.org/api/rest_v1/page/summary/${slug}`);

    if (summary) {
      const thumb = summary.thumbnail;
      const orig = summary.originalimage;
      const src = thumb?.source || orig?.source;
      const w = orig?.width || thumb?.width || 0;
      const h = orig?.height || thumb?.height || 0;
      if (isGoodImage(src, w, h, ev.year)) {
        const workingUrl = await resolveWorkingImageUrl(thumb?.source, orig?.source, w);
        if (workingUrl) {
          return {
            imageUrl: workingUrl,
            imageAlt: ev.sourceTitle || ev.title,
            imageCredit: `Wikimedia Commons · ${ev.sourceTitle || ev.title}`,
          };
        }
      }
    }

    // Fallback: inspect page media-list preferring .jpg/.jpeg real photographs over .png
    const mediaList = await fetchJson(`https://en.wikipedia.org/api/rest_v1/page/media-list/${slug}`);
    if (mediaList && Array.isArray(mediaList.items)) {
      const candidates = mediaList.items
        .filter((it) => it.type === "image")
        .sort((a, b) => {
          const aJpg = /\.jpe?g/i.test(a.original?.source || "") ? 0 : 1;
          const bJpg = /\.jpe?g/i.test(b.original?.source || "") ? 0 : 1;
          return aJpg - bJpg;
        });
      for (const item of candidates) {
        const srcset = item.srcset || [];
        const best = srcset[srcset.length - 1]?.src || item.original?.source;
        if (!best) continue;
        const fullUrl = best.startsWith("//") ? `https:${best}` : best;
        const w = item.original?.width || 600;
        const h = item.original?.height || 400;
        if (isGoodImage(fullUrl, w, h, ev.year)) {
          const workingUrl = await resolveWorkingImageUrl(fullUrl, item.original?.source, w);
          if (workingUrl) {
            return {
              imageUrl: workingUrl,
              imageAlt: ev.sourceTitle || ev.title,
              imageCredit: `Wikimedia Commons · ${ev.sourceTitle || ev.title}`,
            };
          }
        }
      }
    }
  }

  return null;
}

const args = process.argv.slice(2);

if (args.includes("--verify")) {
  let bad = 0;
  for (const [id, media] of Object.entries(ERA_MEDIA)) {
    const res = await politeFetch(media.imageUrl, { method: "HEAD" });
    const type = res.headers.get("content-type") || "";
    if (!res.ok || !type.startsWith("image/")) {
      bad++;
      console.error(`  ! ${id}: ${res.status} ${type} ${media.imageUrl}`);
    }
  }
  console.log(`Verified ${Object.keys(ERA_MEDIA).length} image URLs, ${bad} broken.`);
  process.exit(bad ? 1 : 0);
}

const only = args.find((a) => a.startsWith("--only="))?.slice(7).split(",").filter(Boolean);
const shouldFetch = (ev) =>
  only ? only.includes(ev.id) : args.includes("--all") || !ERA_MEDIA[ev.id];

const mediaMap = {};
const missing = [];
let fetched = 0;

for (const ev of ERA_EVENTS) {
  if (ERA_MEDIA[ev.id]) mediaMap[ev.id] = ERA_MEDIA[ev.id];
  if (!shouldFetch(ev)) continue;
  const media = await pickMediaForEvent(ev).catch(() => null);
  if (media) {
    mediaMap[ev.id] = media;
    fetched++;
    console.log(`  ${ev.id}: ${media.imageUrl}`);
  } else {
    missing.push(`${ev.id}: ${ev.title} (${ev.sourceUrl})`); // keeps any existing image
  }
}

const content = `// Curated Wikimedia Commons artwork & historical photography for Era events.\n// Generated from verified Wikipedia article sources.\n\nexport const ERA_MEDIA = ${JSON.stringify(mediaMap, null, 2)};\n`;
fs.writeFileSync(OUT_FILE, content, "utf8");

console.log(`Fetched ${fetched}; media for ${Object.keys(mediaMap).length}/${ERA_EVENTS.length} events -> ${OUT_FILE}`);
if (missing.length) {
  console.error(`Failed to fetch (${missing.length}):`);
  for (const m of missing) console.error("  -", m);
  process.exit(1);
}
