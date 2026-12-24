// Varied guest display names (24 × 24 = 576 combinations, max 15 chars, fits maxlength=20).
// Shared by the browser client (localStorage) and Node server (deterministic fallback by playerId).

export const GUEST_NAME_KEY = "hub_player_name";
export const GUEST_NAME_AUTO_KEY = "hub_player_name_auto";

const ADJECTIVES = [
  "Amber", "Ashen", "Azure", "Bronze", "Cedar", "Cobalt",
  "Copper", "Crimson", "Gilded", "Indigo", "Ivory", "Jade",
  "Lunar", "Marble", "Ochre", "Opal", "Quartz", "Saffron",
  "Silver", "Slate", "Solar", "Velvet", "Verdant", "Wistful",
];

const NOUNS = [
  "Archon", "Atlas", "Bard", "Beacon", "Cipher", "Compass",
  "Courier", "Drifter", "Falcon", "Herald", "Keeper", "Lancer",
  "Mariner", "Nomad", "Oracle", "Pilgrim", "Ranger", "Scholar",
  "Scout", "Scribe", "Seeker", "Voyager", "Warden", "Weaver",
];

function hashSeed(seed) {
  let h = 2166136261;
  const s = String(seed);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function generateGuestName(seed = null) {
  let adjIdx;
  let nounIdx;
  if (seed != null && String(seed).length > 0) {
    const h = hashSeed(seed);
    adjIdx = h % ADJECTIVES.length;
    nounIdx = Math.floor(h / ADJECTIVES.length) % NOUNS.length;
  } else if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const buf = new Uint32Array(2);
    crypto.getRandomValues(buf);
    adjIdx = buf[0] % ADJECTIVES.length;
    nounIdx = buf[1] % NOUNS.length;
  } else {
    adjIdx = Math.floor(Math.random() * ADJECTIVES.length);
    nounIdx = Math.floor(Math.random() * NOUNS.length);
  }
  return `${ADJECTIVES[adjIdx]} ${NOUNS[nounIdx]}`;
}

export function isAutoGuestName() {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem(GUEST_NAME_AUTO_KEY) === "1";
  } catch {
    return false;
  }
}

export function getOrCreateGuestName() {
  try {
    if (typeof localStorage !== "undefined") {
      const existing = (localStorage.getItem(GUEST_NAME_KEY) || "").trim();
      if (existing && existing !== "Time Traveler") {
        return existing;
      }
      const generated = generateGuestName();
      localStorage.setItem(GUEST_NAME_KEY, generated);
      localStorage.setItem(GUEST_NAME_AUTO_KEY, "1");
      return generated;
    }
  } catch {
    // ignore storage errors (private mode / SSR)
  }
  return generateGuestName();
}

export function saveCustomGuestName(rawName) {
  const cleaned = String(rawName || "").trim().slice(0, 20);
  if (!cleaned) return "";
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(GUEST_NAME_KEY, cleaned);
      localStorage.removeItem(GUEST_NAME_AUTO_KEY);
    }
  } catch {
    // ignore storage errors
  }
  return cleaned;
}
