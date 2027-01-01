/** What every request says and hears: whose interface this is, whether OneShelf is there, and what an error means. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Language, StringKey } from "@/i18n/strings";
import { STRINGS } from "@/test/strings";
import { apiErrorText } from "@/i18n/apiErrors";
import { setAccount } from "./account";
import { api, ApiError, apiFetch, retryAfter, writesSettled } from "./client";
import { connection } from "./connection";

type Init = RequestInit & { headers?: Record<string, string> };
let answer: (url: string, init: Init) => Promise<Response> | Response;
let asked: { url: string; init: Init }[];
beforeEach(() => {
  asked = [];
  answer = () => new Response("{}");
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: Init = {}) => { asked.push({ url, init }); return answer(url, init); }));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); setAccount(null); connection.answered(); });

describe("the name on a request", () => {
  it("stands on every one once the account is known, also on files sent and fetched directly", async () => {
    await api.get("/api/a");
    setAccount("p2");
    await api.post("/api/b", { x: 1 });
    await apiFetch("/api/c", { method: "POST", body: new Blob(["x"]), headers: { "Content-Type": "image/png" } });
    expect(asked[0]!.init.headers).not.toHaveProperty("X-OneShelf-Profile");
    expect(asked[1]!.init.headers).toEqual({ "Content-Type": "application/json", "X-OneShelf-Profile": "p2" });
    expect(asked[2]!.init.headers).toEqual({ "Content-Type": "image/png", "X-OneShelf-Profile": "p2" });
  });

  it("is not forgotten anywhere: nothing asks OneShelf around this client", async () => {
    const sources = import.meta.glob<string>(["../**/*.{ts,tsx}", "!../**/*.test.*", "!../test/**"], { query: "?raw", import: "default", eager: true });
    const around = Object.entries(sources).filter(([, text]) => /(?<![\w.])fetch\(|sendBeacon|new EventSource\((?!withAccount\()/.test(text)).map(([file]) => file);
    // The client itself, and the question whether OneShelf is there at all, which is nobody's.
    expect(around.sort()).toEqual(["./client.ts", "./connection.ts"]);
  });
});

describe("leaving while something is being saved", () => {
  it("waits for what was sent, but not for ever, and not for reading", async () => {
    vi.useFakeTimers();
    let saved!: (response: Response) => void;
    answer = (_url, init) => (init.method === "PUT" ? new Promise((resolve) => { saved = resolve; }) : new Promise(() => {}));
    void api.get("/api/slow");
    void api.put("/api/progress", {});
    const done = vi.fn();
    void writesSettled(3000).then(done);
    await vi.advanceTimersByTimeAsync(1000);
    expect(done).not.toHaveBeenCalled();
    saved(new Response("{}"));
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toHaveBeenCalledTimes(1);
    void api.put("/api/progress", {});
    void writesSettled(3000).then(done);
    await vi.advanceTimersByTimeAsync(3000);
    expect(done).toHaveBeenCalledTimes(2);
  });
});

describe("whether OneShelf answers", () => {
  it("does not believe one failed request, and asks again until it is back", async () => {
    vi.useFakeTimers();
    let up = true;
    answer = (url) => { if (url !== "/api/health" || !up) throw new TypeError("Failed to fetch"); return new Response("{}"); };
    await api.get("/api/a").catch(() => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(connection.reachable()).toBe(true);              // only that one failed
    up = false;
    await api.get("/api/a").catch(() => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(connection.reachable()).toBe(false);
    up = true;
    await vi.advanceTimersByTimeAsync(5000);
    expect(connection.reachable()).toBe(true);
    const so_far = asked.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(asked).toHaveLength(so_far);                     // and it stops asking
  });

  it("takes a gateway that answers in its place for an absence", async () => {
    vi.useFakeTimers();
    answer = (url) => { if (url !== "/api/health") throw new TypeError("Failed to fetch"); return new Response("", { status: 502 }); };
    await api.get("/api/a").catch(() => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(connection.reachable()).toBe(false);
  });

  it("does not take a request the page itself gave up for an absence", async () => {
    const stop = new AbortController();
    answer = () => { stop.abort(); throw new DOMException("Aborted", "AbortError"); };
    await api.get("/api/a", undefined, stop.signal).catch(() => {});
    expect(asked.map((each) => each.url)).toEqual(["/api/a"]);
  });
});

describe("what a failure is called", () => {
  const said = async (status: number, body: string, language: Language = "en") => {
    answer = () => new Response(body, { status });
    const failure = await api.get("/api/a").then(() => null, (error: unknown) => error);
    return apiErrorText(failure, language, (key: StringKey) => STRINGS[language][key]);
  };

  it.each(["Internal Server Error", "", "{}"])("a fault inside OneShelf is not its absence: %j", async (body) => {
    expect(await said(500, body)).toBe("Something went wrong in OneShelf. Try again.");
    expect(await said(500, body, "ar")).toBe(STRINGS.ar["error.code.serverError"]);
  });

  it.each(["<html>Bad gateway</html>", ""])("something in front of OneShelf that could not reach it is: %j", async (body) => {
    for (const status of [502, 503, 504]) expect(await said(status, body)).toBe(STRINGS.en["state.offline"]);
  });

  it("keeps OneShelf's own words about a failure, whatever its number", async () => {
    expect(await said(502, JSON.stringify({ error: { code: "TEST", message: "The source did not accept it." } }))).toBe("The source did not accept it.");
  });

  it("says no answer at all as before", async () => {
    answer = () => { throw new TypeError("Failed to fetch"); };
    const failure = await api.get("/api/a").then(() => null, (error: unknown) => error);
    expect(apiErrorText(failure, "en", (key: StringKey) => STRINGS.en[key])).toBe(STRINGS.en["state.offline"]);
  });

  it("tells a site that did not answer from an address that may not be opened", () => {
    const say = (category: string) => apiErrorText(new ApiError(422, "DISCOVERY_FAILED", "x", category), "ar", (key: StringKey) => STRINGS.ar[key]);
    expect(say("transport")).toBe(STRINGS.ar["error.code.siteSilent"]);
    expect(say("not_an_address")).toBe(STRINGS.ar["error.code.notAnAddress"]);
    expect(say("unreadable")).toBe(STRINGS.ar["error.code.siteUnreadable"]);
    expect(say("not_allowed")).toBe(STRINGS.ar["error.code.siteNotAllowed"]);
  });
});

describe("what an error about an account says", () => {
  const say = (code: string, detail = {}, language: Language = "en") =>
    apiErrorText(new ApiError(401, code, "server words", undefined, { code, ...detail }), language, (key: StringKey) => STRINGS[language][key]);

  it("tells the reasons behind one code apart", () => {
    const wrong = say("WRONG_PASSWORD"), locked = say("WRONG_PASSWORD", { locked: true }), own = say("WRONG_PASSWORD", { own_password_required: true });
    expect(new Set([wrong, locked, own]).size).toBe(3);
    expect(locked).toMatch(/backup/);
    expect(own).toMatch(/own account/);
  });

  it.each(["WRONG_PASSWORD", "TOO_MANY_ATTEMPTS", "MANAGER_REQUIRED", "MANAGER_PASSWORD_REQUIRED", "SETUP_FIRST", "PROFILE_REQUIRED", "PROFILE_CHANGED"])(
    "has its own sentence for %s in both languages", (code) => {
      expect(say(code)).not.toBe("server words");
      expect(say(code, {}, "ar")).toMatch(/[؀-ۿ]/);
      expect(say(code, {}, "ar")).not.toBe(STRINGS.ar["state.requestFailed"]);
    });

  it("knows how long to wait, when the answer says it", () => {
    expect(retryAfter(new ApiError(429, "TOO_MANY_ATTEMPTS", "", undefined, { retry_after: 65 }))).toBe(65);
    expect(retryAfter(new ApiError(429, "TOO_MANY_ATTEMPTS", ""))).toBe(0);
    expect(retryAfter(new TypeError("x"))).toBe(0);
  });
});
