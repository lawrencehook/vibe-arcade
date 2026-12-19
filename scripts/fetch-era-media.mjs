import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ERA_EVENTS } from "../server/data/era-events.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_FILE = path.join(__dirname, "..", "server", "data", "era-media.js");

const UA = "VibeArcadeEraGame/1.0 (https://github.com/lawrencehook/vibe-arcade)";

function isGoodImage(url, w, h, evYear) {
  if (!url || typeof url !== "string") return false;
  const lower = url.toLowerCase();
  if (lower.endsWith(".svg") || lower.includes(".svg.png")) return false;
  if (lower.includes("flag_of_") || lower.includes("coat_of_arms") || lower.includes("locator_map") || lower.includes("location_map") || lower.includes("_map.") || lower.includes("commons-logo") || lower.includes("ambox") || lower.includes("icon")) {
    return false;
  }
  if (w && h && (w < 240 || h < 180)) return false;
  // Avoid ultra-skinny banners or tall strips
  if (w && h && (w / h > 3.2 || h / w > 2.6)) return false;
  return true;
}

const FALLBACK_SLUGS = {
  "mod-08": "Timbuktu",
  "mod-24": "Steel_and_tin_cans",
};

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
  const slugs = FALLBACK_SLUGS[ev.id] ? [rawSlug, FALLBACK_SLUGS[ev.id]] : [rawSlug];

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

    // Fallback: inspect page media-list for first clean photo/artwork
    const mediaList = await fetchJson(`https://en.wikipedia.org/api/rest_v1/page/media-list/${slug}`);
    if (mediaList && Array.isArray(mediaList.items)) {
      for (const item of mediaList.items) {
        if (item.type !== "image") continue;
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
