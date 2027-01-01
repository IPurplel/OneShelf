import { describe, expect, it } from "vitest";

import { coverBackdrop, coverNow, coverSizes } from "./cover";

const COVER = "/api/covers?source=oneshelf.x&url=https%3A%2F%2Fcdn.example%2Fa.jpg";

describe("cover sizes", () => {
  it("offers a card and a dense-screen size of our own covers", () => {
    expect(coverSizes(COVER, 190)).toEqual({ srcSet: `${COVER}&w=240 240w, ${COVER}&w=480 480w`, sizes: "190px" });
    expect(coverBackdrop(COVER)).toBe(`${COVER}&w=1080`);
  });

  it("marks the cover a work's own page is waiting for, in every size", () => {
    expect(coverNow(COVER)).toBe(`${COVER}&now=1`);
    expect(coverSizes(coverNow(COVER), 180).srcSet).toBe(`${COVER}&now=1&w=240 240w, ${COVER}&now=1&w=480 480w`);
    expect(coverNow("/covers/a.png")).toBe("/covers/a.png");
  });

  it("leaves any other address exactly as it is", () => {
    expect(coverSizes("/covers/a.png", 190)).toEqual({});
    expect(coverBackdrop("/covers/a.png")).toBe("/covers/a.png");
  });
});
