# SPRAWL — Official Rulebook & Complete Mechanics Reference

> **Players:** 1–12 (auto-fills with AI neighbors to a minimum of 3 cities)  
> **Duration:** 3 minutes (120 simulation ticks @ 1.5s/tick) or first to **200 👑**  
> **Tools:** `Build` (`1`), `Road` (`2`), `Bloom` (`3`), plus `Right-Click` Demolish  
> **Source of truth:** `server/games/sprawl.js` (Sprawl v4)

---

## 1. Objective, Victory & Tiebreakers

A match ends immediately when **either** condition is met:
1. **Score Victory:** Any city reaches **200 👑** (`score >= 200`) after any placement or simulation tick.
2. **Time Victory:** The 3-minute round clock (`120` ticks × `1.5s`) hits `0:00`. The clock does **not** begin counting down until at least one Town Hall has been founded.

### Exact Tiebreaker Order
If two or more cities are tied on score when the match ends (including simultaneous mutual Trade Links pushing two cities past 200 on the exact same click), ties break strictly in this order:
1. **Highest Score** (rounded integer, minimum `0`)
2. **Most Intact Citadels** (`✦`)
3. **Most Total Owned Tiles** (includes Roads, Blooms, Builds, Hall — even unstable ones)

After a match ends, the **Victory Podium** displays the winner, tiebreaker reason (if tied), badges, and your top point source for **15 seconds** (`10` ticks), or resets immediately if any player clicks **Next Round**.

### Auto-Pause (No Empty / AFK Looping)
- **Waiting for a human:** A fresh round stays calmly paused until a human places their Town Hall.
- **Empty / Idle pause:** Simulation freezes completely (clock, bots, decay, heat, and Starfalls pause with zero broadcasts) whenever `0` humans are connected, or whenever all connected humans go **45 seconds** without placing a tile. Placing any tile immediately resumes the match.

---

## 2. The Board & Map Generation

Every round generates a fresh **28 × 18** grid (`x: 0..27`, `y: 0..17`). Distances in Sprawl are always **Manhattan distance**: `|x1 - x2| + |y1 - y2|`, and adjacency is strictly **orthogonal** (up, down, left, right — never diagonal).

| Map Feature | Generation Details | Gameplay Role |
|---|---|---|
| **Grass** | Default dry land | Supports Hall, Build, Road, Bloom |
| **River (Water)** | Continuous north-to-south winding river starting around `x = 11..15` (1–2 tiles wide, bounded within `x = 5..21`) | Only **Roads** can be placed on water (becoming **Bridges**, `+2` pts). Any Build orthogonally touching water becomes a **Pier** (`+1` bonus, auto-cooled against Overheat). |
| **Fertile Meadows** | 5 clusters centered at `(4,4)`, `(22,4)`, `(5,13)`, `(22,13)`, `(14,9)` — each diamond of Manhattan radius `2` turns fertile with `72%` chance per grass tile | Blooms on fertile land have **larger radius** (`coolR = 2`, `reachR = 3`), score **+3** instead of `+2` when adjacent to your Build/Hall, and allow **Living Nature** to sprout wild Blooms. |
| **Wild Bloom Groves** | Up to 6 unowned wild Blooms at `(3,9)`, `(9,3)`, `(19,3)`, `(24,9)`, `(9,15)`, `(19,14)` (skipped if on water) | Unowned Blooms help **every** player (cooling, bloom boost, and `+4` reach). Can be overwritten by any adjacent player. |
| **Ancient Ruins** | Up to 7 neutral Ruin tiles randomly scattered on dry land (`x: 3..24`, `y: 2..15`) | **Free salvage** (`0` charges, even at `0/5`) + permanent **`+3` Salvage** bonus. Untouched Ruins may sprout into **Nomad Free Towns** every 24 ticks. |

---

## 3. Charges, Recharge Speed & Gridlock

Every city maintains a bank of **Build Charges** (shown as 5 pips in the top bar):

