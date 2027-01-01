import { expect, it } from "vitest";
import { buildCarePlanProgress, summarizeRecordedGoals } from "./carePlanProgress";

it("counts recorded statuses without treating missing or unrecognized data as clinical progress", () => {
  const summary = summarizeRecordedGoals([{ status: "Achieved" }, { status: "In progress" }, { status: "Planned" }, { status: "On hold" }, { status: "Not achieved" }, {}, { status: "AI guess" }, null]);
  expect(summary).toEqual({ total: 7, counts: { achieved: 1, inProgress: 1, planned: 1, onHold: 1, notAchieved: 1, unspecified: 2 } });
  expect(summarizeRecordedGoals(undefined)).toBeNull();
});
it("compares the same identified plan and goals only, with no invented date or score", () => {
  const draft = { id: "plan-a", goals: [{ id: "a", title: "Synthetic goal", status: "Achieved" }, { id: "dup", status: "Achieved" }, { id: "dup", status: "Planned" }, { title: "Legacy", status: "Achieved" }] };
  const saved = [
    { id: "plan-a", date: "2026-12-01T12:00:00Z", draft: { goals: [{ id: "a", status: "In progress" }, { id: "dup", status: "Planned" }, { title: "Legacy", status: "Planned" }] } },
    { id: "plan-b", date: "2026-12-10T12:00:00Z", draft: { goals: [{ id: "a", status: "Planned" }] } },
    { id: "plan-old", date: "invalid" }, { id: "duplicate" }, { id: "duplicate" },
  ];
  const result = buildCarePlanProgress(draft, saved);
  expect(result.comparison).toEqual({ matched: 1, changes: [{ id: "a", title: "Synthetic goal", before: "inProgress", after: "achieved" }] });
  expect(result.timeline.map(plan => plan.id)).toEqual(["plan-b", "plan-a", "plan-old"]);
  expect(result.timeline[2]).toMatchObject({ date: null, summary: null });
  expect(buildCarePlanProgress({ ...draft, id: "unrelated" }, saved).comparison).toBeNull();
  expect(buildCarePlanProgress(draft, [...saved, saved[0]]).comparison).toBeNull();
});
