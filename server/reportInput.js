// Server-side allowlist. Keep visit order, not caller-controlled IDs or dates.
const text = (value, max, fallback = "") =>
  (typeof value === "string" ? value : typeof value === "number" && Number.isFinite(value) ? String(value) : fallback).slice(0, max);

export function prepareReportInput(visits, carePlan) {
  return {
    safeVisits: (Array.isArray(visits) ? visits : []).slice(0, 30).map((v, index) => ({
      visitNo: index + 1,
      type: text(v?.type, 40, "other") || "other",
      title: text(v?.title, 160),
      summary: text(v?.summary, 2200),
      hasAudio: v?.hasAudio === true,
    })),
    safeCarePlan: carePlan && typeof carePlan === "object" && !Array.isArray(carePlan) ? {
      goals: (Array.isArray(carePlan.goals) ? carePlan.goals : []).slice(0, 30).map(g => ({
        title: text(g?.title, 180),
        status: text(g?.status, 60),
        target: text(g?.target, 40),
        notes: text(g?.notes, 500),
      })),
      exercises: (Array.isArray(carePlan.exercises) ? carePlan.exercises : []).slice(0, 60).map(ex => ({
        name: text(ex?.name, 160),
        instructions: text(ex?.instructions, 700),
        dosage: text(ex?.dosage, 120),
      })),
    } : null,
  };
}
