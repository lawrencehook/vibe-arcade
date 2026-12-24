// MapTap-inspired Era Group Dashboard:
// - Daily R1–R5 Score Grid with ◀ ▶ day switcher & unplayed signed-in member rows
// - Monthly Standings with 1st/2nd/3rd daily podium medals & 🎯 exact counts
// - Today's Five per-round bars (group avg + best pin) & Better Than Usual delta bars
// - Group Pulse tiles (group streak, monthly games, exacts) & Join Activity feed
// - Tufte-style Score Spread box-and-whisker SVG plot (Median / Best / Steadiest)
// Score Spread and Better Than Usual only appear once MIN_GROUP_PLAYERS people have finished a Daily.

const MIN_GROUP_PLAYERS = 3;

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function scoreColor(score) {
  if (score == null) return "var(--muted)";
  if (score >= 950) return "#34d399";
  if (score >= 750) return "#4ade80";
  if (score >= 500) return "#fbbf24";
  if (score >= 250) return "#fb923c";
  return "#f87171";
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

function formatLongDate(dateKey) {
  if (!dateKey) return "";
  try {
    const d = new Date(`${dateKey}T12:00:00Z`);
    return d.toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });
  } catch {
    return dateKey;
  }
}

function formatAgo(iso) {
  if (!iso) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 60) return "just now";
  const m = Math.floor(diffSec / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 14) return `${d}d ago`;
  return formatShortDate(String(iso).slice(0, 10));
}

function renderAvatar(avatarUrl, name) {
  if (avatarUrl) {
    return `<img class="lb-avatar" src="${escapeHtml(avatarUrl)}" alt="" />`;
  }
  return "";
}

function medalLabel(idx) {
  if (idx === 0) return "🥇";
  if (idx === 1) return "🥈";
  if (idx === 2) return "🥉";
  return String(idx + 1);
}

/** Fades the clipped edge of any `.scroll-cue` table so it's clear there are more columns to swipe to. */
export function attachScrollCues(root) {
  for (const wrap of root.querySelectorAll(".scroll-cue")) {
    const scroller = wrap.querySelector(".scroll-cue-body");
    const update = () => {
      const max = scroller.scrollWidth - scroller.clientWidth;
      wrap.classList.toggle("more-right", max > 4 && scroller.scrollLeft < max - 4);
      wrap.classList.toggle("more-left", max > 4 && scroller.scrollLeft > 4);
    };
    scroller.addEventListener("scroll", update, { passive: true });
    // Observing the elements themselves lets the observer go away with them on the next render
    const ro = new ResizeObserver(update);
    ro.observe(scroller);
    if (scroller.firstElementChild) ro.observe(scroller.firstElementChild);
    update();
  }
}

