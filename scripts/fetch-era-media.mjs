import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ERA_EVENTS } from "../server/data/era-events.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_FILE = path.join(__dirname, "..", "server", "data", "era-media.js");

const UA = "VibeArcadeEraGame/1.0 (https://github.com/lawrencehook/vibe-arcade)";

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
  "con-32": "Shigetaka_Kurita",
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
  "con-32",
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
  const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" } });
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
      const r = await fetch(url, { method: "HEAD", headers: { "User-Agent": UA } });
      if (r.ok) return url;
    } catch {
      // try next candidate
    }
  }
  return null;
}

async function pickMediaForEvent(ev) {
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

const mediaMap = {};
const missing = [];
const CONCURRENCY = 6;

for (let i = 0; i < ERA_EVENTS.length; i += CONCURRENCY) {
  const batch = ERA_EVENTS.slice(i, i + CONCURRENCY);
  const results = await Promise.all(
    batch.map(async (ev) => {
      try {
        const m = await pickMediaForEvent(ev);
        return [ev, m];
      } catch (err) {
        return [ev, null];
      }
    })
  );
  for (const [ev, m] of results) {
    if (m) {
      mediaMap[ev.id] = {
        imageUrl: m.imageUrl,
        imageAlt: m.imageAlt,
        imageCredit: m.imageCredit,
      };
    } else {
      missing.push(`${ev.id}: ${ev.title} (${ev.sourceUrl})`);
    }
  }
}

const content = `// Curated Wikimedia Commons artwork & historical photography for Era events.\n// Generated from verified Wikipedia article sources.\n\nexport const ERA_MEDIA = ${JSON.stringify(mediaMap, null, 2)};\n`;
fs.writeFileSync(OUT_FILE, content, "utf8");

console.log(`Curated media for ${Object.keys(mediaMap).length}/${ERA_EVENTS.length} events -> ${OUT_FILE}`);
if (missing.length) {
  console.log(`Missing (${missing.length}):`);
  for (const m of missing) console.log("  -", m);
}
