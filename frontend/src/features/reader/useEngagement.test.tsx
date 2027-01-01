import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { mockApi, post } from "@/test/http";
import { useEngagement } from "./useEngagement";

beforeEach(() => vi.useFakeTimers());
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

function open() {
  const calls = mockApi([post("/api/reader/units/a/engagement", {}), post("/api/reader/units/b/engagement", {})]);
  const hook = renderHook(({ unit }) => useEngagement(unit), { initialProps: { unit: "a" } });
  return { ...hook, said: () => calls.map((call) => [call.url.split("/")[4], (call.body as { fraction: number }).fraction]) };
}

it("says at once that a chapter is being read, then once for the pages turned meanwhile", async () => {
  const { result, said } = open();
  result.current.engage(0.1);
  await wait(0);
  expect(said()).toEqual([["a", 0.1]]);
  result.current.engage(0.2);
  result.current.engage(0.4);
  result.current.engage(0.3);                         // turned back: the furthest point is what counts
  await wait(9_000);
  expect(said()).toHaveLength(1);
  await wait(1_000);
  expect(said()).toEqual([["a", 0.1], ["a", 0.4]]);
  await wait(60_000);
  expect(said()).toHaveLength(2);
});

it("says what is left when the chapter changes or the reader is closed", async () => {
  const { result, rerender, unmount, said } = open();
  result.current.engage(0.1);
  result.current.engage(1);
  rerender({ unit: "b" });
  await wait(0);
  expect(said()).toEqual([["a", 0.1], ["a", 1]]);
  result.current.engage(0.5);
  result.current.engage(0.6);
  unmount();
  await wait(0);
  expect(said().slice(2)).toEqual([["b", 0.5], ["b", 0.6]]);
});
