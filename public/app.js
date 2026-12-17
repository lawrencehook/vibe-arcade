const $ = (id) => document.getElementById(id);

const state = {
  ws: null,
  playerId: null,
  games: [],
  rooms: [],
  room: null,
  mountedGameId: null,
  mountedModule: null,
};

const nameInput = $("player-name");
const joinCodeInput = $("join-code");
const connStatus = $("conn-status");
const toastEl = $("toast");

nameInput.value = localStorage.getItem("hub_player_name") || "";
nameInput.addEventListener("input", () => {
  localStorage.setItem("hub_player_name", nameInput.value);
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
        renderHub();

        const roomParam = new URLSearchParams(location.search).get("room");
        if (roomParam) {
          send({
            type: "join_room",
            code: roomParam,
            playerName: nameInput.value,
          });
        }
        break;
      }
      case "lobby_rooms":
        state.rooms = msg.rooms || [];
        if (!state.room) renderHub();
        break;
      case "room_state":
        state.room = msg.room;
        await renderRoom();
        break;
      case "left_room":
        unmountGame();
        state.room = null;
        state.rooms = msg.rooms || [];
        updateUrlRoom(null);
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

function updateUrlRoom(code) {
  const url = new URL(location.href);
  if (code) {
    url.searchParams.set("room", code);
  } else {
    url.searchParams.delete("room");
  }
  history.replaceState({}, "", url);
}

function renderHub() {
  $("hub-view").classList.remove("hidden");
  $("room-view").classList.add("hidden");
  $("leave-room-btn").classList.add("hidden");
  $("room-crumb").classList.add("hidden");
  $("brand-block").classList.remove("hidden");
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
      grid.appendChild(card);
    }
  }

  renderRooms();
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
  updateUrlRoom(room.code);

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
      sendAction: (action) => send({ type: "game_action", action }),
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
$("leave-room-btn").addEventListener("click", () => send({ type: "leave_room" }));

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

connect();
