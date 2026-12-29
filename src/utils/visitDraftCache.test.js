import { expect, it } from "vitest";
import { createVisitDraftCache } from "./visitDraftCache.js";
const draft = source => ({ source, audioId: null, entryId: "fixture-entry", reviewDraft: null });

it("isolates drafts per patient and resets AI approval when recovered", () => {
  const cache = createVisitDraftCache(() => "fixture-account");
  cache.claim("a").write({ ...draft("source A"), reviewDraft: { text: "draft A", approved: true } });
  cache.claim("b").write(draft("source B"));
  expect(cache.read("a")).toMatchObject({ source: "source A", reviewDraft: { text: "draft A", approved: false } });
  expect(cache.read("b")).toMatchObject({ source: "source B" });
  expect(cache.read("c")).toBeNull();
});

it("rejects writes and clears from older mounted editors", () => {
  const cache = createVisitDraftCache(() => "fixture-account");
  const old = cache.claim("a");
  old.write(draft("first"));
  const current = cache.claim("a");
  current.write(draft("new"));
  old.clear();
  old.write(draft("late"));
  expect(cache.read("a").source).toBe("new");
  current.clear();
  expect(cache.read("a")).toBeNull();
});

it("drops all drafts on account or session changes and rejects late callbacks", () => {
  let scope = "fixture-account-1";
  const cache = createVisitDraftCache(() => scope);
  const old = cache.claim("a");
  old.write(draft("first"));
  scope = "fixture-account-2";
  expect(cache.read("a")).toBeNull();
  old.write(draft("late"));
  expect(cache.read("a")).toBeNull();
  const newer = cache.claim("a");
  newer.write(draft("second"));
  scope = null;
  expect(cache.read("a")).toBeNull();
  scope = "fixture-account-2";
  newer.write(draft("late again"));
  expect(cache.read("a")).toBeNull();
});
