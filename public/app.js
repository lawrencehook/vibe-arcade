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
  toastTimer = setTimeout(() => toastEl.classList.add("hidden"), 3200);
}

function send(msg) {
  if (state.ws && state.ws.readyState === WebSocket.OPEN) {
    state.ws.send(JSON.stringify(msg));
  }
}

function connect() {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const basePath = location.pathname.endsWith("/")
    ? location.pathname
    : location.pathname.replace(/\/[^/]*$/, "/");
  const ws = new WebSocket(`${proto}//${location.host}${basePath}`);
  state.ws = ws;

  ws.addEventListener("open", () => {
    connStatus.textContent = "Connected";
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
        if (!state.room) renderRooms();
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

  const grid = $("games-grid");
  grid.innerHTML = "";
  if (state.games.length === 0) {
    grid.innerHTML = `<div class="panel muted">No games registered yet—ready to plug in Game #1!</div>`;
  } else {
    for (const g of state.games) {
      const card = document.createElement("div");
      card.className = "game-card";
      card.innerHTML = `
        <h3>${escapeHtml(g.name)}</h3>
        <p>${escapeHtml(g.tagline)}</p>
        <div class="game-meta">
          <span>${g.minPlayers}–${g.maxPlayers} players</span>
          <button class="btn primary">Create Room</button>
        </div>
      `;
      card.querySelector("button").addEventListener("click", () => {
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
    list.innerHTML = `<div class="panel muted">No open rooms right now. Create one above!</div>`;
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
        <span class="muted" style="margin-left:8px">Host: ${escapeHtml(r.hostName)} • ${r.playerCount}/${r.maxPlayers} • ${escapeHtml(r.status)}</span>
      </div>
      <button class="btn secondary" ${canJoin ? "" : "disabled"}>Join</button>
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
}

async function renderRoom() {
  const room = state.room;
  if (!room) return;

  $("hub-view").classList.add("hidden");
  $("room-view").classList.remove("hidden");
  updateUrlRoom(room.code);

  $("room-game-name").textContent = room.gameName;
  $("room-game-tagline").textContent = room.gameTagline;
  $("room-code").textContent = room.code;

  const isHost = room.hostId === state.playerId;
  const startBtn = $("start-game-btn");
  const backBtn = $("back-lobby-btn");

  startBtn.classList.toggle("hidden", !(isHost && room.status !== "playing"));
  startBtn.textContent = room.status === "finished" ? "Play Again" : "Start Game";
  backBtn.classList.toggle("hidden", !(isHost && room.status !== "lobby"));

  const playersBar = $("players-bar");
  playersBar.innerHTML = "";
  for (const p of room.players) {
    const chip = document.createElement("div");
    chip.className = "player-chip";
    const tags = [];
    if (p.id === room.hostId) tags.push("Host");
    if (p.id === state.playerId) tags.push("You");
    chip.innerHTML = `
      <span class="player-swatch" style="background:${p.color}"></span>
      <span>${escapeHtml(p.name)}</span>
      ${tags.length ? `<span class="muted">(${tags.join(", ")})</span>` : ""}
    `;
    playersBar.appendChild(chip);
  }

  const stage = $("game-stage");
  if (room.status === "lobby") {
    unmountGame();
    stage.innerHTML = `
      <div style="text-align:center;max-width:440px">
        <h3 style="margin-top:0">Waiting in Lobby</h3>
        <p class="muted">Share room code <span class="code-badge">${escapeHtml(room.code)}</span> or click <strong>Copy Invite Link</strong> to invite friends.</p>
        <p class="muted">${isHost ? "Click <strong>Start Game</strong> whenever you're ready." : "Waiting for host to start…"}</p>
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
