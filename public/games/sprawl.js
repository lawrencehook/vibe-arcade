const TOOLS = [
  { id: "road", key: "1", icon: "═", label: "Road", hint: "Extends reach from Town Hall (fast)" },
  { id: "house", key: "2", icon: "⌂", label: "House", hint: "+2 Pop (+1 near Park/Road, -1 near Factory)" },
  { id: "farm", key: "3", icon: "⚘", label: "Farm", hint: "+3 Food (+1 next to Farm)" },
  { id: "factory", key: "4", icon: "⚙", label: "Factory", hint: "+3 Wealth (+2 next to Road)" },
  { id: "park", key: "5", icon: "♣", label: "Park", hint: "Stabilizes nearby sprawl + boosts Houses" },
  { id: "demolish", key: "6", icon: "✕", label: "Clear", hint: "Remove your own tile" },
];

const TILE_PALETTE = {
  hall: { fill: "#fbbf24", glyph: "★", label: "Town Hall" },
  road: { fill: "#475569", glyph: "═", label: "Road" },
  house: { fill: "#38bdf8", glyph: "⌂", label: "House" },
  farm: { fill: "#4ade80", glyph: "⚘", label: "Farm" },
  factory: { fill: "#fb923c", glyph: "⚙", label: "Factory" },
  park: { fill: "#10b981", glyph: "♣", label: "Park" },
  ruins: { fill: "#334155", glyph: "▒", label: "Ruins (Salvage!)" },
};

