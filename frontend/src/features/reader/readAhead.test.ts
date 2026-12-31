import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { mockApi, post } from "@/test/http";

const PATH = "/api/reader/units/u/read-ahead";
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
beforeEach(() => vi.resetModules());                 // what a server accepts is remembered per visit
afterEach(() => vi.unstubAllGlobals());

it("asks for the first pages of the next chapter too", async () => {
  const calls = mockApi([post(PATH, {}, 202)]);
  const { readAhead } = await import("./readAhead");
  readAhead("u", { page: 4, next_pages: 2 });
  await flush();
  expect(calls.map((call) => call.body)).toEqual([{ page: 4, next_pages: 2 }]);
});

it("asks without them when the server does not know the field, and does not offer it again", async () => {
  const calls: unknown[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    calls.push(body);
    return "next_pages" in body ? Response.json({ error: { code: "INVALID", message: "extra field" } }, { status: 422 })
      : Response.json({}, { status: 202 });
  });
  const { readAhead } = await import("./readAhead");
  readAhead("u", { page: 4, next_pages: 2 });
  await flush();
  readAhead("u", { page: 7, next_pages: 2 });
  await flush();
  expect(calls).toEqual([{ page: 4, next_pages: 2 }, { page: 4 }, { page: 7 }]);
});
