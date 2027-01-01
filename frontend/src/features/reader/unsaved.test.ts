/** A chapter finished without a connection counts as read once OneShelf answers again. */
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setAccount } from "@/api/account";
import { ApiError, api } from "@/api/client";
import { connection } from "@/api/connection";
import { personal } from "@/lib/storage";
import { keepUnsaved, sendUnsaved } from "./unsaved";
import { useProgress } from "./useProgress";

const state = (revision: number, fraction: number | null = 0.2) => ({ read_state: "partial", fraction, locator: null, revision });
const gone = () => new TypeError("Failed to fetch");
const waiting = () => personal.names("unsaved.");
beforeEach(() => window.localStorage.clear());
afterEach(() => { vi.restoreAllMocks(); setAccount(null); });

it("sends the last place by itself when the connection is back and the chapter is still open", async () => {
  let heard = () => {};
  vi.spyOn(connection, "subscribe").mockImplementation((listener) => { heard = listener; return () => {}; });
  vi.spyOn(api, "get").mockResolvedValue(state(5));
  const post = vi.spyOn(api, "post").mockRejectedValueOnce(gone()).mockResolvedValue(state(6, 1));
  const { result } = renderHook(() => useProgress("u"));
  await waitFor(() => expect(result.current.stored).not.toBeNull());
  await act(async () => { result.current.record(1, { page: 9 }); result.current.flush(); });
  expect(waiting()).toEqual(["unsaved.u"]);
  await act(async () => heard());
  expect(post).toHaveBeenLastCalledWith("/api/reader/units/u/progress", { fraction: 1, locator: { page: 9 }, revision: 5 });
  await waitFor(() => expect(waiting()).toEqual([]));
});

it("keeps the place of a chapter that was left, or opened without a connection, and sends it later", async () => {
  vi.spyOn(api, "get").mockRejectedValue(gone());
  vi.spyOn(api, "post").mockRejectedValue(gone());
  const { result, unmount } = renderHook(() => useProgress("u"));
  act(() => result.current.record(1, { page: 9 }));
  await act(async () => unmount());
  await waitFor(() => expect(waiting()).toEqual(["unsaved.u"]));
  vi.mocked(api.get).mockResolvedValue(state(3, 0.4));
  const post = vi.mocked(api.post).mockResolvedValue(state(4, 1));
  post.mockClear();
  await sendUnsaved();
  expect(post.mock.calls).toEqual([["/api/reader/units/u/progress", { fraction: 1, locator: { page: 9 }, revision: 3 }]]);
  expect(waiting()).toEqual([]);
});

it("never sends anybody back who read on elsewhere", async () => {
  keepUnsaved("u", { fraction: 0.5, locator: { page: 5 }, revision: 2 });
  vi.spyOn(api, "get").mockResolvedValue(state(7, 0.9));
  const post = vi.spyOn(api, "post");
  await sendUnsaved();
  expect(post).not.toHaveBeenCalled();
  expect(waiting()).toEqual([]);
});

it("waits on while nobody answers, and lets go of what OneShelf refuses", async () => {
  keepUnsaved("a", { fraction: 0.5, locator: null, revision: 2 });
  const get = vi.spyOn(api, "get").mockRejectedValueOnce(gone());
  await sendUnsaved();
  expect(waiting()).toEqual(["unsaved.a"]);
  get.mockRejectedValueOnce(new ApiError(404, "UNIT_NOT_FOUND", "gone"));
  await sendUnsaved();
  expect(waiting()).toEqual([]);
});

it("keeps one person's places from being sent as another's", async () => {
  setAccount("mona");
  keepUnsaved("u", { fraction: 1, locator: null, revision: 1 });
  setAccount("sami");
  const get = vi.spyOn(api, "get");
  await sendUnsaved();
  expect(get).not.toHaveBeenCalled();
  setAccount("mona");
  expect(waiting()).toEqual(["unsaved.u"]);
});