- **Starting Charges:** `5 / 5`
- **Maximum Charges:** `5` (excess charges from Starfall/Federation refills cap at `5`)
- **Base Recharge Rate:** **`1550 ms`** per charge
- **Minimum (Fastest) Recharge Rate:** **`950 ms`** per charge

### Exact Recharge Formula
```text
speedBonus      = min(550, tradeLinks * 180 + starsHarvested * 120 + federations * 100)
gridlockPenalty = (unsupportedBuilds >= 4)
                    ? min(1400, (unsupportedBuilds - 3) * 280)
                    : 0
rechargeMs      = max(950, 1550 - speedBonus + gridlockPenalty)
```

| Modifier | Effect on Recharge | Notes |
|---|---|---|
| **Active Trade Link** | `-180 ms` each | Lost immediately if the link breaks |
| **Solo Starfall Claim** | `-120 ms` each | Permanent for the round (Split Stars do *not* add speed) |
| **Free Town Federation** | `-100 ms` each | Permanent for the round (rejoining your own secession does *not* count) |
| **Speed Bonus Cap** | Max `-550 ms` total | Floors recharge at `1000 ms` without other bonuses (hard floor `950 ms`) |
| **Gridlock Penalty** | `+280 ms` per unsupported Build above 3 (cap `+1400 ms`) | Triggered when you have **`>= 4` stable non-Citadel Builds** not touching your own Road or Hall. Turns your charge pips **orange**. |

### Charge Costs
| Action | Charge Cost | Works at `0/5` Charges? |
|---|---|---|
| Found Town Hall (first click) | **0** | Yes |
| Build / Road / Bloom on empty land, water, wild Bloom, own tile, or unstable rival tile | **1** | No |
| Build / Road / Bloom on **Ruins** | **0 (FREE)** | **Yes** |
| Right-Click Demolish (normal owned tile) | **0 (FREE)** | Yes |
| Right-Click Demolish on an **active Trade-Link border Road** | **1** | No |

---

## 4. Founding Your City (First Move)

Before placing anything else, your first left-click (with any tool selected) founds your **Town Hall (`🏛`)**:
- Must be on **dry land** (grass or fertile — never water).
- Cannot be placed on any owned tile, Starfall, or Free Town.
- Must be at least **7 Manhattan distance** (`|dx| + |dy| >= 7`) from every other existing Town Hall.
- **Ruins bonus:** Founding directly on an Ancient Ruin immediately grants **`+3` Salvage** on top of the Hall's `+5` (`8` points on Turn 1).
- Town Halls are **permanent** (cannot be demolished, overwritten, or crushed by Starfalls) and always **stable**.

---

## 5. Placement Rules, Tools & Demolish

### Universal Post-Hall Placement Legality
Every placement after your Town Hall must satisfy **all** of the following:
1. **Strict Orthogonal Adjacency:** Must orthogonally touch at least one of your existing **stable** owned tiles — **or** overwrite one of your own existing non-Hall tiles with a *different* tool.
2. **Terrain Check:** Only **Road** may be placed on `water`. `Build` and `Bloom` require dry land.
3. **Target Protection:** You can **never** overwrite a Town Hall, an active Starfall (`★`), a Free Town (`⚑`), a same-tool tile you already own, or any **stable** tile owned by a rival.
4. **Seizing Decaying Enemy Tiles:** You **may** build directly over a rival's **unstable** (`!stable`) tile if it borders your own stable tile!
5. **Ruins Salvage:** Building, Roading, or Blooming over **Ruins** costs **0 charges** (works even at `0/5`) and permanently awards **`+3` Salvage**.
   - **Secret Synergy — Bloom Chain Salvage:** Placing a **Bloom** on Ruins also instantly converts **every orthogonally adjacent Ruin** into your own stable Bloom for free!

