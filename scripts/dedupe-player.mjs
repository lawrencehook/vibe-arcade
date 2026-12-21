// Utility script to list Era players or merge duplicate player_ids into a canonical user_id.
// Usage:
//   node scripts/dedupe-player.mjs --list
//   node scripts/dedupe-player.mjs --target <canonical_user_id> --name "<Display Name>" --merge <old_pid_1> <old_pid_2> ...
//   node scripts/dedupe-player.mjs --target <canonical_user_id> --name "<Display Name>" --merge-name "Lawrence"

import { db, mergePlayerIntoUser } from "../server/db.js";

const args = process.argv.slice(2);

if (args.includes("--list") || args.length === 0) {
  console.log("=== Signed-in Users ===");
  const users = db
    .prepare(
      `SELECT u.id, u.display_name, GROUP_CONCAT(ui.provider || ':' || COALESCE(ui.username, ui.provider_sub), ', ') AS identities
       FROM users u
       LEFT JOIN user_identities ui ON ui.user_id = u.id
       GROUP BY u.id`
    )
    .all();
  for (const u of users) console.log(`  ${u.id} | ${u.display_name} (${u.identities || "no provider"})`);

  console.log("\n=== Era Daily Sessions by Player ===");
  const rows = db
    .prepare(
      `SELECT player_id, player_name, COUNT(*) AS sessions,
              SUM(CASE WHEN completed_at IS NOT NULL THEN 1 ELSE 0 END) AS completed,
              GROUP_CONCAT(date_key || ':' || total_score, ', ') AS runs
       FROM era_daily_sessions
       GROUP BY player_id
       ORDER BY completed DESC, sessions DESC`
    )
    .all();
  for (const r of rows) {
    console.log(`  ${r.player_id} | "${r.player_name}" | completed=${r.completed}/${r.sessions} | ${r.runs}`);
  }
  process.exit(0);
}

const targetIdx = args.indexOf("--target");
const nameIdx = args.indexOf("--name");
const mergeNameIdx = args.indexOf("--merge-name");
const mergeIdx = args.indexOf("--merge");

const targetId = targetIdx !== -1 ? args[targetIdx + 1] : null;
if (!targetId) {
  console.error("Missing --target <canonical_user_id>");
  process.exit(1);
}

const targetUser = db.prepare("SELECT * FROM users WHERE id = ?").get(targetId);
const displayName =
  (nameIdx !== -1 ? args[nameIdx + 1] : null) || targetUser?.display_name || "Player";

const sourceIds = new Set();

if (mergeNameIdx !== -1) {
  const matchName = args[mergeNameIdx + 1];
  const matched = db
    .prepare("SELECT DISTINCT player_id FROM era_daily_sessions WHERE LOWER(player_name) = LOWER(?) AND player_id != ?")
    .all(matchName, targetId);
  for (const m of matched) sourceIds.add(m.player_id);
}

if (mergeIdx !== -1) {
  for (let i = mergeIdx + 1; i < args.length; i++) {
    if (args[i].startsWith("--")) break;
    if (args[i] !== targetId) sourceIds.add(args[i]);
  }
}

if (sourceIds.size === 0) {
  console.log("No matching source player IDs to merge.");
  process.exit(0);
}

for (const srcId of sourceIds) {
  const res = mergePlayerIntoUser(srcId, targetId, displayName);
  console.log(`Merged ${srcId} -> ${targetId} (${displayName}):`, res);
}

console.log("Done!");
