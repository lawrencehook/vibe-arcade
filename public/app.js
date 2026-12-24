import { createEraDashboard } from "./games/era-dashboard.js";
import { getSavedRun } from "./games/era-session.js";
import { getOrCreateGuestName, isAutoGuestName, saveCustomGuestName } from "./guest-name.js";

const $ = (id) => document.getElementById(id);
let eraHomeDashboard = null;

const state = {
  ws: null,
  playerId: null,
  user: null, // { id, displayName, avatarUrl, providers } | null
  authProviders: { discord: false, google: false },
  authMenuOpen: false,
  games: [],
  rooms: [],
  history: { totals: { matches: 0, humanWins: 0, apexHumanWins: 0 }, leaderboard: [], recentMatches: [] },
  eraSummary: null,
  activePage: "hub", // "hub" | "era-home" | "sprawl-home" | "play"
  room: null,
  standalone: null, // { gameId, mode, date }
  leavingRoom: false, // true between sending leave_room and the server's left_room reply
  mountedGameId: null,
  mountedModule: null,
};

const DISCORD_SVG = `<svg class="auth-icon" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M20.317 4.37a19.79 19.79 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994.021-.041.001-.09-.041-.106a13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.061 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.028zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z"/></svg>`;
const GOOGLE_SVG = `<svg class="auth-icon" viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.51h6.47a5.54 5.54 0 0 1-2.4 3.63v3h3.88c2.27-2.09 3.54-5.17 3.54-8.87z"/><path fill="#34A853" d="M12 24c3.24 0 5.95-1.07 7.94-2.91l-3.88-3c-1.07.72-2.45 1.15-4.06 1.15-3.12 0-5.77-2.11-6.71-4.95H1.29v3.1A12 12 0 0 0 12 24z"/><path fill="#FBBC05" d="M5.29 14.29A7.2 7.2 0 0 1 4.91 12c0-.79.14-1.56.38-2.29V6.61H1.29A12 12 0 0 0 0 12c0 1.94.46 3.77 1.29 5.39l4-3.1z"/><path fill="#EA4335" d="M12 4.76c1.76 0 3.34.61 4.59 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.29 6.61l4 3.1c.94-2.84 3.59-4.95 6.71-4.95z"/></svg>`;

const nameInput = $("player-name");
const joinCodeInput = $("join-code");
const connStatus = $("conn-status");
const toastEl = $("toast");

nameInput.value = getOrCreateGuestName();
function syncNameHighlight() {
  nameInput.classList.toggle("needs-name", !nameInput.value.trim() || isAutoGuestName());
}
syncNameHighlight();
nameInput.addEventListener("input", () => {
  const trimmed = nameInput.value.trim();
  if (trimmed) {
    saveCustomGuestName(trimmed);
  } else {
    localStorage.setItem("hub_player_name", "");
  }
  syncNameHighlight();
});

function getDiscordLoginUrl() {
  const guestPid = getPersistentPlayerId();
  const returnTo = `${location.pathname}${location.search}`;
  const qs = new URLSearchParams({ guestPid, returnTo });
  return `./auth/discord?${qs.toString()}`;
}

function getGoogleLoginUrl() {
  const guestPid = getPersistentPlayerId();
  const returnTo = `${location.pathname}${location.search}`;
  const qs = new URLSearchParams({ guestPid, returnTo });
  return `./auth/google?${qs.toString()}`;
}