function renderScoreSpreadSvg(spreadData, { sortMode, currentPlayerId }) {
  const qualified = [...(spreadData?.qualified || [])];
  const under = [...(spreadData?.underThreshold || [])];

  if (sortMode === "best") {
    qualified.sort((a, b) => b.best - a.best || b.median - a.median);
  } else if (sortMode === "steadiest") {
    qualified.sort((a, b) => a.iqr - b.iqr || b.median - a.median);
  } else {
    qualified.sort((a, b) => b.median - a.median || b.best - a.best);
  }

  const allScores = [
    ...qualified.flatMap((p) => p.points.map((pt) => pt.score)),
    ...under.flatMap((p) => p.points.map((pt) => pt.score)),
  ];

  if (allScores.length === 0) {
    return `<div class="muted era-empty-lb">Complete a few daily runs to plot player score spreads here.</div>`;
  }

  const minVal = Math.min(...allScores);
  // Snap axis min down to nearest 500 (with small floor padding), max always 5000
  const axisMin = Math.max(0, Math.floor((minVal - 250) / 500) * 500);
  const axisMax = 5000;
  const span = Math.max(500, axisMax - axisMin);

  const ticks = [];
  const step = span <= 2500 ? 500 : 1000;
  for (let v = Math.ceil(axisMin / step) * step; v <= axisMax; v += step) {
    ticks.push(v);
  }

  const pct = (val) => Math.max(0, Math.min(100, ((val - axisMin) / span) * 100));

  const renderTrackHtml = (player, isQualified) => {
    const gridLines = ticks
      .map(
        (t) =>
          `<i class="ed-sp-grid" style="left:${pct(t).toFixed(2)}%"></i>`
      )
      .join("");

    let boxPart = "";
    if (isQualified) {
      const wx1 = pct(player.whiskerLow);
      const wx2 = pct(player.whiskerHigh);
      const qx1 = pct(player.q1);
      const qx2 = pct(player.q3);
      const medX = pct(player.median);
      boxPart = `
        <i class="ed-sp-whisker" style="left:${wx1.toFixed(2)}%;width:${Math.max(0.4, wx2 - wx1).toFixed(2)}%"></i>
        <i class="ed-sp-cap" style="left:${wx1.toFixed(2)}%"></i>
        <i class="ed-sp-cap" style="left:${wx2.toFixed(2)}%"></i>
        <i class="ed-sp-box" style="left:${qx1.toFixed(2)}%;width:${Math.max(1.2, qx2 - qx1).toFixed(2)}%"></i>
        <i class="ed-sp-med" style="left:${medX.toFixed(2)}%"></i>
      `;
    }

    const dots = player.points
      .map((pt) => {
        const cx = pct(pt.score).toFixed(2);
        const title = `${formatShortDate(pt.dateKey)}: ${pt.score.toLocaleString()}${pt.outlier ? " (unusual day)" : ""}`;
        return `<span class="ed-sp-dot ${pt.outlier ? "outlier" : ""}" style="left:${cx}%" title="${escapeHtml(title)}"></span>`;
      })
      .join("");

    return `<div class="ed-sp-canvas">${gridLines}${boxPart}${dots}</div>`;
  };

  const renderRow = (p, isQualified) => `
    <div class="ed-spread-row ${p.playerId === currentPlayerId ? "me" : ""}">
      <div class="ed-spread-name">
        ${renderAvatar(p.avatarUrl, p.name)}
        <span>${escapeHtml(p.name)}</span>
      </div>
      <div class="ed-spread-track">${renderTrackHtml(p, isQualified)}</div>
      <div class="ed-spread-days" title="Median ${p.median.toLocaleString()} · Best ${p.best.toLocaleString()}">${p.days}</div>
    </div>
  `;

  const axisRow = `
    <div class="ed-spread-axis-row">
      <div></div>
      <div class="ed-spread-axis">
        ${ticks
          .map(
            (t) =>
              `<span class="ed-spread-tick" style="left:${pct(t).toFixed(2)}%">${t.toLocaleString()}</span>`
          )
          .join("")}
      </div>
      <div></div>
    </div>
  `;

  return `
    <div class="ed-spread-wrap">
      <div class="ed-spread-head-row">
        <span></span>
        <span></span>
        <span class="ed-spread-days-hd">days</span>
      </div>
      ${qualified.length > 0 ? qualified.map((p) => renderRow(p, true)).join("") : ""}
      ${axisRow}
      ${
        under.length > 0
          ? `
            <div class="ed-spread-divider">FEWER THAN 4 DAYS</div>
            ${under.map((p) => renderRow(p, false)).join("")}
          `
          : ""
      }
      <div class="ed-spread-legend">
        <span><i class="ed-leg-box"></i> middle half of days</span>
        <span><i class="ed-leg-med"></i> median</span>
        <span><i class="ed-leg-dot"></i> one day</span>
        <span><i class="ed-leg-out"></i> unusual day</span>
      </div>
    </div>
  `;
}

