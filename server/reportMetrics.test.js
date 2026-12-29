import { describe, expect, it } from "vitest";
import { buildReportMetrics, metricNumber, parseReportText } from "./reportMetrics.js";

describe("source-derived treatment report metrics", () => {
  it("does not replace undocumented clinical values with invented measurements or stability", () => {
    expect(buildReportMetrics({ visits: [{}], totalHistoryCount: 3 })).toEqual({
      sessionsSelected: 1, sessionsTotal: 3, goals: null, reportingPeriod: null,
      functionalProgressScore: null, overallTrend: null,
    });
  });

  it("counts only structured goal statuses, keeping planned, held and unknown distinct", () => {
    const goals = ["Achieved", "In progress", "Planned", "On hold", "", "Other", "Not achieved"]
      .map(status => ({ status }));
    expect(buildReportMetrics({ carePlan: { goals } }).goals).toEqual({
      total: 7, achieved: 1, inProgress: 1, notAchieved: 1, planned: 1, onHold: 1, unspecified: 2,
    });
    expect(buildReportMetrics({ carePlan: { goals: [] } }).goals).toBeNull();
  });

  it("reflects only the existing report input caps and rejects invalid history totals", () => {
    expect(buildReportMetrics({ visits: Array(40).fill({}), totalHistoryCount: 50,
      carePlan: { goals: Array(40).fill({ status: "Planned" }) } })).toMatchObject({
      sessionsSelected: 30, sessionsTotal: 50, goals: { total: 30, planned: 30 },
    });
    for (const totalHistoryCount of [null, undefined, "50", -1, 2.5, 0, Infinity]) {
      expect(buildReportMetrics({ visits: [{}], totalHistoryCount }).sessionsTotal).toBeNull();
    }
  });

  it("keeps missing values distinct from genuine zero in report rendering", () => {
    for (const value of [null, undefined, "", false, "0", NaN, Infinity]) expect(metricNumber(value)).toBeNull();
    expect(metricNumber(0)).toBe(0);
  });
});

describe("AI report response parsing", () => {
  it("accepts the report text but never interprets model-generated metrics", () => {
    expect(parseReportText(JSON.stringify({ reportText: " Documented complaint. ", kpi: { functionalProgressScore: 9 } })))
      .toBe("Documented complaint.");
  });

  it("rejects malformed, missing, empty or non-text responses", () => {
    for (const value of ["not json", "null", "[]", "{}", '{"reportText":{}}', '{"reportText":"  "}', '{"reportText":5}']) {
      expect(parseReportText(value)).toBeNull();
    }
  });
});