### Tool Summary
| Tool | Hotkey | Water? | Primary Role |
|---|---|---|---|
| **Build** | `1` | No | Core scoring tile; fuses into **2×2 Citadels** when adjacent to your Road/Hall; becomes a **Pier** next to water |
| **Road** | `2` | **Yes (Bridge)** | Powers Builds & Citadels; extends reach to `18`; bridges water (`+2`); claims **Starfalls**, **Free Towns**, and **Trade Links** (hold & drag to paint roads) |
| **Bloom** | `3` | No | Always stable; cools Overheat; boosts nearby Builds & Citadels; extends build/road reach by `+4`; chain-reclaims adjacent Ruins |
| **Demolish** | `Right-Click` | — | Clears any of your own non-Hall tiles. Free unless severing an active Trade-Link border road (`1` charge + 6-tick Trade Embargo). |

---

## 6. Citadels (2×2 Fusion)

A **Citadel (`✦`)** is the marquee urban structure — four of your Buildings fused into a single 2×2 monument:

- **Fusion Requirement:** Any `2 × 2` square of 4 same-owner `Build` tiles (none already part of another Citadel) where **at least 1 of the 4 tiles** orthogonally touches a **same-owner Road or Town Hall**.
- **Locking:** Once fused, the 4 tiles lock into a single Citadel (`citadelId`) so neighboring builds cannot cause greedy re-tiling jitter.
- **Road Re-Verification:** Every recalculation verifies the Citadel still has all 4 intact same-owner tiles **and** still touches at least one same-owner Road or Hall. If a tile pops/decays or you demolish its only touching road, the Citadel **un-fuses** back into individual Buildings.
- **Reach Bonus:** Citadel tiles receive **`+2` bonus reach** (`8` base, `12` with Bloom).
- **Spacing Rule (Critical!):** Two of your **own** Citadels orthogonally touching each other **always overheat**, even next to water or Blooms! Always leave at least a 1-tile corridor (Road, Bloom, or empty space) between your Citadels. *(Touching a **rival's** Citadel never causes overheat.)*

---

## 7. Reach, Stability, Decay & Free Towns

### How Reach Distance Works
For each city, the engine computes shortest-path distance through **your own tiles only** (weighted Dijkstra):
- **Anchor 1 — Town Hall:** starts at distance **`0`**.
- **Anchor 2 — Federated Outposts:** the first tile of any federated Free Town permanently becomes an **Outpost** starting at distance **`2`** (giving you a brand-new regional hub!).
- **Step Costs through your own tiles:**
  - Stepping onto your own **Road** or **Hall**: **`+1`**
  - Stepping onto your own **Build** or **Bloom**: **`+2`**

### Stability Limits
A tile is **stable** (`stable = true`) if its distance `d <= limit`:

| Tile Type | Base Reach Limit | Inside Own/Wild `bloomSafe` (`+4`) |
|---|---|---|
| **Town Hall / Bloom** | Always stable (`∞`) | Always stable (`∞`) |
| **Normal Build** | `6` | `10` |
| **Citadel Build** | `8` (`6 + 2`) | `12` (`6 + 2 + 4`) |
| **Road / Bridge** | `18` | `22` |

> **CRITICAL SCORING RULE:** **Only `stable` tiles score points.** Any unstable tile scores **`0`**, cannot serve as a placement anchor for new tiles, and can be overwritten by rivals.

### Decay, Collapse & Secession
- Each simulation tick (`1.5s`), every unstable Build or Road gains **`+1` decay** (shown as purple progress pips at the tile's bottom edge). Regaining stability reduces decay by `-1` per recalculation.
- When an unstable tile reaches **`4` decay ticks** (`6` seconds):
  - All orthogonally connected unstable tiles of that owner with `decay >= 3` are grouped together.
  - If the group contains **`>= 2` Buildings**: those Buildings **secede** and transform into a neutral purple **Free Town (`⚑`)** (any Roads in the group vanish).
  - If the group contains **`< 2` Buildings** (e.g. a lone Build or detached Roads): they simply **vanish to empty land** (never spawning recyclable Ruins).

### Nomad Free Towns & Federation
- **Nomad Spawns:** Every **24 ticks** (`36s`), if fewer than `3` Free Towns exist on the map, an untouched Ruin (not touching any owned Road/Hall) has a **`70%` chance** to sprout into a 1-tile neutral **Free Town (`⚑`)**.
- **How to Federate:** Connect any **stable** Road or Town Hall orthogonally adjacent to a Free Town.
  - All connected tiles of that Free Town flip to your color as stable Buildings.
  - The entry tile becomes a permanent **Outpost** (reach anchor starting at `dist = 2`).
  - Road-support, Pier, and Bloom traits apply **immediately** on the same action.
  - **Reward:** **`+15` permanent points**, **`+2` charges** (capped at 5), and **`-100 ms` permanent recharge speedup** — **EXCEPT** if you are re-annexing a Free Town that originally seceded from **your own city** (`prevOwnerId === you`), which rejoins for `0` bonus!
  - **Simultaneous Tiebreak:** If two players touch a Free Town on the same recalculation, the winner rotates deterministically by `state.tick % claimants.length`.

---

## 8. Blooms, Overheat & Living Nature

### Bloom Radius (Owner-Scoped + Wild)
Every Bloom you own — plus every **unowned wild Bloom** — projects two Manhattan-distance diamonds for you (rival-owned Blooms do **not** help or hinder you):

| Terrain Under Bloom | `coolR` (Cools Overheat + Grants Bloom Score Boost) | `reachR` (`bloomSafe`: `+4` Reach Limit) |
|---|---|---|
| **Grass** | Manhattan radius **`1`** (4 orthogonal neighbors + self) | Manhattan radius **`2`** |
| **Fertile** | Manhattan radius **`2`** (12 surrounding tiles + self) | Manhattan radius **`3`** |

### Overheat (Owner-Scoped Anti-Spam)
A `Build` tile becomes **overdense** (glows orange with 3 heat pips) if **either** is true:
1. It is part of a **Citadel** orthogonally touching **another Citadel you own** *(cannot be cooled by water or Blooms!)*.
2. It orthogonally touches **`>= 3` other Buildings/Hall you own** AND is **not** cooled (neither inside your `bloomCool` nor orthogonally touching water).

**What happens as it heats:**
- Each tick (`1.5s`) while overdense: **`+1` heat** (cooling down reduces heat by `-1`).
- At **`3` heat ticks** (`4.5s`), the tile **sparks**:
  - Turns into neutral **Ruins** (breaking any Citadel it belonged to!).
  - Owner suffers a permanent **`-3` Overheat penalty**.
  - **Heat Splash:** Every orthogonally adjacent *unbloomed* Build of the same owner immediately gains **`+1` heat**.

### Living Nature
Every **6 ticks** (`9s`), if any Bloom (owned or wild) orthogonally touches an empty **fertile** tile, there is a **`35%` chance** one such fertile tile naturally sprouts a new unowned **wild Bloom**.

---

## 9. Trade Links, Trade Income & Trade Embargoes

- **Forming a Trade Link (`🤝`):** Whenever your **stable** Road or Hall orthogonally touches a rival's **stable** Road or Hall (and no Embargo is active between your pair), a Trade Link forms.
- **Value:**
  - **`+15` active points** to **both** cities per unique rival you are linked with (linking to the same rival in 3 places still counts as 1 Trade Link, though redundant roads make your link harder to cut).
  - **`-180 ms` recharge speedup** per active link.
  - **Passive Trade Income:** Every **6 ticks** (`9s`, ticks `6, 12, 18, 24, 30...`), every city gains **`+3` permanent points** per active Trade Link.
  - **Visual Cue:** Bright glowing **gold Trade Caravans** roll across active Trade Link borders (versus dim white local traffic specks on non-trade roads).
- **Severing & Trade Embargo (`✂` / `⛔`):**
  - Demolishing your own Road that borders a rival's active Trade Link costs **`1` charge**.
  - If that demolish completely disconnects your roads from that rival, a **6-tick (`9s`) Trade Embargo** locks out that specific rival pair — neither player can re-establish a Trade Link with the other until the embargo expires.

---

## 10. Starfalls (`★`)

Starfalls are high-stakes map-wide objective races:
- **Spawn Cadence:** First Starfall schedules randomly between ticks **`12` and `24`** (`18–36s`), and each subsequent Starfall schedules **`12–24` ticks** after the previous telegraph starts. At most **2 active unclaimed Stars** can exist simultaneously.
- **Pre-Warning (`★ Starfall soon`):** `2` ticks (`3s`) before a Starfall telegraphs, all players see a subtle amber HUD cue so everyone can bank charges fairly.
- **Telegraph (`3` ticks / `4.5s`):** A pulsing golden target ring appears on a dry-land cell (preferring empty land not adjacent to any city; `x: 2..25`, `y: 2..15`), along with a top banner.
- **Impact (Un-cancellable):** When the 3-tick telegraph finishes, the Starfall **always** lands, crushing any existing tile except a Town Hall.
- **Claiming:** Connect a **stable** Road or Hall orthogonally adjacent to the Starfall (pre-building next to the telegraph ring claims it the instant it lands!).
  - **Solo Claim:** **`+20` permanent points**, **instant full `5/5` charge refill**, **`-120 ms` permanent recharge speedup**, and the tile converts into your **Level-2 Bloom**.
  - **Simultaneous Tie (Split Star):** If 2+ cities touch the Starfall on the same tick, each claimant gets **`+12` permanent points** and **`+3` charges** (no speed bonus), and the tile becomes an unowned **wild Level-2 Bloom**.

---

## 11. Complete Scoring & Tick-Order Reference

Final score = `max(0, round(Tile Points + Permanent Bonuses - Penalties))`. Every active source is itemized live when hovering your `Score / 200 👑` counter.

### Live Tile Points *(must be `stable = true`!)*
| Tile | Condition | Points |
|---|---|---|
| **Town Hall** | Always stable | **`+5.0`** |
| **Citadel Tile** (4 per Citadel) | Unbloomed | **`+4.0`** (`+16` per Citadel) |
| **Citadel Tile** (4 per Citadel) | Inside `bloomCool` | **`+5.0`** (`+20` per Citadel) |
| **Normal Build** | Road/Hall-supported, unbloomed | **`+2.0`** |
| **Normal Build** | Road/Hall-supported + inside `bloomCool` | **`+2.75`** |
| **Normal Build** | Unsupported (no own Road/Hall), inland | **`+0.5`** *(counts toward Gridlock)* |
| **Normal Build** | Unsupported, waterfront | **`+1.0`** *(+ `+1.0` Pier below = `+2.0`, still counts toward Gridlock)* |
| **Pier Bonus** | Any Build (normal or Citadel) touching water | **`+1.0`** *(stacks with above!)* |
| **Bloom** | Touching own Build or Hall, on **grass** | **`+2.0`** |
| **Bloom** | Touching own Build or Hall, on **fertile** | **`+3.0`** |
| **Bloom** | Not touching own Build/Hall | **`+0.5`** |
| **Road** | On dry land | **`+0.5`** |
| **Bridge** | Road on **water** | **`+2.0`** |

### Dynamic & Permanent Bonuses / Penalties
| Source | Points | Type |
|---|---|---|
| **Active Trade Link** | **`+15`** per unique rival | Active *(lost if broken)* |
| **Trade Income Pulse** (every 6 ticks) | **`+3`** per active link | Permanent |
| **Solo Starfall Claim** | **`+20`** | Permanent |
| **Split Starfall Claim** | **`+12`** | Permanent |
| **Free Town Federation** (non-own) | **`+15`** | Permanent |
| **Ruins Salvage** | **`+3`** | Permanent |
| **Overheat Spark** | **`-3`** | Permanent |

### Exact Simulation Tick Execution Order (`every 1.5s`)
1. `syncCharges` refreshes every player's charges.
2. Round countdown decrements by `1` (ends game on time if `0`).
3. **Every 6th tick:** Active Trade Links pay **`+3` Trade Income**.
4. **Decay & Secession:** Unstable tiles gain `+1` decay; groups at `>= 4` decay either secede (`>= 2` Builds → Free Town) or vanish; every 24th tick Nomad Free Town may sprout.
5. **Overheat:** Overdense Builds gain `+1` heat; tiles at `>= 3` spark into Ruins (`-3` penalty + splash `+1` heat to unbloomed adjacent own Builds).
6. **Living Nature:** Every 6th tick, `35%` chance a fertile tile next to a Bloom sprouts a wild Bloom.
7. **Starfall:** Pending telegraph decrements (lands at `0`), or a new Starfall telegraphs if `tick >= nextStarTick`.
8. **AI Moves:** Active bots take their scheduled move(s) according to room difficulty.
9. **`recomputeWorld`:** Validates/fuses Citadels → computes Pier/Bloom/Road traits → computes Reach & Overheat → resolves Starfalls, Free Towns & Trade Links → calculates scores, recharge speeds, and checks for **`>= 200 👑` victory**.

---

## 12. AI Difficulty Tiers & Turn-Based Arena

Click the **`AI: Normal`** pill in the top bar anytime to cycle AI difficulty (persists across rounds in the room):

| Tier | Brain | Live Pacing | Feel |
|---|---|---|---|
| **Chill** | Relaxed organic builder (55% heuristic, 45% casual expansion) | Acts ~42% of ticks (`tick % 3 === 0` or `15%`) | Cozy, forgiving, great for first games |
| **Normal** | Built-in `pickBotAction()` heuristic (~1350–1450 Elo) | Acts ~72% of ticks (`tick % 2 === 0` or `45%`) | Balanced default |
| **Apex** | Evolved v4 champion `ApexSovereign` (~1870 Elo from tournament arena) | Acts 80% of ticks (`tick % 5 !== 0`) | Sharp Citadel packing, Starfall races, dual Trade Links & endgame cuts |

Want to duel `Apex` with zero time pressure? Run the turn-based CLI harness:
```bash
node scripts/turn-arena.js play --seed=1337 --opponents=apex,apex
```

---

## Quick Tear-Out Cheat Sheet

```text
WIN:   First to 200 👑  or  Highest at 3:00   (Tiebreak: Citadels → Total Tiles)
HALL:  Dry land, >= 7 Manhattan from other Halls (+5 pts; +8 on Ruins)

TILE SCORES (STABLE ONLY — unstable scores 0!):
  Hall: +5  |  Citadel tile: +4 (+5 bloomed)  |  Road-Build: +2 (+2.75 bloomed)
  No-Road Build: +0.5 (4+ triggers Gridlock!) |  Waterfront Pier: +1 bonus (auto-cools)
  Bloom by own Build: +2 grass / +3 fertile   |  Road: +0.5 land / +2 water Bridge

BIG SWINGS:
  ✦ Citadel (2×2 by Road): +16 (+20 bloomed, +2 reach; NEVER touch two own Citadels!)
  🤝 Trade Link:           +15 active + 3 every 9s + faster charges (cut = 1 chg + 9s embargo)
  ★ Starfall (Road):       +20 + full 5/5 refill + faster charges (tie = +12 & +3 chg each)
  ⚑ Free Town (Road):      +15 + Outpost reach anchor + 2 chg + faster charges
  ✦ Ruins (any tool):      0 charges (works at 0/5!) + 3 pts  (Bloom chains adjacent Ruins!)

LIMITS:
  Reach: Build 6 · Citadel 8 · Road 18  (+4 inside Bloom reach: r=2 grass / r=3 fertile)
  Heat:  >=3 own Builds without Water/Bloom OR touching own Citadels -> 3 ticks -> Ruins (-3)
  Decay: Unstable for 4 ticks -> >=2 Builds become Free Town; <2 vanish
```