function renderBetterThanUsual(btu, maxDelta) {
  return `
    <div class="ed-subhead" style="margin-top:10px">BETTER THAN USUAL · VS. LAST 30 DAYS</div>
    ${
      btu?.positive?.length
        ? `
          <div class="ed-btu-list">
            ${btu.positive
              .map((b) => {
                const wPct = Math.max(12, Math.round((b.delta / maxDelta) * 100));
                return `
                  <div class="ed-btu-row">
                    <div class="ed-btu-name">${renderAvatar(b.avatarUrl, b.name)}<strong>${escapeHtml(b.name)}</strong></div>
                    <div class="ed-btu-nums"><strong>${b.score.toLocaleString()}</strong> <span>usually ${b.usual.toLocaleString()}</span></div>
                    <div class="ed-btu-bar-bg"><div class="ed-btu-bar-fill" style="width:${wPct}%"></div></div>
                    <div class="ed-btu-delta">+${b.delta.toLocaleString()}</div>
                  </div>
                `;
              })
              .join("")}
          </div>
          ${
            btu.belowCount > 0
              ? `<div class="muted" style="font-size:0.74rem;margin-top:4px">${btu.belowCount} below their usual</div>`
              : ""
          }
        `
        : `<div class="muted" style="font-size:0.8rem">${
            btu?.belowCount > 0
              ? `${btu.belowCount} player${btu.belowCount === 1 ? "" : "s"} below their 30-day usual today — tough set!`
              : "Players with 2+ daily runs get compared against their 30-day baseline here."
          }</div>`
    }
  `;
}

function renderSmallGroupNote(groupSize) {
  const left = MIN_GROUP_PLAYERS - groupSize;
  return `
    <div class="panel ed-card ed-unlock-note">
      <span class="ed-unlock-pips" aria-hidden="true">${Array.from(
        { length: MIN_GROUP_PLAYERS },
        (_, i) => `<i class="${i < groupSize ? "on" : ""}"></i>`
      ).join("")}</span>
      <span><strong>Group comparisons unlock at ${MIN_GROUP_PLAYERS} players.</strong> Score Spread and Better Than Usual appear once ${left} more ${left === 1 ? "person finishes" : "people finish"} a Daily.</span>
    </div>
  `;
}