describe("a chapter opened again before its place was saved", () => {
  const LEFT = { fraction: 0.9, locator: { page: 9 }, revision: 5 };
  const PATH = "/api/reader/units/u/progress";
  const older = () => ({ recall: () => state(5), remember: () => {} });
  beforeEach(() => keepUnsaved("u", LEFT));

  it("opens where it was left and saves that place", async () => {
    vi.spyOn(api, "get").mockResolvedValue(state(5));
    const post = vi.spyOn(api, "post").mockResolvedValue(state(6, 0.9));
    const { result } = renderHook(() => useProgress("u"));
    expect(result.current.settled).toBe(false);                // the library may know better: nothing is shown before
    await waitFor(() => expect(result.current.stored).toMatchObject({ fraction: 0.9, locator: { page: 9 } }));
    expect(post.mock.calls).toEqual([[PATH, LEFT]]);
    await waitFor(() => expect(waiting()).toEqual([]));
  });

  it("opens there without a connection too, and saves it when that is back", async () => {
    let heard = () => {};
    vi.spyOn(connection, "subscribe").mockImplementation((listener) => { heard = listener; return () => {}; });
    vi.spyOn(api, "get").mockRejectedValueOnce(gone()).mockResolvedValue(state(5));
    const post = vi.spyOn(api, "post").mockResolvedValue(state(6, 0.9));
    const { result } = renderHook(() => useProgress("u"));
    await waitFor(() => expect(result.current.settled).toBe(true));
    expect(result.current.stored).toMatchObject({ fraction: 0.9, locator: { page: 9 } });
    await act(async () => heard());
    expect(post.mock.calls).toEqual([[PATH, LEFT]]);
    await waitFor(() => expect(waiting()).toEqual([]));
  });

  it("is put before an older place that was got ready in the meantime", async () => {
    vi.spyOn(api, "get").mockReturnValue(new Promise(() => {}));
    const { result } = renderHook(() => useProgress("u", older));
    expect(result.current.stored).toMatchObject({ fraction: 0.9, locator: { page: 9 } });
  });

  it("saves the page turned since, not the one before it", async () => {
    vi.spyOn(api, "get").mockResolvedValue(state(5));
    const post = vi.spyOn(api, "post").mockResolvedValue(state(6, 1));
    const { result } = renderHook(() => useProgress("u", older));
    act(() => { result.current.record(1, { page: 10 }); result.current.flush(); });
    await waitFor(() => expect(waiting()).toEqual([]));
    expect(post.mock.calls).toEqual([[PATH, { fraction: 1, locator: { page: 10 }, revision: 5 }]]);
  });

  it("gives way to somebody who read on elsewhere, also with a page turned from it", async () => {
    vi.spyOn(api, "get").mockResolvedValue(state(8, 0.95));
    const post = vi.spyOn(api, "post");
    const { result } = renderHook(() => useProgress("u", older));
    act(() => { result.current.record(0.92, { page: 10 }); result.current.flush(); });
    await waitFor(() => expect(result.current.stored).toMatchObject({ fraction: 0.95, revision: 8 }));
    act(() => result.current.flush());
    expect(post).not.toHaveBeenCalled();
    expect(waiting()).toEqual([]);
  });

  it("moves to the newer place from elsewhere when the connection is back, so that no later page is written over it", async () => {
    let heard = () => {};
    vi.spyOn(connection, "subscribe").mockImplementation((listener) => { heard = listener; return () => {}; });
    vi.spyOn(api, "get").mockRejectedValueOnce(gone()).mockResolvedValue(state(8, 0.95));
    const post = vi.spyOn(api, "post");
    const { result } = renderHook(() => useProgress("u"));
    await waitFor(() => expect(result.current.stored).toMatchObject({ fraction: 0.9 }));
    await act(async () => heard());
    expect(result.current.stored).toMatchObject({ fraction: 0.95, revision: 8 });
    expect(post).not.toHaveBeenCalled();
    expect(waiting()).toEqual([]);
  });

  it("keeps a page turned at once when the library had heard the place after all", async () => {
    let answer!: (value: unknown) => void;
    vi.spyOn(api, "get").mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    const post = vi.spyOn(api, "post").mockResolvedValue(state(7, 1));
    const { result } = renderHook(() => useProgress("u", older));
    act(() => { result.current.record(1, { page: 10 }); result.current.flush(); });
    await act(async () => answer({ ...state(6, 0.9), locator: { page: 9 } }));      // saved, and only its answer was lost
    expect(post.mock.calls).toEqual([[PATH, { fraction: 1, locator: { page: 10 }, revision: 6 }]]);
    await waitFor(() => expect(waiting()).toEqual([]));
  });
});
