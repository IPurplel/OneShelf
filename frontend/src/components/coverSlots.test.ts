/**
 * Covers wait in a source's queue for seconds, and each held one of the browser's six connections to
 * OneShelf meanwhile: a tap on Download sat 10.2 s in the browser before it was even sent (measured
 * 2026-11-09). At most three covers load at once, so the person's own requests always find a connection.
 */
import { afterEach, describe, expect, it } from "vitest";

import { COVER_SLOTS, requestCoverSlot, type CoverRequest } from "./coverSlots";

describe("cover slots", () => {
  let granted: string[] = [];
  let requests: CoverRequest[] = [];
  const ask = (source: string, name: string, onScreen = false) => {
    const request = requestCoverSlot(source, () => granted.push(name), () => onScreen);
    requests.push(request);
    return request;
  };
  afterEach(() => {
    for (const request of requests) request.release();
    granted = [];
    requests = [];
  });

  it("lets three covers load at once and starts the next as one finishes", () => {
    expect(COVER_SLOTS).toBe(3);
    const all = ["a", "b", "c", "d", "e"].map((name) => ask(name, name));
    expect(granted).toEqual(["a", "b", "c"]);
    all[1]!.release();
    expect(granted).toEqual(["a", "b", "c", "d"]);
    all[1]!.release();                                       // releasing twice frees nothing more
    expect(granted).toEqual(["a", "b", "c", "d"]);
    all[4]!.release();                                       // a request given up while waiting never starts
    all[0]!.release();
    expect(granted).toEqual(["a", "b", "c", "d"]);
  });

  it("gives a free slot to a cover on the screen before one that was asked for earlier", () => {
    const [first] = [ask("a", "a"), ask("b", "b"), ask("c", "c"), ask("d", "above"), ask("e", "seen", true)];
    first!.release();
    expect(granted).toEqual(["a", "b", "c", "seen"]);
  });

  it("never lets one slow source hold every slot", () => {
    const [first] = [ask("slow", "slow 1"), ask("slow", "slow 2"), ask("slow", "slow 3"), ask("quick", "quick 1")];
    expect(granted).toEqual(["slow 1", "slow 2", "quick 1"]);
    first!.release();
    expect(granted).toEqual(["slow 1", "slow 2", "quick 1", "slow 3"]);
  });

  it("starts a cover OneShelf already keeps without a slot, and takes none from the others", () => {
    const [first, , , kept] = ["a", "b", "c", "kept", "d"].map((name) => ask(name, name));
    kept!.startNow();
    expect(granted).toEqual(["a", "b", "c", "kept"]);
    kept!.release();
    expect(granted).toEqual(["a", "b", "c", "kept"]);
    first!.release();
    expect(granted).toEqual(["a", "b", "c", "kept", "d"]);
  });
});
