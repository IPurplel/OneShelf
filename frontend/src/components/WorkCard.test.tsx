/**
 * A fast scroll used to leave every later cover blank: three cards scrolled far past kept the three slots, and the
 * browser never loads a lazy image that far away (seen in Chromium, 2026-12-31: 0 of 15 covers after 200 s).
 */
import { Fragment, StrictMode, type ComponentType, type ReactNode } from "react";
import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";

import { I18nProvider } from "@/i18n/i18n";
import { WorkCard } from "./WorkCard";

let covers = 0;                     // a cover shown once is known from then on: every test has its own
const observers = new Map<Element, (near: boolean) => void>();

beforeEach(() => {
  observers.clear();
  covers++;
  vi.stubGlobal("IntersectionObserver", class {
    constructor(private readonly callback: (entries: { isIntersecting: boolean }[]) => void) {}
    observe(node: Element) { observers.set(node, (near) => this.callback([{ isIntersecting: near }])); }
    disconnect() {}
  });
});
afterEach(async () => {
  await new Promise((resolve) => setTimeout(resolve));      // a question still to be asked belongs to its own test
  vi.unstubAllGlobals();
});

const answer = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });

function shelf(count: number, Around: ComponentType<{ children: ReactNode }> = Fragment) {
  const { container } = render(<Around><MemoryRouter><I18nProvider>
    {Array.from({ length: count }, (_, i) =>
      <WorkCard key={i} work={{ work_id: `w${i}`, title: `Work ${i}`, cover_url: `/api/covers?source=s${i}&url=${covers}-${i}` }} />)}
  </I18nProvider></MemoryRouter></Around>);
  const cards = [...container.querySelectorAll(".cover")];
  return { image: (i: number) => cards[i]!.querySelector("img"),
           near: (i: number, value: boolean) => act(() => observers.get(cards[i]!)!(value)) };
}

it("gives up the turn of a card that was scrolled past before its cover came", async () => {
  const { image, near } = shelf(4);
  for (const i of [0, 1, 2, 3]) near(i, true);
  expect([0, 1, 2, 3].map((i) => image(i) !== null)).toEqual([true, true, true, false]);
  const abandoned = image(0)!;
  Object.defineProperty(abandoned, "complete", { value: false });
  near(0, false);
  expect(image(0)).toBeNull();
  await Promise.resolve();
  expect(abandoned).not.toHaveAttribute("src");              // which is what stops the request
  expect(abandoned).not.toHaveAttribute("srcset");
  expect(image(3)).not.toBeNull();
});

it("does not take the address from a cover that is only mounted twice, as React does in development", async () => {
  const { image, near } = shelf(1, StrictMode);
  near(0, true);
  await Promise.resolve();
  expect(image(0)).toHaveAttribute("src");
});

it("keeps a cover that has loaded, however far the page scrolls", () => {
  const { image, near } = shelf(1);
  near(0, true);
  Object.defineProperty(image(0)!, "naturalWidth", { value: 240 });
  fireEvent.load(image(0)!);
  near(0, false);
  expect(image(0)).not.toBeNull();
});

it("shows a cover OneShelf already keeps while others still wait for their source", async () => {
  const asked: string[][] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, options: RequestInit) => {
    asked.push(JSON.parse(String(options.body)).covers);
    return answer({ kept: [`/api/covers?source=s4&url=${covers}-4`] });
  }));
  const { image, near } = shelf(5);
  for (const i of [0, 1, 2, 3, 4]) near(i, true);
  expect(image(4)).toBeNull();
  await vi.waitFor(() => expect(image(4)).not.toBeNull());
  expect(image(3)).toBeNull();
  expect(asked).toEqual([[`/api/covers?source=s3&url=${covers}-3`, `/api/covers?source=s4&url=${covers}-4`]]);   // one question for both
});

it("shows a cover at once when its card comes back", () => {
  const first = shelf(1);
  first.near(0, true);
  Object.defineProperty(first.image(0)!, "naturalWidth", { value: 240 });
  fireEvent.load(first.image(0)!);
  expect(shelf(1).image(0)).not.toBeNull();                 // not near yet, and nobody was asked
});
