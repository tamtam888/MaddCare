// Deterministic report metrics derived from the reviewed clinical input.
// A missing clinical measurement is not zero, average, or evidence of stability.
export function metricNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function buildReportMetrics({ visits, carePlan, totalHistoryCount } = {}) {
  // The AI route processes at most 30 visit records and 30 care-plan goals.
  const sessionsSelected = Array.isArray(visits) ? Math.min(visits.length, 30) : null;
  const historyCount = metricNumber(totalHistoryCount);
  const sessionsTotal = Number.isInteger(historyCount) && historyCount >= 0 &&
    (sessionsSelected === null || historyCount >= sessionsSelected) ? historyCount : null;

  const sourceGoals = Array.isArray(carePlan?.goals) ? carePlan.goals.slice(0, 30) : null;
  let goals = null;
  if (sourceGoals?.length) {
    goals = { total: sourceGoals.length, achieved: 0, inProgress: 0, notAchieved: 0, planned: 0, onHold: 0, unspecified: 0 };
    const statusKeys = new Map([
      ["achieved", "achieved"], ["in progress", "inProgress"], ["not achieved", "notAchieved"],
      ["planned", "planned"], ["on hold", "onHold"],
    ]);
    for (const goal of sourceGoals) {
      const status = String(goal?.status ?? "").trim().toLowerCase();
      goals[statusKeys.get(status) ?? "unspecified"]++;
    }
  }
  return {
    reportingPeriod: null,
    sessionsSelected,
    sessionsTotal,
    goals,
    // No structured, verified functional score, trend or reporting period is
    // supplied by this workflow. Keep those fields unknown, not model estimates.
    functionalProgressScore: null,
    overallTrend: null,
  };
}

export function parseReportText(raw) {
  try {
    const parsed = JSON.parse(raw);
    return typeof parsed?.reportText === "string" && parsed.reportText.trim()
      ? parsed.reportText.trim() : null;
  } catch {
    return null;
  }
}
