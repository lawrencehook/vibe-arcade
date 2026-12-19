const $ = (id) => document.getElementById(id);

const state = {
  ws: null,
  playerId: null,
  games: [],
  rooms: [],
  history: { totals: { matches: 0, humanWins: 0, apexHumanWins: 0 }, leaderboard: [], recentMatches: [] },
  eraSummary: null, // { dateKey, puzzleNumber, daily, allTime, dailyStats, myToday }
  hubLbTab: "era", // "era" | "sprawl"
  room: null,
  standalone: null, // { gameId, mode }
  mountedGameId: null,
  mountedModule: null,
};

const nameInput = $("player-name");
const joinCodeInput = $("join-code");
const connStatus = $("conn-status");
const toastEl = $("toast");

nameInput.value = localStorage.getItem("hub_player_name") || "";
function syncNameHighlight() {
  nameInput.classList.toggle("needs-name", !nameInput.value.trim());
}
syncNameHighlight();
nameInput.addEventListener("input", () => {
  localStorage.setItem("hub_player_name", nameInput.value);
  syncNameHighlight();
});

async function syncEraProfileName(newName) {
  const cleaned = String(newName || "").trim().slice(0, 20);
  if (!cleaned || !state.playerId) return false;
  nameInput.value = cleaned;
  localStorage.setItem("hub_player_name", cleaned);
  syncNameHighlight();
  try {
    const res = await fetch("./api/era/profile", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ playerId: state.playerId, playerName: cleaned }),
    });
    if (res.ok) {
      const data = await res.json();
      if (data.eraLeaderboard) {
        state.eraSummary = data.eraLeaderboard;
        if (!state.room && !state.standalone) renderHub();
      }
      return true;
    }
  } catch {
    // ignore transient error
  }
  return false;
}