function renderAuthSlot() {
  const slot = $("auth-slot");
  if (!slot) return;

  const identityBox = document.querySelector(".identity-inline");
  if (identityBox) {
    identityBox.classList.toggle("hidden", Boolean(state.user));
  }

  if (state.user) {
    const linked = Array.isArray(state.user.providers) ? state.user.providers : [];
    const providerLabel = linked.length
      ? `Signed in with ${linked.map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join(" & ")}`
      : "Signed in";
    const linkButtons = [
      state.authProviders?.google && !linked.includes("google")
        ? `<a class="btn-google auth-link-btn" href="${escapeHtml(getGoogleLoginUrl())}">${GOOGLE_SVG}<span>Link Google</span></a>`
        : "",
      state.authProviders?.discord && !linked.includes("discord")
        ? `<a class="btn-discord auth-link-btn" href="${escapeHtml(getDiscordLoginUrl())}">${DISCORD_SVG}<span>Link Discord</span></a>`
        : "",
    ]
      .filter(Boolean)
      .join("");
    const avatar = state.user.avatarUrl
      ? `<img class="auth-avatar" src="${escapeHtml(state.user.avatarUrl)}" alt="" />`
      : `<span class="auth-avatar fallback">${escapeHtml((state.user.displayName || "?").slice(0, 1).toUpperCase())}</span>`;
    slot.innerHTML = `
      <div class="auth-menu-wrap">
        <button class="auth-user-pill" id="auth-user-btn" title="Account settings">
          ${avatar}
          <span class="auth-user-name">${escapeHtml(state.user.displayName)}</span>
        </button>
        ${
          state.authMenuOpen
            ? `
              <div class="auth-dropdown" id="auth-dropdown">
                <div class="auth-dd-label">${escapeHtml(providerLabel)}</div>
                <form class="auth-dd-form" id="auth-rename-form">
                  <input id="auth-rename-input" type="text" maxlength="20" value="${escapeHtml(state.user.displayName)}" placeholder="Display name" />
                  <button type="submit" class="btn primary sm">Save</button>
                </form>
                ${linkButtons}
                <button class="btn ghost sm auth-logout-btn" id="auth-logout-btn">Sign out</button>
              </div>
            `
            : ""
        }
      </div>
    `;

    slot.querySelector("#auth-user-btn")?.addEventListener("click", (e) => {
      e.stopPropagation();
      state.authMenuOpen = !state.authMenuOpen;
      renderAuthSlot();
    });

    const form = slot.querySelector("#auth-rename-form");
    form?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const val = slot.querySelector("#auth-rename-input")?.value || "";
      const ok = await syncEraProfileName(val);
      if (ok) {
        state.authMenuOpen = false;
        showToast(`Display name updated: ${val.trim()}`);
        renderAuthSlot();
      }
    });

    slot.querySelector("#auth-logout-btn")?.addEventListener("click", async () => {
      await fetch("./auth/logout", { method: "POST" });
      location.reload();
    });
    return;
  }

  const hasDiscord = Boolean(state.authProviders?.discord);
  const hasGoogle = Boolean(state.authProviders?.google);
  const btns = [];
  if (hasGoogle) {
    btns.push(`
      <a class="btn-google" href="${escapeHtml(getGoogleLoginUrl())}" title="Sign in with Google to sync scores across devices">
        ${GOOGLE_SVG}
        <span class="btn-auth-full">${hasDiscord ? "Google" : "Sign in with Google"}</span>
        <span class="btn-auth-short">Google</span>
      </a>
    `);
  }
  if (hasDiscord) {
    btns.push(`
      <a class="btn-discord" href="${escapeHtml(getDiscordLoginUrl())}" title="Sign in with Discord to sync scores across devices">
        ${DISCORD_SVG}
        <span class="btn-discord-full">${hasGoogle ? "Discord" : "Sign in with Discord"}</span>
        <span class="btn-discord-short">${hasGoogle ? "Discord" : "Sign in"}</span>
      </a>
    `);
  }
  slot.innerHTML = btns.length ? `<div class="auth-btn-group">${btns.join("")}</div>` : "";
}

document.addEventListener("click", (e) => {
  if (state.authMenuOpen && !e.target.closest?.("#auth-slot")) {
    state.authMenuOpen = false;
    renderAuthSlot();
  }
});

async function syncEraProfileName(newName) {
  const cleaned = String(newName || "").trim().slice(0, 20);
  if (!cleaned || !state.playerId) return false;
  nameInput.value = cleaned;
  saveCustomGuestName(cleaned);
  syncNameHighlight();
  try {
    const res = await fetch("./api/era/profile", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ playerId: state.playerId, playerName: cleaned }),
    });
    if (res.ok) {
      const data = await res.json();
      if (data.user) {
        state.user = data.user;
        renderAuthSlot();
      }
      if (data.eraLeaderboard) {
        state.eraSummary = data.eraLeaderboard;
        refreshActiveView();
      }
      return true;
    }
  } catch {
    // ignore transient error
  }
  return false;
}

nameInput.addEventListener("change", () => {
  if (nameInput.value.trim()) {
    syncEraProfileName(nameInput.value);
  } else {
    nameInput.value = getOrCreateGuestName();
    syncNameHighlight();
  }
});

let toastTimer = null;
function showToast(message) {
  toastEl.textContent = message;
  toastEl.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.add("hidden"), 2800);
}

function send(msg) {
  if (state.ws && state.ws.readyState === WebSocket.OPEN) {
    state.ws.send(JSON.stringify(msg));
  }
}

