import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { chapterIntent } from "./chapterIntent";
import { chapters } from "./chapterMemory";

// jsdom has no pointer events; what matters here is which kind of pointer it was.
if (typeof PointerEvent === "undefined") {
  vi.stubGlobal("PointerEvent", class extends MouseEvent {
    readonly pointerType: string;
    constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerType = init.pointerType ?? ""; }
  });
}

let warm: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.useFakeTimers();
  warm = vi.spyOn(chapters, "warm").mockImplementation(() => {});
  render(<div {...chapterIntent}>
    <a href="/read/u1?work=w&track=t"><span>one</span></a><a href="/read/u2?work=w">two</a>
    <a href="/read/u3?work=w&format=pdf">book</a><a href="/works/w">work</a>
  </div>);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it("warms the chapter a mouse rests on, not those it crosses", () => {
  fireEvent.pointerOver(screen.getByText("one"), { pointerType: "mouse" });
  vi.advanceTimersByTime(60);
  fireEvent.pointerOut(screen.getByText("one"));
  fireEvent.pointerOver(screen.getByText("two"), { pointerType: "mouse" });
  vi.advanceTimersByTime(200);
  expect(warm.mock.calls).toEqual([["u2"]]);
});

it("warms on press without waiting, and on keyboard focus", () => {
  fireEvent.pointerDown(screen.getByText("one"), { pointerType: "mouse" });
  expect(warm).toHaveBeenLastCalledWith("u1");
  screen.getByText("two").focus();
  vi.advanceTimersByTime(200);
  expect(warm).toHaveBeenLastCalledWith("u2");
});

it("does not warm the rows a finger scrolls past", () => {
  fireEvent.pointerDown(screen.getByText("one"), { pointerType: "touch" });
  fireEvent.pointerCancel(screen.getByText("one"));
  vi.advanceTimersByTime(500);
  expect(warm).not.toHaveBeenCalled();
  fireEvent.pointerDown(screen.getByText("one"), { pointerType: "touch" });
  vi.advanceTimersByTime(100);
  expect(warm.mock.calls).toEqual([["u1"]]);
});

it("leaves book files and other links alone", () => {
  for (const name of ["book", "work"]) {
    fireEvent.pointerDown(screen.getByText(name), { pointerType: "mouse" });
    vi.advanceTimersByTime(200);
  }
  expect(warm).not.toHaveBeenCalled();
});