nameInput.addEventListener("change", () => {
  if (nameInput.value.trim()) syncEraProfileName(nameInput.value);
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
    setTimeout(connect, 1500);
  });

  ws.addEventListener("message", async (ev) => {
    const msg = JSON.parse(ev.data);
    switch (msg.type) {
      case "hello": {
        state.playerId = msg.playerId;
        state.games = msg.games || [];
        state.rooms = msg.rooms || [];
        if (msg.history) state.history = msg.history;
        if (msg.eraLeaderboard) state.eraSummary = msg.eraLeaderboard;

        // If already playing standalone Era or inside a room, do not reset on WS reconnect
        if (state.standalone) {
          if (state.mountedModule?.onEraLeaderboard && msg.eraLeaderboard) {
            state.mountedModule.onEraLeaderboard(msg.eraLeaderboard);
          }
          break;
        }
        if (state.room) break;

        renderHub();

        const params = new URLSearchParams(location.search);
        const roomParam = params.get("room");
        const gameParam = params.get("game");
        if (roomParam) {
          send({
            type: "join_room",
            code: roomParam,
            playerName: nameInput.value,
          });
        } else if (gameParam === "era") {
          const modeParam = params.get("mode") === "practice" ? "practice" : "daily";
          openStandaloneGame("era", modeParam);
        }
        break;
      }
      case "lobby_rooms":
        state.rooms = msg.rooms || [];
        if (!state.room && !state.standalone) renderHub();
        break;
      case "history_updated":
        if (msg.history) {
          state.history = msg.history;
          if (!state.room && !state.standalone) renderHistory();
          if (state.mountedModule?.onHistory) {
            state.mountedModule.onHistory(state.history);
          }
        }
        break;
      case "era_leaderboard_updated":
        if (msg.eraLeaderboard) {
          state.eraSummary = msg.eraLeaderboard;
          if (!state.room && !state.standalone) {
            renderHub();
          }
          if (state.mountedModule?.onEraLeaderboard) {
            state.mountedModule.onEraLeaderboard(msg.eraLeaderboard);
          }
        }
        break;
      case "room_state":
        state.standalone = null;
        state.room = msg.room;
        await renderRoom();
        break;
      case "left_room":
        unmountGame();
        state.room = null;
        state.standalone = null;
        state.rooms = msg.rooms || [];
        updateUrlState(null, null);
        renderHub();
        break;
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

function updateUrlState(roomCode, standaloneGameId, standaloneMode = null) {
  const url = new URL(location.href);
  if (roomCode) {
    url.searchParams.set("room", roomCode);
    url.searchParams.delete("game");
    url.searchParams.delete("mode");
  } else if (standaloneGameId) {
    url.searchParams.delete("room");
    url.searchParams.set("game", standaloneGameId);
    if (standaloneMode && standaloneMode !== "daily") {
      url.searchParams.set("mode", standaloneMode);
    } else {
      url.searchParams.delete("mode");
    }
  } else {
    url.searchParams.delete("room");
    url.searchParams.delete("game");
    url.searchParams.delete("mode");
  }
  history.replaceState({}, "", url);
}

async function openStandaloneGame(gameId, mode = "daily") {
  unmountGame();
  state.room = null;
  state.standalone = { gameId, mode };

  $("hub-view").classList.add("hidden");
  $("room-view").classList.remove("hidden");
  $("leave-room-btn").classList.remove("hidden");
  $("room-crumb").classList.remove("hidden");
  $("brand-block").classList.add("hidden");
  $("copy-link-btn").classList.add("hidden");
  $("players-bar").classList.add("hidden");
  $("start-game-btn").classList.add("hidden");
  $("back-lobby-btn").classList.add("hidden");

  const meta = state.games.find((g) => g.id === gameId);
  $("room-game-name").textContent = meta?.name || "Era";
  updateUrlState(null, gameId, mode);

  const stage = $("game-stage");
  stage.innerHTML = "";
  const mod = await import(`./games/${gameId}.js`);
  state.mountedGameId = gameId;
  state.mountedModule = mod.createClient();
  state.mountedModule.mount(stage, {
    playerId: state.playerId,
    topbarCenter: $("topbar-center"),
    standaloneMode: mode,
    showToast,
    setPlayerName: syncEraProfileName,
    sendAction: (action) => send({ type: "game_action", action }),
    getHistory: () => state.history,
  });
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

function renderHub() {
  $("hub-view").classList.remove("hidden");
  $("room-view").classList.add("hidden");
  $("leave-room-btn").classList.add("hidden");
  $("room-crumb").classList.add("hidden");
  $("brand-block").classList.remove("hidden");
  $("copy-link-btn").classList.remove("hidden");
  $("players-bar").classList.remove("hidden");
  $("start-game-btn").classList.add("hidden");
  $("back-lobby-btn").classList.add("hidden");
  $("topbar-center").innerHTML = "";

  const grid = $("games-grid");
  grid.innerHTML = "";
  if (state.games.length === 0) {
    grid.innerHTML = `<div class="panel muted">No games registered yet.</div>`;
  } else {
    for (const g of state.games) {
      const liveMain = state.rooms.find(
        (r) => r.code === "MAIN" && r.gameId === g.id
      );
      const card = document.createElement("div");
      card.className = "game-card";

      if (g.supportsDaily) {
        const era = state.eraSummary;
        const myToday = era?.daily?.find((r) => r.playerId === state.playerId);
        const pNum = era?.puzzleNumber || 1;
        const themeTxt = era?.theme ? ` · ${escapeHtml(era.theme)}` : "";
        const finishedCount = era?.dailyStats?.playersFinished || 0;
        const badgeHtml = myToday
          ? `<span class="daily-badge-pill done">✓ Daily #${pNum}: ${myToday.totalScore.toLocaleString()}</span>`
          : `<span class="daily-badge-pill">Daily #${pNum}${themeTxt}${finishedCount > 0 ? ` · ${finishedCount} played` : ""}</span>`;

        card.innerHTML = `
          <div class="game-card-head">
            <h3>${escapeHtml(g.name)}</h3>
            ${badgeHtml}
          </div>
          <p>${escapeHtml(g.tagline)}</p>
          <div class="game-meta">
            <span>Solo Daily · 1–${g.maxPlayers} Versus</span>
            <div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end">
              <button class="btn era-gold-btn sm play-daily-btn">${myToday ? "View Daily" : "Play Daily"}</button>
              <button class="btn secondary sm play-practice-btn">Practice</button>
              <button class="btn ghost sm create-btn">Live Room</button>
            </div>
          </div>
        `;
        card.querySelector(".play-daily-btn").addEventListener("click", () => {
          openStandaloneGame(g.id, "daily");
        });
        card.querySelector(".play-practice-btn").addEventListener("click", () => {
          openStandaloneGame(g.id, "practice");
        });
        card.querySelector(".create-btn").addEventListener("click", () => {
          send({
            type: "create_room",
            gameId: g.id,
            playerName: nameInput.value,
          });
        });
      } else {
        card.innerHTML = `
          <h3>${escapeHtml(g.name)}</h3>
          <p>${escapeHtml(g.tagline)}</p>
          <div class="game-meta">
            <span>${g.minPlayers}–${g.maxPlayers} players</span>
            <div style="display:flex;gap:8px">
              ${liveMain ? `<button class="btn primary sm join-main-btn">Play Live City (${liveMain.playerCount})</button>` : ""}
              <button class="btn ${liveMain ? "secondary" : "primary"} sm create-btn">New Room</button>
            </div>
          </div>
        `;
        if (liveMain) {
          card.querySelector(".join-main-btn").addEventListener("click", () => {
            send({ type: "join_room", code: "MAIN", playerName: nameInput.value });
          });
        }
        card.querySelector(".create-btn").addEventListener("click", () => {
          send({
            type: "create_room",
            gameId: g.id,
            playerName: nameInput.value,
          });
        });
      }
      grid.appendChild(card);
    }
  }

  renderRooms();
  renderHistory();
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

function renderHistory() {
  const lbEl = $("hub-leaderboard");
  const recEl = $("hub-recent-matches");
  const totEl = $("history-totals");
  const leftTitle = $("hub-lb-left-title");
  const rightTitle = $("hub-lb-right-title");
  if (!lbEl || !recEl) return;

  document.querySelectorAll("#hub-lb-tabs .hub-lb-tab").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.lb === state.hubLbTab);
  });

  if (state.hubLbTab === "era") {
    const era = state.eraSummary || { puzzleNumber: 1, dateKey: "", theme: "", daily: [], allTime: [], dailyStats: { playersFinished: 0, avgScore: 0 } };
    if (leftTitle) leftTitle.textContent = `Today's Era Daily #${era.puzzleNumber || 1}${era.theme ? ` · ${era.theme}` : ""}`;
    if (rightTitle) rightTitle.textContent = "All-Time Era Leaderboard";
    if (totEl) {
      const n = era.dailyStats?.playersFinished || 0;
      totEl.textContent = n === 0
        ? `${era.catalogSize || 120} historical events · Be first today`
        : `${n} finished today · Avg ${era.dailyStats.avgScore.toLocaleString()} / 5,000`;
    }

    const dailyRows = era.daily || [];
    if (dailyRows.length === 0) {
      lbEl.innerHTML = `<div class="muted" style="font-size:0.82rem">No scores yet for Daily #${era.puzzleNumber || 1}. Play Era Daily to set the mark!</div>`;
    } else {
      lbEl.innerHTML = `
        <table class="hist-tbl">
          <thead>
            <tr><th>#</th><th>Player</th><th>Rounds</th><th class="hist-num">Score</th><th class="hist-num">Avg Err</th></tr>
          </thead>
          <tbody>
            ${dailyRows
              .slice(0, 10)
              .map(
                (r, i) => `
                  <tr class="${r.playerId === state.playerId ? "me" : ""}">
                    <td style="color:var(--muted)">${i === 0 ? "👑" : i + 1}</td>
                    <td><strong>${escapeHtml(r.name)}</strong></td>
                    <td class="era-lb-emojis">${(r.emojis || []).join("")}</td>
                    <td class="hist-num hi" style="color:var(--gold)">${r.totalScore.toLocaleString()}</td>
                    <td class="hist-num">${Math.round((r.totalDiff || 0) / 5)}y</td>
                  </tr>
                `
              )
              .join("")}
          </tbody>
        </table>
      `;
    }

    const allTimeRows = era.allTime || [];
    if (allTimeRows.length === 0) {
      recEl.innerHTML = `<div class="muted" style="font-size:0.82rem">Daily streaks, best scores, and exact hits appear here.</div>`;
    } else {
      recEl.innerHTML = `
        <table class="hist-tbl">
          <thead>
            <tr><th>#</th><th>Player</th><th class="hist-num">Best</th><th class="hist-num">Avg</th><th class="hist-num">Days</th><th class="hist-num">Streak</th><th class="hist-num">🎯</th></tr>
          </thead>
          <tbody>
            ${allTimeRows
              .slice(0, 10)
              .map(
                (r, i) => `
                  <tr class="${r.playerId === state.playerId ? "me" : ""}">
                    <td style="color:var(--muted)">${i === 0 ? "👑" : i + 1}</td>
                    <td><strong>${escapeHtml(r.name)}</strong></td>
                    <td class="hist-num hi" style="color:var(--gold)">${r.bestScore.toLocaleString()}</td>
                    <td class="hist-num">${r.avgScore.toLocaleString()}</td>
                    <td class="hist-num">${r.dailiesPlayed}</td>
                    <td class="hist-num">${r.currentStreak > 0 ? `🔥${r.currentStreak}` : "—"}</td>
                    <td class="hist-num">${r.totalExact || 0}</td>
                  </tr>
                `
              )
              .join("")}
          </tbody>
        </table>
      `;
    }
    return;
  }

  // Sprawl tab
  if (leftTitle) leftTitle.textContent = "Sprawl All-Time Leaderboard";
  if (rightTitle) rightTitle.textContent = "Recent Sprawl Matches";

  const h = state.history || { totals: { matches: 0 }, leaderboard: [], recentMatches: [] };
  const matchesCount = h.totals?.matches || 0;
  if (totEl) {
    const hw = h.totals?.humanWins || 0;
    totEl.textContent = matchesCount === 0 ? "No matches yet" : `${matchesCount} match${matchesCount === 1 ? "" : "es"} · ${hw} human win${hw === 1 ? "" : "s"}`;
  }

  const rows = (h.leaderboard || []).filter((p) => !p.isBot);
  if (rows.length === 0) {
    lbEl.innerHTML = `<div class="muted" style="font-size:0.82rem">Finish a match to appear on the leaderboard.</div>`;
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
                      <span class="player-swatch" style="background:${p.color || "#60a5fa"}"></span>
                      <span>${escapeHtml(p.name)}${p.isBot ? " 🤖" : ""}${p.apexWins ? ` <span title="${p.apexWins} Apex win(s)" style="color:#fbbf24;font-size:0.72rem">⚡${p.apexWins}</span>` : ""}</span>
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

function renderRooms() {
  const list = $("rooms-list");
  $("rooms-count").textContent = `${state.rooms.length} active`;
  list.innerHTML = "";

  if (state.rooms.length === 0) {
    list.innerHTML = `<div class="panel muted">No open rooms right now.</div>`;
    return;
  }

  for (const r of state.rooms) {
    const row = document.createElement("div");
    row.className = "room-row";
    const canJoin =
      r.playerCount < r.maxPlayers && (r.status !== "playing" || r.dropIn);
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
    list.appendChild(row);
  }
}

function unmountGame() {
  if (state.mountedModule?.unmount) {
    state.mountedModule.unmount();
  }
  state.mountedModule = null;
  state.mountedGameId = null;
  $("topbar-center").innerHTML = "";
}

async function renderRoom() {
  const room = state.room;
  if (!room) return;

  $("hub-view").classList.add("hidden");
  $("room-view").classList.remove("hidden");
  $("leave-room-btn").classList.remove("hidden");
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

  startBtn.classList.toggle(
    "hidden",
    !(isHost && !room.persistent && room.status !== "playing")
  );
  startBtn.textContent = room.status === "finished" ? "Play Again" : "Start Game";
  backBtn.classList.toggle(
    "hidden",
    !(isHost && !room.persistent && room.status !== "lobby")
  );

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
    const mod = await import(`./games/${room.gameId}.js`);
    state.mountedGameId = room.gameId;
    state.mountedModule = mod.createClient();
    state.mountedModule.mount(stage, {
      playerId: state.playerId,
      topbarCenter: $("topbar-center"),
      showToast,
      sendAction: (action) => send({ type: "game_action", action }),
      getHistory: () => state.history,
    });
  }

  state.mountedModule.onState(room);
}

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
$("leave-room-btn").addEventListener("click", async () => {
  if (state.standalone) {
    unmountGame();
    state.standalone = null;
    updateUrlState(null, null);
    await refreshEraLeaderboard();
    renderHub();
    return;
  }
  send({ type: "leave_room" });
});

document.querySelectorAll("#hub-lb-tabs .hub-lb-tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.hubLbTab = btn.dataset.lb;
    renderHistory();
  });
});

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

connect();