export function createClient() {
  let root = null;
  let canvas = null;
  let ctx2d = null;
  let sendAction = null;
  let playerId = null;

  let latestRoom = null;
  let cursors = {};
  let selectedTool = "road";
  let hoverCell = null;
  let cooldownEndLocal = 0;
  let cooldownDuration = 1000;
  let rafId = null;
  let lastCursorSent = "";

  let toolbarEl = null;
  let promptBannerEl = null;
  let cooldownFillEl = null;
  let hoverInfoEl = null;
  let leaderboardEl = null;
  let feedEl = null;
  let resetBtnEl = null;

  const CELL = 26;

  function onKeyDown(e) {
    if (document.activeElement?.tagName === "INPUT") return;
    const match = TOOLS.find((t) => t.key === e.key);
    if (match) {
      selectedTool = match.id;
      renderToolbar();
    }
  }

  function hasMyHall() {
    const gs = latestRoom?.gameState;
    if (!gs) return false;
    const me = gs.leaderboard.find((b) => b.id === playerId);
    return Boolean(me?.hasHall);
  }

  function renderToolbar() {
    if (!toolbarEl) return;
    const needHall = !hasMyHall();
    promptBannerEl.classList.toggle("hidden", !needHall);

    toolbarEl.innerHTML = "";
    for (const t of TOOLS) {
      const btn = document.createElement("button");
      btn.className = `sprawl-tool ${selectedTool === t.id ? "active" : ""}`;
      btn.title = t.hint;
      btn.innerHTML = `
        <span class="sprawl-tool-key">${t.key}</span>
        <span class="sprawl-tool-icon">${t.icon}</span>
        <span>${t.label}</span>
      `;
      btn.addEventListener("click", () => {
        selectedTool = t.id;
        renderToolbar();
      });
      toolbarEl.appendChild(btn);
    }
  }

  function renderSidebars() {
    const gs = latestRoom?.gameState;
    if (!gs) return;

    resetBtnEl.classList.toggle("hidden", !gs.isHost);

    // Leaderboard
    leaderboardEl.innerHTML = "";
    if (gs.leaderboard.length === 0) {
      leaderboardEl.innerHTML = `<div class="muted">No cities founded yet.</div>`;
    } else {
      for (const b of gs.leaderboard) {
        const row = document.createElement("div");
        row.className = "sprawl-lb-row";
        row.innerHTML = `
          <div class="sprawl-lb-name">
            <span class="player-swatch" style="background:${b.color}"></span>
            <strong>${escapeHtml(b.name)}</strong>
            ${b.online ? "" : `<span class="muted">(away)</span>`}
          </div>
          <div class="sprawl-lb-stats">
            <span title="Score"><strong>${b.score}</strong> pts</span>
            <span title="Population / Food">👤${b.pop}/${b.food}</span>
            <span title="Wealth">💰${b.wealth}</span>
            <span title="Tiles">▦${b.tiles}</span>
          </div>
        `;
        leaderboardEl.appendChild(row);
      }
    }

    // Feed
    feedEl.innerHTML = "";
    for (const item of gs.feed) {
      const div = document.createElement("div");
      div.className = "sprawl-feed-item";
      div.style.borderLeftColor = item.color || "#64748b";
      div.textContent = item.text;
      feedEl.appendChild(div);
    }
  }

  function cellFromEvent(ev) {
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    const x = Math.floor(((ev.clientX - rect.left) * scaleX) / CELL);
    const y = Math.floor(((ev.clientY - rect.top) * scaleY) / CELL);
    const gs = latestRoom?.gameState;
    if (!gs || x < 0 || y < 0 || x >= gs.width || y >= gs.height) return null;
    return { x, y };
  }

  function updateHoverText() {
    if (!hoverInfoEl || !latestRoom?.gameState) return;
    if (!hoverCell) {
      const tool = TOOLS.find((t) => t.id === selectedTool);
      hoverInfoEl.textContent = hasMyHall()
        ? `${tool?.label}: ${tool?.hint}`
        : "Click any open tile to place your Town Hall (★)";
      return;
    }
    const cell = latestRoom.gameState.grid[hoverCell.y][hoverCell.x];
    if (!cell) {
      hoverInfoEl.textContent = `(${hoverCell.x}, ${hoverCell.y}) Empty land — click to build ${hasMyHall() ? selectedTool : "Town Hall"}`;
    } else if (cell.type === "ruins") {
      hoverInfoEl.textContent = `(${hoverCell.x}, ${hoverCell.y}) Ruins — build here for 2× speed & +2 salvage score!`;
    } else {
      const owner = latestRoom.gameState.leaderboard.find((b) => b.id === cell.ownerId);
      const spec = TILE_PALETTE[cell.type];
      const stability = cell.stable
        ? "Stable"
        : `Unstable! Crumbling (${cell.decay}/4)`;
      hoverInfoEl.textContent = `(${hoverCell.x}, ${hoverCell.y}) ${owner?.name || "Unknown"}'s ${spec?.label || cell.type} — ${stability}`;
    }
  }

  function draw() {
    rafId = requestAnimationFrame(draw);
    const gs = latestRoom?.gameState;
    if (!gs || !ctx2d) return;

    const now = performance.now();
    const rem = Math.max(0, cooldownEndLocal - now);
    const pct = cooldownDuration > 0 ? Math.min(100, (1 - rem / cooldownDuration) * 100) : 100;
    if (cooldownFillEl) {
      cooldownFillEl.style.width = `${pct}%`;
      cooldownFillEl.style.opacity = rem > 0 ? "1" : "0.35";
    }

    const w = gs.width * CELL;
    const h = gs.height * CELL;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }

    // Background
    ctx2d.fillStyle = "#0b0f18";
    ctx2d.fillRect(0, 0, w, h);

    // Subtle grid lines
    ctx2d.strokeStyle = "rgba(148, 163, 184, 0.12)";
    ctx2d.lineWidth = 1;
    for (let x = 0; x <= gs.width; x++) {
      ctx2d.beginPath();
      ctx2d.moveTo(x * CELL + 0.5, 0);
      ctx2d.lineTo(x * CELL + 0.5, h);
      ctx2d.stroke();
    }
    for (let y = 0; y <= gs.height; y++) {
      ctx2d.beginPath();
      ctx2d.moveTo(0, y * CELL + 0.5);
      ctx2d.lineTo(w, y * CELL + 0.5);
      ctx2d.stroke();
    }

    const pulse = 0.5 + 0.5 * Math.sin(now / 180);

    // Draw tiles
    for (let y = 0; y < gs.height; y++) {
      for (let x = 0; x < gs.width; x++) {
        const t = gs.grid[y][x];
        if (!t) continue;
        const px = x * CELL;
        const py = y * CELL;
        const spec = TILE_PALETTE[t.type] || { fill: "#64748b", glyph: "?" };

        // Territory tint
        ctx2d.fillStyle = t.ownerId ? hexToRgba(t.color, 0.28) : "rgba(100,116,139,0.2)";
        ctx2d.fillRect(px + 1, py + 1, CELL - 2, CELL - 2);

        // Building body
        ctx2d.fillStyle = spec.fill;
        if (t.type === "road") {
          ctx2d.fillRect(px + 4, py + 9, CELL - 8, CELL - 18);
          ctx2d.fillRect(px + 9, py + 4, CELL - 18, CELL - 8);
        } else if (t.type === "ruins") {
          ctx2d.fillStyle = "rgba(100, 116, 139, 0.65)";
          ctx2d.fillRect(px + 4, py + 4, 7, 7);
          ctx2d.fillRect(px + 14, py + 13, 8, 8);
          ctx2d.fillRect(px + 6, py + 15, 5, 5);
        } else {
          ctx2d.fillRect(px + 4, py + 4, CELL - 8, CELL - 8);
        }

        // Owner border
        if (t.ownerId) {
          ctx2d.strokeStyle = t.color;
          ctx2d.lineWidth = t.type === "hall" ? 2.5 : 1.5;
          ctx2d.strokeRect(px + 1.5, py + 1.5, CELL - 3, CELL - 3);
        }

        // Unstable / crumbling overlay
        if (!t.stable && t.ownerId) {
          ctx2d.fillStyle = `rgba(255, 70, 70, ${0.18 + 0.35 * pulse})`;
          ctx2d.fillRect(px + 1, py + 1, CELL - 2, CELL - 2);
        }

        // Glyph
        ctx2d.fillStyle = t.type === "hall" ? "#111827" : "#0b0f18";
        ctx2d.font = "bold 13px system-ui, sans-serif";
        ctx2d.textAlign = "center";
        ctx2d.textBaseline = "middle";
        if (t.type !== "road" && t.type !== "ruins") {
          ctx2d.fillText(spec.glyph, px + CELL / 2, py + CELL / 2 + 0.5);
        }
      }
    }

    // Remote cursors
    for (const [cid, cur] of Object.entries(cursors)) {
      if (cid === playerId) continue;
      const px = cur.x * CELL;
      const py = cur.y * CELL;
      ctx2d.strokeStyle = cur.color || "#fff";
      ctx2d.lineWidth = 2;
      ctx2d.strokeRect(px + 1, py + 1, CELL - 2, CELL - 2);

      ctx2d.font = "600 10px system-ui, sans-serif";
      const label = cur.name || "Player";
      const tw = ctx2d.measureText(label).width + 8;
      const ly = Math.max(2, py - 15);
      ctx2d.fillStyle = cur.color || "#334155";
      ctx2d.fillRect(px, ly, tw, 14);
      ctx2d.fillStyle = "#0b0f18";
      ctx2d.textAlign = "left";
      ctx2d.textBaseline = "top";
      ctx2d.fillText(label, px + 4, ly + 2);
    }

    // Local hover highlight
    if (hoverCell) {
      const px = hoverCell.x * CELL;
      const py = hoverCell.y * CELL;
      ctx2d.strokeStyle = "#ffffff";
      ctx2d.lineWidth = 2;
      ctx2d.strokeRect(px + 1, py + 1, CELL - 2, CELL - 2);
    }
  }

  return {
    mount(container, ctx) {
      root = container;
      sendAction = ctx.sendAction;
      playerId = ctx.playerId;

      if (!document.getElementById("sprawl-styles")) {
        const style = document.createElement("style");
        style.id = "sprawl-styles";
        style.textContent = `
          .sprawl-wrap { width: 100%; display: flex; flex-direction: column; gap: 12px; }
          .sprawl-banner { background: rgba(78, 205, 196, 0.14); border: 1px solid rgba(78, 205, 196, 0.5); color: #bff6f1; padding: 9px 14px; border-radius: 10px; font-weight: 600; text-align: center; }
          .sprawl-controls { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; justify-content: space-between; }
          .sprawl-tools { display: flex; flex-wrap: wrap; gap: 6px; }
          .sprawl-tool { display: inline-flex; align-items: center; gap: 6px; background: #1f2636; color: #eef2ff; border: 1px solid #2b344a; border-radius: 8px; padding: 7px 11px; font-size: 0.88rem; cursor: pointer; }
          .sprawl-tool:hover { border-color: #6c8cff; }
          .sprawl-tool.active { background: #2c3b63; border-color: #6c8cff; box-shadow: 0 0 0 1px #6c8cff inset; }
          .sprawl-tool-key { font-size: 0.72rem; opacity: 0.65; background: rgba(0,0,0,0.3); padding: 1px 5px; border-radius: 4px; }
          .sprawl-tool-icon { font-size: 1rem; }
          .sprawl-cd-track { height: 5px; background: #0b0f18; border-radius: 999px; overflow: hidden; border: 1px solid #2b344a; }
          .sprawl-cd-fill { height: 100%; width: 100%; background: linear-gradient(90deg, #4ecdc4, #6c8cff); transition: width 40ms linear; }
          .sprawl-main { display: grid; grid-template-columns: minmax(0, 1fr) 245px; gap: 14px; align-items: start; }
          @media (max-width: 860px) { .sprawl-main { grid-template-columns: 1fr; } }
          .sprawl-canvas-box { background: #0b0f18; border: 1px solid #2b344a; border-radius: 10px; padding: 8px; overflow-x: auto; }
          .sprawl-canvas { display: block; width: 100%; height: auto; image-rendering: pixelated; cursor: crosshair; }
          .sprawl-hover { margin-top: 8px; font-size: 0.85rem; color: #93a1be; min-height: 1.2em; }
          .sprawl-side { display: flex; flex-direction: column; gap: 12px; }
          .sprawl-card { background: #131823; border: 1px solid #2b344a; border-radius: 10px; padding: 12px; }
          .sprawl-card h4 { margin: 0 0 8px; font-size: 0.88rem; text-transform: uppercase; letter-spacing: 0.06em; color: #93a1be; }
          .sprawl-lb-row { display: flex; flex-direction: column; gap: 2px; padding: 6px 0; border-bottom: 1px solid rgba(43,52,74,0.6); font-size: 0.85rem; }
          .sprawl-lb-row:last-child { border-bottom: none; }
          .sprawl-lb-name { display: flex; align-items: center; gap: 6px; }
          .sprawl-lb-stats { display: flex; gap: 8px; color: #93a1be; font-size: 0.78rem; padding-left: 16px; }
          .sprawl-feed { display: flex; flex-direction: column; gap: 5px; max-height: 210px; overflow-y: auto; }
          .sprawl-feed-item { font-size: 0.8rem; color: #cbd5e1; border-left: 3px solid #64748b; padding-left: 7px; line-height: 1.3; }
        `;
        document.head.appendChild(style);
      }

      root.innerHTML = `
        <div class="sprawl-wrap">
          <div id="sprawl-banner" class="sprawl-banner">★ Click any empty tile on the map to found your Town Hall!</div>
          <div class="sprawl-controls">
            <div id="sprawl-tools" class="sprawl-tools"></div>
            <button id="sprawl-reset" class="btn ghost hidden" style="padding:6px 10px;font-size:0.82rem">Reset Map</button>
          </div>
          <div class="sprawl-cd-track"><div id="sprawl-cd-fill" class="sprawl-cd-fill"></div></div>
          <div class="sprawl-main">
            <div class="sprawl-canvas-box">
              <canvas id="sprawl-canvas" class="sprawl-canvas"></canvas>
              <div id="sprawl-hover" class="sprawl-hover"></div>
            </div>
            <div class="sprawl-side">
              <div class="sprawl-card">
                <h4>Cities</h4>
                <div id="sprawl-lb"></div>
              </div>
              <div class="sprawl-card">
                <h4>Live Feed</h4>
                <div id="sprawl-feed" class="sprawl-feed"></div>
              </div>
            </div>
          </div>
        </div>
      `;

      promptBannerEl = root.querySelector("#sprawl-banner");
      toolbarEl = root.querySelector("#sprawl-tools");
      cooldownFillEl = root.querySelector("#sprawl-cd-fill");
      canvas = root.querySelector("#sprawl-canvas");
      ctx2d = canvas.getContext("2d");
      hoverInfoEl = root.querySelector("#sprawl-hover");
      leaderboardEl = root.querySelector("#sprawl-lb");
      feedEl = root.querySelector("#sprawl-feed");
      resetBtnEl = root.querySelector("#sprawl-reset");

      resetBtnEl.addEventListener("click", () => {
        sendAction({ type: "clear_board" });
      });

      canvas.addEventListener("mousemove", (ev) => {
        const cell = cellFromEvent(ev);
        hoverCell = cell;
        updateHoverText();
        const sig = cell ? `${cell.x},${cell.y},${selectedTool}` : "out";
        if (sig !== lastCursorSent) {
          lastCursorSent = sig;
          sendAction({
            type: "cursor",
            x: cell ? cell.x : -1,
            y: cell ? cell.y : -1,
            tool: selectedTool,
          });
        }
      });

      canvas.addEventListener("mouseleave", () => {
        hoverCell = null;
        updateHoverText();
        lastCursorSent = "out";
        sendAction({ type: "cursor", x: -1, y: -1 });
      });

      canvas.addEventListener("click", (ev) => {
        const cell = cellFromEvent(ev);
        if (!cell) return;
        sendAction({
          type: "place",
          x: cell.x,
          y: cell.y,
          tool: selectedTool,
        });
      });

      window.addEventListener("keydown", onKeyDown);
      renderToolbar();
      rafId = requestAnimationFrame(draw);
    },

    onState(room) {
      latestRoom = room;
      const gs = room.gameState;
      if (gs) {
        cursors = gs.cursors || {};
        const remaining = Math.max(0, (gs.myCooldownUntil || 0) - (gs.serverNow || Date.now()));
        if (remaining > 0) {
          cooldownDuration = Math.max(remaining, 400);
          cooldownEndLocal = performance.now() + remaining;
        }
      }
      renderToolbar();
      renderSidebars();
      updateHoverText();
    },

    onEvent(ev) {
      if (ev?.kind === "cursors") {
        cursors = ev.cursors || {};
      }
    },

    unmount() {
      cancelAnimationFrame(rafId);
      window.removeEventListener("keydown", onKeyDown);
    },
  };
}

function hexToRgba(hex, alpha) {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex || "");
  if (!m) return `rgba(108, 140, 255, ${alpha})`;
  return `rgba(${parseInt(m[1], 16)}, ${parseInt(m[2], 16)}, ${parseInt(m[3], 16)}, ${alpha})`;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