export function createEraDashboard(container, options = {}) {
  let data = null;
  let selectedDate = null;
  let selectedMonth = null;
  let monthSort = "total"; // "total" | "avg"
  let spreadSort = "median"; // "median" | "best" | "steadiest"
  let spreadScope = "month"; // "month" | "allTime"
  let spreadScopePicked = false;
  let spreadOpen = true;
  let loading = false;

  async function load(date = selectedDate, month = selectedMonth) {
    selectedDate = date || null;
    selectedMonth = month || null;
    loading = true;
    if (!data) {
      container.innerHTML = `<div class="panel muted" style="text-align:center;padding:24px">Loading Era Group Dashboard…</div>`;
    }
    try {
      const qs = new URLSearchParams();
      if (selectedDate) qs.set("date", selectedDate);
      if (selectedMonth) qs.set("month", selectedMonth);
      const res = await fetch(`./api/era/dashboard?${qs.toString()}`);
      if (!res.ok) throw new Error("Failed to load dashboard");
      data = await res.json();
      selectedDate = data.today.dateKey;
      selectedMonth = data.month.monthKey;
      // Default Score Spread to allTime when this month is too thin to compare anyone
      if (
        !spreadScopePicked &&
        ((data.activePlayerCount?.month ?? 0) < MIN_GROUP_PLAYERS ||
          ((data.scoreSpread?.month?.qualified?.length || 0) === 0 &&
            (data.scoreSpread?.allTime?.qualified?.length || 0) > 0))
      ) {
        spreadScope = "allTime";
      }
    } catch {
      if (!data) {
        container.innerHTML = `<div class="panel muted">Could not load Era dashboard.</div>`;
      }
    } finally {
      loading = false;
      render();
    }
  }

  function render() {
    if (!data) return;
    const pid = options.getPlayerId?.() || null;
    const t = data.today;
    const m = data.month;
    const isToday = t.dateKey === data.todayKey;

    const sortedStandings = [...(m.standings || [])].sort((a, b) =>
      monthSort === "avg"
        ? b.avgScore - a.avgScore || b.totalScore - a.totalScore
        : b.totalScore - a.totalScore || b.avgScore - a.avgScore
    );

    const bestRoundAvg = Math.max(1, ...t.roundSummary.map((r) => r.avgScore || 0));
    const maxDelta = Math.max(1, ...(t.betterThanUsual?.positive || []).map((b) => b.delta || 0));
    const groupSize = data.activePlayerCount?.allTime ?? 0;
    const showGroupAnalytics = groupSize >= MIN_GROUP_PLAYERS;
    const activeSpread = spreadScope === "allTime" ? data.scoreSpread?.allTime : data.scoreSpread?.month;

    container.innerHTML = `
      <div class="ed-root ${loading ? "is-loading" : ""}">
        <!-- ROW 1: Daily R1-R5 Score Grid + Monthly Standings -->
        <div class="ed-grid-2">
          <!-- Left: Daily R1-R5 Grid -->
          <div class="panel ed-card">
            <div class="ed-card-head">
              <div class="ed-head-left">
                <span class="ed-pill-title">${isToday ? `Today · ${formatShortDate(t.dateKey)}` : formatShortDate(t.dateKey)}</span>
                <span class="ed-theme-sub">✦ ${escapeHtml(t.theme)}</span>
              </div>
              <div class="ed-nav-group">
                <button class="ed-nav-btn" id="ed-day-prev" ${t.prevDateKey ? "" : "disabled"} title="Previous day">◀</button>
                <button class="ed-nav-btn" id="ed-day-next" ${t.nextDateKey ? "" : "disabled"} title="Next day">▶</button>
              </div>
            </div>
            <div class="scroll-cue"><div class="ed-tbl-scroll scroll-cue-body">
              <table class="hist-tbl ed-tbl">
                <thead>
                  <tr>
                    <th>Player</th>
                    <th class="hist-num">R1</th>
                    <th class="hist-num">R2</th>
                    <th class="hist-num">R3</th>
                    <th class="hist-num">R4</th>
                    <th class="hist-num">R5</th>
                    <th class="hist-num">Total</th>
                  </tr>
                </thead>
                <tbody>
                  ${
                    t.rows.length === 0
                      ? `<tr><td colspan="7" class="muted" style="padding:14px 6px">No completed runs for ${formatShortDate(t.dateKey)} yet.</td></tr>`
                      : t.rows
                          .map((r) => {
                            const isMe = r.playerId === pid;
                            if (!r.played) {
                              return `
                                <tr class="ed-unplayed ${isMe ? "me" : ""}">
                                  <td><div class="hist-player">${renderAvatar(r.avatarUrl, r.name)}<span>${escapeHtml(r.name)}</span></div></td>
                                  <td class="hist-num">—</td><td class="hist-num">—</td><td class="hist-num">—</td><td class="hist-num">—</td><td class="hist-num">—</td>
                                  <td class="hist-num">—</td>
                                </tr>
                              `;
                            }
                            return `
                              <tr class="${isMe ? "me" : ""}">
                                <td><div class="hist-player">${renderAvatar(r.avatarUrl, r.name)}<strong>${escapeHtml(r.name)}</strong></div></td>
                                ${r.rounds
                                  .map((rd) => {
                                    if (!rd) return `<td class="hist-num muted">—</td>`;
                                    const col = scoreColor(rd.score);
                                    const title = `${rd.diff === 0 ? "Exact!" : `${rd.diff}y off`}${rd.hintUsed ? " · Hint (−35%)" : ""}`;
                                    return `<td class="hist-num ed-rscore" style="color:${col}" title="${escapeHtml(title)}">${rd.hintUsed ? `<sup class="ed-hint-sup">💡</sup>` : ""}${rd.score}</td>`;
                                  })
                                  .join("")}
                                <td class="hist-num hi ed-total-col">${r.totalScore.toLocaleString()}</td>
                              </tr>
                            `;
                          })
                          .join("")
                  }
                </tbody>
                ${
                  t.playedCount > 1
                    ? `
                      <tfoot>
                        <tr class="ed-foot-row">
                          <td><strong>Group avg</strong></td>
                          ${t.roundSummary
                            .map((rs) => `<td class="hist-num">${rs.avgScore}</td>`)
                            .join("")}
                          <td class="hist-num hi">${t.groupAvg.toLocaleString()}</td>
                        </tr>
                      </tfoot>
                    `
                    : ""
                }
              </table>
            </div></div>
          </div>

          <!-- Right: Monthly Standings -->
          <div class="panel ed-card">
            <div class="ed-card-head">
              <div class="ed-head-left">
                <span class="ed-section-title">${escapeHtml(m.monthLabel.toUpperCase())} STANDINGS</span>
              </div>
              <div class="ed-nav-group">
                <button class="ed-sort-chip ${monthSort === "total" ? "active" : ""}" data-msort="total">Total</button>
                <button class="ed-sort-chip ${monthSort === "avg" ? "active" : ""}" data-msort="avg">Avg</button>
                <button class="ed-nav-btn" id="ed-month-prev" ${m.prevMonthKey ? "" : "disabled"} title="Previous month">◀</button>
                <button class="ed-nav-btn" id="ed-month-next" ${m.nextMonthKey ? "" : "disabled"} title="Next month">▶</button>
              </div>
            </div>
            <div class="scroll-cue"><div class="ed-tbl-scroll scroll-cue-body">
              <table class="hist-tbl ed-tbl">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Player</th>
                    <th class="hist-num">Total</th>
                    <th class="hist-num">Games</th>
                    <th class="hist-num">Avg</th>
                    <th class="hist-num">1st</th>
                    <th class="hist-num">2nd</th>
                    <th class="hist-num">3rd</th>
                    <th class="hist-num" title="Exact 1,000s">🎯</th>
                  </tr>
                </thead>
                <tbody>
                  ${
                    sortedStandings.length === 0
                      ? `<tr><td colspan="9" class="muted" style="padding:14px 6px">No completed runs in ${escapeHtml(m.monthLabel)} yet.</td></tr>`
                      : sortedStandings
                          .map(
                            (p, idx) => `
                              <tr class="${p.playerId === pid ? "me" : ""}">
                                <td style="color:var(--muted)">${medalLabel(idx)}</td>
                                <td><div class="hist-player">${renderAvatar(p.avatarUrl, p.name)}<strong>${escapeHtml(p.name)}</strong></div></td>
                                <td class="hist-num hi ed-total-col">${p.totalScore.toLocaleString()}</td>
                                <td class="hist-num">${p.games}</td>
                                <td class="hist-num">${p.avgScore.toLocaleString()}</td>
                                <td class="hist-num" style="color:${p.firsts ? "#fbbf24" : "var(--muted)"}">${p.firsts || "—"}</td>
                                <td class="hist-num" style="color:${p.seconds ? "#cbd5e1" : "var(--muted)"}">${p.seconds || "—"}</td>
                                <td class="hist-num" style="color:${p.thirds ? "#fb923c" : "var(--muted)"}">${p.thirds || "—"}</td>
                                <td class="hist-num" style="color:${p.exacts ? "#34d399" : "var(--muted)"}">${p.exacts || "—"}</td>
                              </tr>
                            `
                          )
                          .join("")
                  }
                </tbody>
                ${
                  sortedStandings.length > 1
                    ? `
                      <tfoot>
                        <tr class="ed-foot-row">
                          <td></td>
                          <td><strong>Group total</strong></td>
                          <td class="hist-num hi">${m.totals.totalScore.toLocaleString()}</td>
                          <td class="hist-num">${m.totals.games}</td>
                          <td class="hist-num">${m.totals.avgScore.toLocaleString()}</td>
                          <td colspan="3"></td>
                          <td class="hist-num hi">${m.totals.exacts}</td>
                        </tr>
                      </tfoot>
                    `
                    : ""
                }
              </table>
            </div></div>
          </div>
        </div>

        <!-- ROW 2: Leading Month + Group Pulse + Activity | Today's Five + Better Than Usual -->
        <div class="ed-grid-2">
          <!-- Left: Group Pulse & Activity -->
          <div class="panel ed-card ed-stack">
            <div class="ed-subhead">LEADING ${escapeHtml(m.monthLabel.split(" ")[0].toUpperCase())}</div>
            ${
              sortedStandings.length === 0
                ? `<div class="muted" style="font-size:0.82rem">Play today's Era Daily to take the lead.</div>`
                : `<div class="ed-podium-list">${sortedStandings
                    .slice(0, 3)
                    .map(
                      (p, i) => `
                        <div class="ed-podium-item ${i === 0 ? "first" : ""}">
                          <div class="ed-podium-left">
                            <span class="ed-podium-medal">${medalLabel(i)}</span>
                            ${renderAvatar(p.avatarUrl, p.name)}
                            <div>
                              <div class="ed-podium-name">${escapeHtml(p.name)}</div>
                              <div class="ed-podium-meta">${p.games} game${p.games === 1 ? "" : "s"} · avg ${p.avgScore.toLocaleString()} · ${p.firsts} win${p.firsts === 1 ? "" : "s"}${p.exacts ? ` · ${p.exacts} 🎯` : ""}</div>
                            </div>
                          </div>
                          <div class="ed-podium-score">${p.totalScore.toLocaleString()}</div>
                        </div>
                      `
                    )
                    .join("")}</div>`
            }

            <div class="ed-subhead" style="margin-top:6px">THE GROUP</div>
            <div class="ed-pulse-grid">
              <div class="ed-pulse-tile">
                <div class="ed-pulse-val">${m.totals.groupStreak}</div>
                <div class="ed-pulse-lbl">days in a row someone played</div>
              </div>
              <div class="ed-pulse-tile">
                <div class="ed-pulse-val">${m.totals.games}</div>
                <div class="ed-pulse-lbl">games in ${escapeHtml(m.monthLabel.split(" ")[0])}</div>
              </div>
              <div class="ed-pulse-tile">
                <div class="ed-pulse-val">${m.totals.exacts}</div>
                <div class="ed-pulse-lbl">exact 1,000s this month</div>
              </div>
              <div class="ed-pulse-tile">
                <div class="ed-pulse-val">${m.totals.avgScore.toLocaleString()}</div>
                <div class="ed-pulse-lbl">group avg / 5,000</div>
              </div>
            </div>

            ${
              data.activity?.length
                ? `
                  <div class="ed-subhead" style="margin-top:6px">MEMBERS</div>
                  <div class="ed-activity-list">
                    ${data.activity
                      .slice(0, 6)
                      .map(
                        (a) => `
                          <div class="ed-activity-row">
                            <span>👋</span>
                            ${renderAvatar(a.avatarUrl, a.name)}
                            <span class="ed-act-name">${escapeHtml(a.name)}</span>
                            <span class="ed-act-verb">joined</span>
                            <span class="ed-act-time">${escapeHtml(formatAgo(a.joinedAt))}</span>
                          </div>
                        `
                      )
                      .join("")}
                  </div>
                `
                : ""
            }
          </div>

          <!-- Right: Today's Five + Better Than Usual -->
          <div class="panel ed-card ed-stack">
            <div class="ed-today-top">
              <div class="ed-subhead">${isToday ? "TODAY" : "DAILY"} · ${escapeHtml(formatLongDate(t.dateKey).toUpperCase())}</div>
              <div class="ed-today-meta">
                <strong>${t.playedCount}</strong>${t.memberCount > t.playedCount ? ` of ${t.memberCount}` : ""} played${t.playedCount > 1 ? ` · group avg <strong>${t.groupAvg.toLocaleString()}</strong> · total <strong>${t.groupTotal.toLocaleString()}</strong>` : ""}
              </div>
            </div>

            <div class="ed-subhead" style="margin-top:2px">TODAY'S FIVE</div>
            ${
              t.playedCount === 0
                ? `<div class="muted" style="font-size:0.82rem">Per-round group averages and best pins appear once someone finishes today's run.</div>`
                : `
                  <div class="ed-five-list">
                    ${t.roundSummary
                      .map((rs) => {
                        const avgPct = Math.max(2, Math.min(100, (rs.avgScore / 1000) * 100));
                        const bestPct = Math.max(2, Math.min(100, (rs.bestScore / 1000) * 100));
                        const leaders =
                          rs.bestPlayers.length > 2
                            ? `${rs.bestPlayers.slice(0, 2).join(", ")} +${rs.bestPlayers.length - 2}`
                            : rs.bestPlayers.join(", ");
                        return `
                          <div class="ed-five-row">
                            <span class="ed-five-r">R${rs.roundIdx + 1}</span>
                            <div class="ed-five-mid">
                              <div class="ed-five-best">best ${rs.bestScore.toLocaleString()} ${escapeHtml(leaders)}</div>
                              <div class="ed-five-bar-bg">
                                <div class="ed-five-bar-fill" style="width:${avgPct.toFixed(1)}%"></div>
                                <div class="ed-five-best-tick" style="left:${bestPct.toFixed(1)}%" title="Best pin: ${rs.bestScore}"></div>
                              </div>
                            </div>
                            <span class="ed-five-avg" style="color:${scoreColor(rs.avgScore)}">${rs.avgScore}</span>
                          </div>
                        `;
                      })
                      .join("")}
                  </div>
                  <div class="ed-five-legend">
                    <span><i class="ed-leg-bar"></i> group average</span>
                    <span><i class="ed-leg-tick"></i> best pin</span>
                  </div>
                `
            }

            ${showGroupAnalytics ? renderBetterThanUsual(t.betterThanUsual, maxDelta) : ""}
          </div>
        </div>

        <!-- ROW 3: Score Spread plot, or a short note while the group is too small to compare -->
        ${
          showGroupAnalytics
            ? `
              <div class="panel ed-card">
                <div class="ed-card-head">
                  <button class="ed-collapse-btn" id="ed-spread-toggle">
                    <span class="ed-section-title">SCORE SPREAD</span>
                    <span class="muted">${spreadOpen ? "▾" : "▸"}</span>
                  </button>
                  <div class="ed-nav-group">
                    <button class="ed-sort-chip ${spreadScope === "month" ? "active" : ""}" data-sscope="month">${escapeHtml(m.monthLabel.split(" ")[0])}</button>
                    <button class="ed-sort-chip ${spreadScope === "allTime" ? "active" : ""}" data-sscope="allTime">All-Time</button>
                    <span class="ed-sep"></span>
                    <button class="ed-sort-chip ${spreadSort === "median" ? "active" : ""}" data-ssort="median">Median</button>
                    <button class="ed-sort-chip ${spreadSort === "best" ? "active" : ""}" data-ssort="best">Best</button>
                    <button class="ed-sort-chip ${spreadSort === "steadiest" ? "active" : ""}" data-ssort="steadiest">Steadiest</button>
                  </div>
                </div>
                ${spreadOpen ? renderScoreSpreadSvg(activeSpread, { sortMode: spreadSort, currentPlayerId: pid }) : ""}
              </div>
            `
            : renderSmallGroupNote(groupSize)
        }
      </div>
    `;

    attachScrollCues(container);

    // Wire interactive controls
    container.querySelector("#ed-day-prev")?.addEventListener("click", () => {
      if (t.prevDateKey) load(t.prevDateKey, selectedMonth);
    });
    container.querySelector("#ed-day-next")?.addEventListener("click", () => {
      if (t.nextDateKey) load(t.nextDateKey, selectedMonth);
    });
    container.querySelector("#ed-month-prev")?.addEventListener("click", () => {
      if (m.prevMonthKey) load(selectedDate, m.prevMonthKey);
    });
    container.querySelector("#ed-month-next")?.addEventListener("click", () => {
      if (m.nextMonthKey) load(selectedDate, m.nextMonthKey);
    });
    container.querySelectorAll("[data-msort]").forEach((btn) => {
      btn.addEventListener("click", () => {
        monthSort = btn.dataset.msort;
        render();
      });
    });
    container.querySelectorAll("[data-ssort]").forEach((btn) => {
      btn.addEventListener("click", () => {
        spreadSort = btn.dataset.ssort;
        render();
      });
    });
    container.querySelectorAll("[data-sscope]").forEach((btn) => {
      btn.addEventListener("click", () => {
        spreadScope = btn.dataset.sscope;
        spreadScopePicked = true;
        render();
      });
    });
    container.querySelector("#ed-spread-toggle")?.addEventListener("click", () => {
      spreadOpen = !spreadOpen;
      render();
    });
  }

  return {
    load,
    refresh() {
      return load(selectedDate, selectedMonth);
    },
  };
}
