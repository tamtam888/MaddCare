// Summaries report recorded goal statuses, not clinical outcome or model estimates.
const STATUS = new Map([
  ["planned", "planned"], ["in progress", "inProgress"], ["achieved", "achieved"],
  ["on hold", "onHold"], ["not achieved", "notAchieved"],
]);
export const GOAL_STATUS_KEYS = ["achieved", "inProgress", "planned", "onHold", "notAchieved", "unspecified"];
export function recordedGoalStatus(goal) {
  return STATUS.get(String(goal?.status ?? "").trim().toLowerCase()) ?? "unspecified";
}
export function summarizeRecordedGoals(goals) {
  if (!Array.isArray(goals)) return null;
  const counts = Object.fromEntries(GOAL_STATUS_KEYS.map(key => [key, 0]));
  const records = goals.filter(goal => goal && typeof goal === "object" && !Array.isArray(goal));
  for (const goal of records) counts[recordedGoalStatus(goal)]++;
  return { total: records.length, counts };
}
function uniqueById(records) {
  const groups = new Map();
  for (const record of Array.isArray(records) ? records : []) {
    const id = typeof record?.id === "string" ? record.id.trim() : null;
    if (!id) continue;
    const group = groups.get(id) ?? [];
    group.push(record);
    groups.set(id, group);
  }
  return new Map([...groups].filter(([, rows]) => rows.length === 1).map(([id, rows]) => [id, rows[0]]));
}
function recordedDate(plan) {
  const value = plan?.date || plan?.createdAt;
  const date = typeof value === "string" && value.trim() ? new Date(value) : null;
  return date && Number.isFinite(date.getTime()) ? date : null;
}
export function buildCarePlanProgress(draft, savedPlans) {
  const saved = uniqueById(savedPlans);
  const timeline = [...saved.entries()].map(([id, plan]) => ({
    id, title: String(plan.title || plan.name || "").trim(), date: recordedDate(plan),
    summary: summarizeRecordedGoals(plan.draft?.goals),
  })).sort((a, b) => (b.date?.getTime() ?? -Infinity) - (a.date?.getTime() ?? -Infinity));
  const draftId = typeof draft?.id === "string" ? draft.id.trim() : null;
  const previous = draftId ? saved.get(draftId) : undefined;
  let comparison = null;
  // Compare only the same explicitly saved plan and goals with unambiguous IDs.
  // Upserts do not create historical versions, so there is no time series.
  if (previous && Array.isArray(previous.draft?.goals) && Array.isArray(draft?.goals)) {
    const previousGoals = uniqueById(previous.draft.goals);
    const currentGoals = uniqueById(draft.goals);
    const matched = [];
    for (const [id, current] of currentGoals) {
      const old = previousGoals.get(id);
      if (!old) continue;
      matched.push({ id, title: String(current.title || "").trim(), before: recordedGoalStatus(old), after: recordedGoalStatus(current) });
    }
    comparison = { matched: matched.length, changes: matched.filter(goal => goal.before !== goal.after) };
  }
  return { current: summarizeRecordedGoals(draft?.goals), timeline, comparison };
}
