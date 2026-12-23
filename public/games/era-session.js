// Remembers the active off-leaderboard Era run per tab, so a refresh resumes it instead of discarding it.
// Shape: { runId, finished, dateKey? }. Daily runs live on the server per player and don't need this.

const KEYS = { practice: "era_practice_run", archive: "era_archive_run" };

export function getSavedRun(mode) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(KEYS[mode]) || "null");
    return saved?.runId ? saved : null;
  } catch {
    return null;
  }
}

export function saveRun(mode, runData) {
  if (!KEYS[mode] || !runData?.runId) return;
  try {
    sessionStorage.setItem(
      KEYS[mode],
      JSON.stringify({
        runId: runData.runId,
        finished: runData.status === "finished",
        ...(runData.dateKey ? { dateKey: runData.dateKey } : {}),
      })
    );
  } catch {
    // Storage can be unavailable (private mode); the run just won't survive a refresh
  }
}

export function clearSavedRun(mode) {
  try {
    sessionStorage.removeItem(KEYS[mode]);
  } catch {
    // ignore
  }
}