function getPersistentPlayerId() {
  let pid = localStorage.getItem("hub_player_id");
  if (!pid || !/^[a-zA-Z0-9_-]{8,64}$/.test(pid)) {
    pid =
      typeof crypto !== "undefined" && crypto.randomUUID
        ? crypto.randomUUID()
        : `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem("hub_player_id", pid);
  }
  return pid;
}

function connect() {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const basePath = location.pathname.endsWith("/")
    ? location.pathname
    : location.pathname.replace(/\/[^/]*$/, "/");
  const pid = encodeURIComponent(getPersistentPlayerId());
  const ws = new WebSocket(`${proto}//${location.host}${basePath}?pid=${pid}`);
  state.ws = ws;

  ws.addEventListener("open", () => {
    connStatus.textContent = "Live";
    connStatus.classList.add("ok");
  });

  ws.addEventListener("close", () => {
    connStatus.textContent = "Reconnecting…";
    connStatus.classList.remove("ok");
    state.leavingRoom = false;
    setTimeout(connect, 1500);
  });

  ws.addEventListener("message", async (ev) => {
    const msg = JSON.parse(ev.data);
    switch (msg.type) {
      case "hello": {
        state.playerId = msg.playerId;
        state.user = msg.user || null;
        if (msg.authProviders) state.authProviders = msg.authProviders;
        if (state.user?.displayName) {
          nameInput.value = state.user.displayName;
          saveCustomGuestName(state.user.displayName);
          syncNameHighlight();
        }
        renderAuthSlot();

        state.games = msg.games || [];
        state.rooms = msg.rooms || [];
        if (msg.history) state.history = msg.history;
        if (msg.eraLeaderboard) state.eraSummary = msg.eraLeaderboard;

        const urlParams = new URLSearchParams(location.search);
        const authErr = urlParams.get("auth_error");
        if (authErr) {
          showToast(
            authErr === "cancelled"
              ? "Sign-in cancelled."
              : "Sign-in could not be completed. Please try again."
          );
          const cleanUrl = new URL(location.href);
          cleanUrl.searchParams.delete("auth_error");
          history.replaceState({}, "", cleanUrl);
        }

        // Do not reset active gameplay or page on WebSocket reconnect
        if (state.standalone) {
          if (state.mountedModule?.onEraLeaderboard && msg.eraLeaderboard) {
            state.mountedModule.onEraLeaderboard(msg.eraLeaderboard);
          }
          break;
        }
        if (state.room) break;
        if (state.activePage === "era-home") {
          renderEraHome();
          break;
        }
        if (state.activePage === "sprawl-home") {
          renderSprawlHome();
          break;
        }

        withUrlReplace(routeFromUrl);
        break;
      }
      case "lobby_rooms":
        state.rooms = msg.rooms || [];
        refreshActiveView();
        break;
      case "history_updated":
        if (msg.history) {
          state.history = msg.history;
          if (state.activePage === "sprawl-home") renderSprawlHome();
          if (state.mountedModule?.onHistory) {
            state.mountedModule.onHistory(state.history);
          }
        }
        break;
      case "era_leaderboard_updated":
        if (msg.eraLeaderboard) {
          state.eraSummary = msg.eraLeaderboard;
          if (state.activePage === "era-home") renderEraHome();
          else if (state.activePage === "hub") renderHub();
          if (state.mountedModule?.onEraLeaderboard) {
            state.mountedModule.onEraLeaderboard(msg.eraLeaderboard);
          }
        }
        break;
      case "room_state":
        if (state.leavingRoom) break; // Late tick from a room the player already backed out of
        state.standalone = null;
        state.room = msg.room;
        await renderRoom();
        break;
      case "left_room": {
        if (state.leavingRoom || !state.room) {
          state.leavingRoom = false;
          state.rooms = msg.rooms || [];
          refreshActiveView();
          break;
        }
        const prevGameId = state.room.gameId;
        unmountGame();
        state.room = null;
        state.standalone = null;
        state.rooms = msg.rooms || [];
        if (prevGameId === "sprawl") {
          renderSprawlHome();
        } else if (prevGameId === "era") {
          renderEraHome();
        } else {
          renderHub();
        }
        break;
      }
      case "game_event":
        if (state.mountedModule?.onEvent) {
          state.mountedModule.onEvent(msg.event);
        }
        break;
      case "error":
        showToast(msg.message || "Something went wrong.");
        break;
    }
  });
}

function refreshActiveView() {
  if (state.room || state.standalone) return;
  if (state.activePage === "era-home") renderEraHome();
  else if (state.activePage === "sprawl-home") renderSprawlHome();
  else renderHub();
}

// ================= URL ROUTING & BROWSER HISTORY =================
// Every view has its own URL. Moving between views pushes a history entry so Browser Back steps
// Era game -> Era Home -> Hub. Each pushed entry remembers which view sits behind it.
let replaceUrl = false;

/** Runs a view change without adding a history entry. */
function withUrlReplace(fn) {
  replaceUrl = true;
  try {
    return fn();
  } finally {
    replaceUrl = false;
  }
}

function viewKeyFromUrl() {
  const p = new URLSearchParams(location.search);
  if (p.get("room")) return "room";
  if (p.get("game") === "sprawl") return "sprawl-home";
  if (p.get("game") !== "era") return "hub";
  const mode = p.get("mode");
  if (mode === "archive") return p.get("date") ? "era-play" : "era-archive";
  return mode === "daily" || mode === "practice" ? "era-play" : "era-home";
}

function parentViewKey() {
  if (state.room) {
    return state.room.gameId === "era" ? "era-home" : state.room.gameId === "sprawl" ? "sprawl-home" : "hub";
  }
  if (state.standalone?.gameId === "era") {
    return state.standalone.mode === "archive" && state.standalone.date ? "era-archive" : "era-home";
  }
  return "hub";
}

function showView(key) {
  if (key === "era-home") renderEraHome();
  else if (key === "sprawl-home") renderSprawlHome();
  else if (key === "era-archive") openStandaloneGame("era", "archive");
  else renderHub();
}

function routeFromUrl() {
  const p = new URLSearchParams(location.search);
  const key = viewKeyFromUrl();
  if (key === "room") {
    renderHub();
    send({ type: "join_room", code: p.get("room"), playerName: nameInput.value });
  } else if (key === "era-play") {
    openStandaloneGame("era", p.get("mode"), { date: p.get("date") });
  } else {
    showView(key);
  }
}

function leaveCurrentRoom() {
  if (!state.room) return;
  if (state.ws?.readyState === WebSocket.OPEN) {
    state.leavingRoom = true;
    send({ type: "leave_room" });
  }
  state.room = null;
}

/** The in-app back button: a real history step when the parent view is right behind this one. */
function goUp() {
  const parent = parentViewKey();
  if (history.state?.prev === parent) {
    history.back();
    return;
  }
  leaveCurrentRoom();
  withUrlReplace(() => showView(parent));
}

window.addEventListener("popstate", () => {
  if (!state.playerId) return; // Not connected yet: the hello handler routes from the URL
  leaveCurrentRoom();
  withUrlReplace(routeFromUrl);
});

function updateUrlState(roomCode, gameId, mode = null, date = null) {
  const url = new URL(location.href);
  if (roomCode) {
    url.searchParams.set("room", roomCode);
    url.searchParams.delete("game");
    url.searchParams.delete("mode");
  } else if (gameId) {
    url.searchParams.delete("room");
    url.searchParams.set("game", gameId);
    if (mode) {
      url.searchParams.set("mode", mode);
    } else {
      url.searchParams.delete("mode");
    }
  } else {
    url.searchParams.delete("room");
    url.searchParams.delete("game");
    url.searchParams.delete("mode");
  }
  if (gameId && !roomCode && date) url.searchParams.set("date", date);
  else url.searchParams.delete("date");

  if (url.href !== location.href) {
    if (replaceUrl) history.replaceState(history.state, "", url);
    else history.pushState({ prev: viewKeyFromUrl() }, "", url);
  }
  renderAuthSlot();
}

function hideAllViews() {
  $("hub-view").classList.add("hidden");
  $("era-home-view").classList.add("hidden");
  $("sprawl-home-view").classList.add("hidden");
  $("room-view").classList.add("hidden");
}

// Bumped on every unmount so a game module that finishes loading late never mounts over a newer view
let mountToken = 0;

function unmountGame() {
  mountToken += 1;
  if (state.mountedModule?.unmount) {
    state.mountedModule.unmount();
  }
  state.mountedModule = null;
  state.mountedGameId = null;
  $("topbar-center").innerHTML = "";
}

async function refreshEraLeaderboard() {
  try {
    const res = await fetch("./api/era/leaderboard");
    if (res.ok) {
      state.eraSummary = await res.json();
    }
  } catch {
    // ignore transient network failure
  }
}

function formatShortDate(dateKey) {
  if (!dateKey) return "";
  try {
    const d = new Date(`${dateKey}T12:00:00Z`);
    return d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  } catch {
    return dateKey;
  }
}

// ================= 1. CLEAN MAIN HUB =================
function renderHub() {
  unmountGame();
  state.activePage = "hub";
  state.room = null;
  state.standalone = null;

  hideAllViews();
  $("hub-view").classList.remove("hidden");
  $("leave-room-btn").classList.add("hidden");
  $("room-crumb").classList.add("hidden");
  $("brand-block").classList.remove("hidden");
  $("start-game-btn").classList.add("hidden");
  $("back-lobby-btn").classList.add("hidden");
  $("topbar-center").innerHTML = "";
  updateUrlState(null, null);

  const grid = $("games-grid");
  grid.innerHTML = "";
  if (state.games.length === 0) {
    grid.innerHTML = `<div class="panel muted">No games registered yet.</div>`;
    return;
  }

  for (const g of state.games) {
    const card = document.createElement("div");
    card.className = "game-card hub-game-card";

    if (g.id === "era") {
      const era = state.eraSummary;
      const myToday = era?.daily?.find((r) => r.playerId === state.playerId);
      const dateLabel = formatShortDate(era?.dateKey) || "Daily";
      const themeTxt = era?.theme ? ` · ${escapeHtml(era.theme)}` : "";
      const badgeHtml = myToday
        ? `<span class="daily-badge-pill done">✓ ${escapeHtml(dateLabel)}: ${myToday.totalScore.toLocaleString()}</span>`
        : `<span class="daily-badge-pill">${escapeHtml(dateLabel)}${themeTxt}</span>`;

      card.innerHTML = `
        <div class="game-card-head">
          <h3>${escapeHtml(g.name)}</h3>
          ${badgeHtml}
        </div>
        <p>${escapeHtml(g.tagline)}</p>
        <div class="game-meta">
          <span>Daily Timeline · Group Stats · 1–${g.maxPlayers} Versus</span>
          <div style="display:flex;gap:8px">
            <button class="btn era-gold-btn sm open-era-btn">Open Era →</button>
          </div>
        </div>
      `;
      card.addEventListener("click", (e) => {
        if (e.target.closest("button")) return;
        renderEraHome();
      });
      card.querySelector(".open-era-btn").addEventListener("click", () => {
        renderEraHome();
      });
    } else if (g.id === "sprawl") {
      const sprawlRooms = state.rooms.filter((r) => r.gameId === "sprawl");
      const online = sprawlRooms.reduce((s, r) => s + (r.playerCount || 0), 0);
      const badgeHtml = `<span class="sprawl-badge-pill">${online > 0 ? `${online} online` : "Live City Ready"}</span>`;

      card.innerHTML = `
        <div class="game-card-head">
          <h3>${escapeHtml(g.name)}</h3>
          ${badgeHtml}
        </div>
        <p>${escapeHtml(g.tagline)}</p>
        <div class="game-meta">
          <span>${g.minPlayers}–${g.maxPlayers} players · Live Grid · Apex AI</span>
          <div style="display:flex;gap:8px">
            <button class="btn primary sm open-sprawl-btn">Open Sprawl →</button>
          </div>
        </div>
      `;
      card.addEventListener("click", (e) => {
        if (e.target.closest("button")) return;
        renderSprawlHome();
      });
      card.querySelector(".open-sprawl-btn").addEventListener("click", () => {
        renderSprawlHome();
      });
    } else {
      card.innerHTML = `
        <h3>${escapeHtml(g.name)}</h3>
        <p>${escapeHtml(g.tagline)}</p>
        <div class="game-meta">
          <span>${g.minPlayers}–${g.maxPlayers} players</span>
          <button class="btn primary sm create-btn">New Room</button>
        </div>
      `;
      card.querySelector(".create-btn").addEventListener("click", () => {
        send({ type: "create_room", gameId: g.id, playerName: nameInput.value });
      });
    }

    grid.appendChild(card);
  }
}

// ================= 2. DEDICATED ERA HOME PAGE =================
function renderEraHero() {
  const era = state.eraSummary || {
    puzzleNumber: 1,
    dateKey: "",
    theme: "",
    daily: [],
    dailyStats: { playersFinished: 0, avgScore: 0 },
  };
  const myToday = era.daily?.find((r) => r.playerId === state.playerId);
  const dateLabel = formatShortDate(era.dateKey) || "Today";
  const finishedCount = era.dailyStats?.playersFinished || 0;
  const savedPractice = getSavedRun("practice");
  const canResume = Boolean(savedPractice && !savedPractice.finished);

  const hero = $("era-home-hero");
  hero.innerHTML = `
    <div class="gp-hero-left">
      <div class="gp-hero-eyebrow">
        <span class="daily-badge-pill ${myToday ? "done" : ""}">${
          myToday
            ? `✓ Completed ${escapeHtml(dateLabel)}: ${myToday.totalScore.toLocaleString()} / 5,000`
            : `Daily · ${escapeHtml(dateLabel)}`
        }</span>
        ${era.theme ? `<span class="era-theme-pill" style="display:inline-flex">Today's Theme: ✦ ${escapeHtml(era.theme)}</span>` : ""}
      </div>
      <h1>Era</h1>
      <p class="muted">Pin 5 themed moments from human history on a zoomable timeline — scaling from iconic to deep cut. ${
        finishedCount > 0
          ? `${finishedCount} played today · group avg ${era.dailyStats.avgScore.toLocaleString()}.`
          : era.catalogSize
            ? `${era.catalogSize} sourced historical events.`
            : ""
      }</p>
    </div>
    <div class="gp-hero-actions era-hero-actions">
      <button class="btn era-gold-btn" id="era-home-play-daily">${myToday ? "View Today's Run" : "Play Today's Daily"}</button>
      ${canResume ? `<button class="btn secondary" id="era-home-resume-practice">Resume Practice</button>` : ""}
      <button class="btn secondary" id="era-home-play-practice">${canResume ? "New Practice" : "Practice"}</button>
      <button class="btn secondary" id="era-home-archive">Past Dailies</button>
      <button class="btn ghost" id="era-home-live-room">Live Versus Room</button>
    </div>
  `;

  hero.querySelector("#era-home-play-daily").addEventListener("click", () => {
    openStandaloneGame("era", "daily");
  });
  hero.querySelector("#era-home-resume-practice")?.addEventListener("click", () => {
    openStandaloneGame("era", "practice");
  });
  hero.querySelector("#era-home-play-practice").addEventListener("click", () => {
    openStandaloneGame("era", "practice", { fresh: true });
  });
  hero.querySelector("#era-home-archive").addEventListener("click", () => {
    openStandaloneGame("era", "archive");
  });
  hero.querySelector("#era-home-live-room").addEventListener("click", () => {
    send({ type: "create_room", gameId: "era", playerName: nameInput.value });
  });
}

function renderEraHome() {
  const wasPlaying = Boolean(state.standalone);
  unmountGame();
  state.activePage = "era-home";
  state.room = null;
  state.standalone = null;

  hideAllViews();
  $("era-home-view").classList.remove("hidden");
  $("leave-room-btn").classList.remove("hidden");
  $("leave-room-btn").textContent = "← Hub";
  $("room-crumb").classList.remove("hidden");
  $("brand-block").classList.add("hidden");
  $("room-game-name").textContent = "Era";
  $("copy-link-btn").classList.add("hidden");
  $("players-bar").classList.add("hidden");
  $("start-game-btn").classList.add("hidden");
  $("back-lobby-btn").classList.add("hidden");
  $("topbar-center").innerHTML = "";
  updateUrlState(null, "era");
  if (wasPlaying) {
    refreshEraLeaderboard().then(() => {
      if (state.activePage === "era-home") renderEraHero();
    });
  }

  renderEraHero();

  // Any open Era Versus rooms
  const eraRooms = state.rooms.filter((r) => r.gameId === "era");
  const openRoomsEl = $("era-open-rooms");
  if (eraRooms.length > 0) {
    openRoomsEl.classList.remove("hidden");
    openRoomsEl.innerHTML = `
      <div class="section-header" style="margin-top:0">
        <h2>Open Era Versus Rooms</h2>
        <span class="muted">${eraRooms.length} active</span>
      </div>
      <div class="rooms-list"></div>
    `;
    const list = openRoomsEl.querySelector(".rooms-list");
    for (const r of eraRooms) list.appendChild(createRoomRow(r));
  } else {
    openRoomsEl.classList.add("hidden");
    openRoomsEl.innerHTML = "";
  }

  // Full MapTap-style Era Group Dashboard
  const dashEl = $("era-home-dashboard");
  if (!eraHomeDashboard) {
    eraHomeDashboard = createEraDashboard(dashEl, {
      getPlayerId: () => state.playerId,
    });
    eraHomeDashboard.load();
  } else {
    eraHomeDashboard.refresh();
  }
}

// ================= 3. DEDICATED SPRAWL HOME PAGE =================
function renderSprawlHome() {
  unmountGame();
  state.activePage = "sprawl-home";
  state.room = null;
  state.standalone = null;

  hideAllViews();
  $("sprawl-home-view").classList.remove("hidden");
  $("leave-room-btn").classList.remove("hidden");
  $("leave-room-btn").textContent = "← Hub";
  $("room-crumb").classList.remove("hidden");
  $("brand-block").classList.add("hidden");
  $("room-game-name").textContent = "Sprawl";
  $("copy-link-btn").classList.add("hidden");
  $("players-bar").classList.add("hidden");
  $("start-game-btn").classList.add("hidden");
  $("back-lobby-btn").classList.add("hidden");
  $("topbar-center").innerHTML = "";
  updateUrlState(null, "sprawl");

  const liveMain = state.rooms.find((r) => r.code === "MAIN" && r.gameId === "sprawl");
  const hero = $("sprawl-home-hero");
  hero.innerHTML = `
    <div class="gp-hero-left">
      <div class="gp-hero-eyebrow">
        <span class="sprawl-badge-pill">${liveMain ? `MAIN City · ${liveMain.playerCount}/${liveMain.maxPlayers} online` : "Live Multiplayer Grid"}</span>
      </div>
      <h1>Sprawl</h1>
      <p class="muted">3 min or first to 200 👑. Expand from your Hall, fuse Citadels, bridge rivers, trade with neighbors, or test yourself against evolved Apex AI.</p>
    </div>
    <div class="gp-hero-actions">
      ${liveMain ? `<button class="btn primary" id="sprawl-join-main">Play Live City (${liveMain.playerCount})</button>` : ""}
      <button class="btn secondary" id="sprawl-new-room">New Private Room</button>
    </div>
  `;

  hero.querySelector("#sprawl-join-main")?.addEventListener("click", () => {
    send({ type: "join_room", code: "MAIN", playerName: nameInput.value });
  });
  hero.querySelector("#sprawl-new-room").addEventListener("click", () => {
    send({ type: "create_room", gameId: "sprawl", playerName: nameInput.value });
  });

  // Open Sprawl rooms
  const sprawlRooms = state.rooms.filter((r) => r.gameId === "sprawl");
  $("sprawl-rooms-count").textContent = `${sprawlRooms.length} active`;
  const list = $("sprawl-rooms-list");
  list.innerHTML = "";
  if (sprawlRooms.length === 0) {
    list.innerHTML = `<div class="panel muted">No open Sprawl rooms right now.</div>`;
  } else {
    for (const r of sprawlRooms) list.appendChild(createRoomRow(r));
  }

  renderSprawlHistory();
}

function createRoomRow(r) {
  const row = document.createElement("div");
  row.className = "room-row";
  const canJoin = r.playerCount < r.maxPlayers && (r.status !== "playing" || r.dropIn);
  row.innerHTML = `
    <div>
      <span class="code-badge">${escapeHtml(r.code)}</span>
      <strong style="margin-left:10px">${escapeHtml(r.gameName)}</strong>
      <span class="muted" style="margin-left:8px">${r.playerCount}/${r.maxPlayers} online • ${escapeHtml(r.status)}</span>
    </div>
    <button class="btn secondary sm" ${canJoin ? "" : "disabled"}>Join</button>
  `;
  row.querySelector("button").addEventListener("click", () => {
    send({ type: "join_room", code: r.code, playerName: nameInput.value });
  });
  return row;
}

function formatDuration(sec) {
  const s = Math.max(0, Math.round(sec || 0));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${rem < 10 ? "0" : ""}${rem}`;
}

function formatAgo(iso) {
  if (!iso) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 60) return "just now";
  const m = Math.floor(diffSec / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

function renderSprawlHistory() {
  const lbEl = $("sprawl-leaderboard");
  const recEl = $("sprawl-recent-matches");
  const totEl = $("sprawl-history-totals");
  if (!lbEl || !recEl) return;

  const h = state.history || { totals: { matches: 0 }, leaderboard: [], recentMatches: [] };
  const matchesCount = h.totals?.matches || 0;
  if (totEl) {
    const hw = h.totals?.humanWins || 0;
    totEl.textContent =
      matchesCount === 0
        ? "No matches yet"
        : `${matchesCount} match${matchesCount === 1 ? "" : "es"} · ${hw} human win${hw === 1 ? "" : "s"}`;
  }

  const rows = (h.leaderboard || []).filter((p) => !p.isBot);
  if (rows.length === 0) {
    lbEl.innerHTML = `<div class="muted" style="font-size:0.82rem">Finish a Sprawl match to appear on the leaderboard.</div>`;
  } else {
    lbEl.innerHTML = `
      <table class="hist-tbl">
        <thead>
          <tr><th>#</th><th>Player</th><th class="hist-num">W–L</th><th class="hist-num">Best</th><th class="hist-num">Avg</th><th class="hist-num">✦</th><th class="hist-num">★</th></tr>
        </thead>
        <tbody>
          ${rows
            .slice(0, 10)
            .map(
              (p, i) => `
                <tr class="${p.id === state.playerId ? "me" : ""}">
                  <td style="color:var(--muted)">${i === 0 ? "👑" : i + 1}</td>
                  <td>
                    <div class="hist-player">
                      ${p.avatarUrl ? `<img class="lb-avatar" src="${escapeHtml(p.avatarUrl)}" alt="" />` : `<span class="player-swatch" style="background:${p.color || "#60a5fa"}"></span>`}
                      <span>${escapeHtml(p.name)}${p.apexWins ? ` <span title="${p.apexWins} Apex win(s)" style="color:#fbbf24;font-size:0.72rem">⚡${p.apexWins}</span>` : ""}</span>
                    </div>
                  </td>
                  <td class="hist-num hi">${p.wins}–${Math.max(0, p.games - p.wins)}</td>
                  <td class="hist-num hi">${p.bestScore}</td>
                  <td class="hist-num">${p.avgScore}</td>
                  <td class="hist-num">${p.citadels || 0}</td>
                  <td class="hist-num">${p.stars || 0}</td>
                </tr>
              `
            )
            .join("")}
        </tbody>
      </table>
    `;
  }

  const recent = h.recentMatches || [];
  if (recent.length === 0) {
    recEl.innerHTML = `<div class="muted" style="font-size:0.82rem">Completed matches will be saved here automatically.</div>`;
  } else {
    recEl.innerHTML = `<div class="hist-matches">${recent
      .slice(0, 6)
      .map((m) => {
        const w = m.winner;
        const runners = (m.standings || [])
          .filter((s) => s.id !== w?.id)
          .slice(0, 3)
          .map((s) => `${escapeHtml(s.name)}${s.isBot ? "🤖" : ""} ${s.score}`)
          .join(" · ");
        const diff = m.aiDifficulty || "normal";
        return `
          <div class="hist-match">
            <div class="hist-match-top">
              <div class="hist-winner">
                <span>👑</span>
                <span class="player-swatch" style="background:${w?.color || "#fbbf24"}"></span>
                <span>${escapeHtml(w?.name || "Draw")}${w?.isBot ? " 🤖" : ""}</span>
                <span style="color:#fde047">${w?.score ?? 0}</span>
              </div>
              <div class="hist-meta">
                <span class="hist-diff ${diff}">${diff}</span>
                <span>${formatDuration(m.durationSec)}</span>
                <span>${formatAgo(m.finishedAt)}</span>
              </div>
            </div>
            ${runners ? `<div class="hist-runners">${runners}${m.winTiebreak ? ` · Tiebreak: ${escapeHtml(m.winTiebreak)}` : ""}</div>` : ""}
          </div>
        `;
      })
      .join("")}</div>`;
  }
}

// ================= 4. ACTIVE GAMEPLAY (STANDALONE ERA OR LIVE ROOM) =================
// `fresh` starts a new Practice run instead of resuming; `restart` replays an Archive day from round 1.
async function openStandaloneGame(gameId, mode = "daily", { date = null, fresh = false, restart = false } = {}) {
  unmountGame();
  state.activePage = "play";
  state.room = null;
  state.standalone = { gameId, mode, date };

  hideAllViews();
  $("room-view").classList.remove("hidden");
  $("leave-room-btn").classList.remove("hidden");
  $("leave-room-btn").textContent =
    mode === "archive" && date ? "← Archive" : gameId === "era" ? "← Era" : "← Hub";
  $("room-crumb").classList.remove("hidden");
  $("brand-block").classList.add("hidden");
  $("copy-link-btn").classList.add("hidden");
  $("players-bar").classList.add("hidden");
  $("start-game-btn").classList.add("hidden");
  $("back-lobby-btn").classList.add("hidden");

  const meta = state.games.find((g) => g.id === gameId);
  $("room-game-name").textContent = meta?.name || "Era";
  updateUrlState(null, gameId, mode, date);

  const stage = $("game-stage");
  stage.innerHTML = "";
  const token = mountToken;
  const mod = await import(`./games/${gameId}.js`);
  if (token !== mountToken) return;
  state.mountedGameId = gameId;
  state.mountedModule = mod.createClient();
  state.mountedModule.mount(stage, {
    playerId: state.playerId,
    topbarCenter: $("topbar-center"),
    standaloneMode: mode,
    archiveDate: date,
    fresh,
    restart,
    // Switching mode mid-game swaps the current history entry, so Back still lands on Era Home.
    // Opening a day from the archive list is a step deeper, so it adds one.
    openMode: (nextMode, { replace = true, ...opts } = {}) => {
      const open = () => openStandaloneGame(gameId, nextMode, opts);
      if (replace) withUrlReplace(open);
      else open();
    },
    showToast,
    setPlayerName: syncEraProfileName,
    getUser: () => state.user,
    getAuthProviders: () => state.authProviders,
    getDiscordLoginUrl,
    getGoogleLoginUrl,
    sendAction: (action) => send({ type: "game_action", action }),
    getHistory: () => state.history,
  });
}

async function renderRoom() {
  const room = state.room;
  if (!room) return;
  state.activePage = "play";

  hideAllViews();
  $("room-view").classList.remove("hidden");
  $("leave-room-btn").classList.remove("hidden");
  $("leave-room-btn").textContent = room.gameId === "sprawl" ? "← Sprawl" : room.gameId === "era" ? "← Era" : "← Hub";
  $("room-crumb").classList.remove("hidden");
  $("brand-block").classList.add("hidden");
  $("copy-link-btn").classList.remove("hidden");
  $("players-bar").classList.remove("hidden");
  updateUrlState(room.code, null);

  $("room-game-name").textContent = room.gameName;
  $("room-code").textContent = room.code;

  const isHost = room.hostId === state.playerId;
  const startBtn = $("start-game-btn");
  const backBtn = $("back-lobby-btn");

  startBtn.classList.toggle("hidden", !(isHost && !room.persistent && room.status !== "playing"));
  startBtn.textContent = room.status === "finished" ? "Play Again" : "Start Game";
  backBtn.classList.toggle("hidden", !(isHost && !room.persistent && room.status !== "lobby"));

  const playersBar = $("players-bar");
  playersBar.innerHTML = "";
  for (const p of room.players) {
    const dot = document.createElement("span");
    dot.className = "player-dot";
    dot.style.background = p.color;
    dot.textContent = (p.name || "?").slice(0, 1).toUpperCase();
    dot.title = `${p.name}${p.id === state.playerId ? " (You)" : ""}${p.id === room.hostId ? " • Host" : ""}`;
    playersBar.appendChild(dot);
  }

  const stage = $("game-stage");
  if (room.status === "lobby") {
    unmountGame();
    stage.innerHTML = `
      <div class="lobby-wait">
        <h3 style="margin-top:0">${escapeHtml(room.gameName)}</h3>
        <p class="muted">Room <span class="code-badge">${escapeHtml(room.code)}</span> — click the code above to copy the invite link.</p>
        <p class="muted">${isHost ? "Click <strong>Start Game</strong> in the top right when ready." : "Waiting for host to start…"}</p>
      </div>
    `;
    return;
  }

  if (state.mountedGameId !== room.gameId) {
    unmountGame();
    stage.innerHTML = "";
    const token = mountToken;
    const mod = await import(`./games/${room.gameId}.js`);
    if (token !== mountToken) return;
    state.mountedGameId = room.gameId;
    state.mountedModule = mod.createClient();
    state.mountedModule.mount(stage, {
      playerId: state.playerId,
      topbarCenter: $("topbar-center"),
      showToast,
      setPlayerName: syncEraProfileName,
      getUser: () => state.user,
      getAuthProviders: () => state.authProviders,
      getDiscordLoginUrl,
      getGoogleLoginUrl,
      sendAction: (action) => send({ type: "game_action", action }),
      getHistory: () => state.history,
    });
  }

  state.mountedModule.onState(room);
}

// ================= TOPBAR & GLOBAL EVENTS =================
$("join-code-btn").addEventListener("click", () => {
  const code = joinCodeInput.value.trim().toUpperCase();
  if (!code) return showToast("Enter a 4-character room code.");
  send({ type: "join_room", code, playerName: nameInput.value });
});

joinCodeInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") $("join-code-btn").click();
});

$("copy-link-btn").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(location.href);
    showToast("Invite link copied!");
  } catch {
    showToast(location.href);
  }
});

$("start-game-btn").addEventListener("click", () => send({ type: "start_game" }));
$("back-lobby-btn").addEventListener("click", () => send({ type: "return_to_lobby" }));
$("leave-room-btn").addEventListener("click", goUp);

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

connect();
