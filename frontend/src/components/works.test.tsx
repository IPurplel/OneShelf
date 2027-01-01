/** Works on their shelves: what a card says and does, in a grid, in a row, in the hand and with the keys. */
import { useState } from "react";
import { act, createEvent, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, useLocation } from "react-router-dom";

import { I18nProvider } from "@/i18n/i18n";
import type { Language } from "@/i18n/strings";
import type { WorkView } from "@/lib/workView";
import { setViewport } from "@/test/viewport";
import { WorkCard, type CardWork } from "./WorkCard";
import { ViewPicker, WorkGrid, WorkGridSkeleton } from "./WorkGrid";
import { WorkLead, WorkRow } from "./WorkRow";

const DUNE: CardWork = { work_id: "w1", title: "Dune", content_type: "novel", availability: { en: 2 } };
const Where = () => <output>{useLocation().pathname}</output>;
const show = (ui: React.ReactNode, language: Language = "en") =>
  render(<I18nProvider language={language}><MemoryRouter>{ui}<Where /></MemoryRouter></I18nProvider>);
const place = () => screen.getByRole("status", { name: "" }).textContent;
afterEach(() => vi.useRealTimers());

describe("WorkCard", () => {
  it.each<[string, Partial<CardWork>, string]>([
    ["what it is and in which language", {}, "Novel in English"],
    ["how many languages, when there are several", { availability: { en: 2, ar: 1 } }, "Novel in 2 languages"],
    ["how far it is read, once it is", { fraction: 0.42 }, "42% read"],
    ["that it is finished", { fraction: 1 }, "Finished"],
    ["nothing it does not know", { content_type: null, availability: {} }, ""],
  ])("says one thing under its title: %s", (_what, more, line) => {
    const { container } = show(<WorkCard work={{ ...DUNE, ...more }} />);
    expect(container.querySelector(".workcard__line")).toHaveTextContent(new RegExp(`^${line}$`));
  });

  it("says a problem, or what just happened, in place of the line", () => {
    show(<><WorkCard work={DUNE} problem="The download failed." status="Added" /><WorkCard work={{ ...DUNE, title: "Emma" }} status="Added to downloads" /></>);
    expect(screen.getByRole("alert")).toHaveTextContent("The download failed.");
    expect(screen.queryByText("Added")).not.toBeInTheDocument();
    expect(screen.getByText("Added to downloads")).toHaveAttribute("role", "status");
    expect(screen.queryByText("Novel in English")).not.toBeInTheDocument();
  });

  it("is a link to a work, and a button for what is not a work yet", async () => {
    const user = userEvent.setup();
    const open = vi.fn();
    show(<><WorkCard work={DUNE} /><WorkCard work={{ work_id: null, title: "New" }} onOpen={open} /><WorkCard work={{ work_id: null, title: "Waiting" }} onOpen={open} busy /></>);
    expect(screen.getByRole("link", { name: "Dune" })).toHaveAttribute("href", "/works/w1");
    await user.click(screen.getByRole("button", { name: "Waiting" }));
    expect(open).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "New" }));
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("flags new chapters, and sets a title in the other script apart without moving it to the other side, with all of it in the tooltip", () => {
    show(<WorkCard work={{ ...DUNE, title: "كثيب" }} fresh={3} />);
    expect(screen.getByText(/3 new/i)).toBeInTheDocument();
    const link = screen.getByRole("link", { name: "كثيب" });
    expect(link.querySelector("bdi")).toHaveTextContent("كثيب");
    expect(link).not.toHaveAttribute("dir");                    // that would also turn the side it stands on
    expect(screen.getByRole("link", { name: "كثيب" })).toHaveAttribute("title", "كثيب");
  });

  it("keeps everything else it can do in one menu behind one button", async () => {
    const user = userEvent.setup();
    const remove = vi.fn();
    show(<><WorkCard work={DUNE} menu={[{ label: "Take off", onSelect: remove }]} /><WorkCard work={{ ...DUNE, title: "Emma" }} menu={[]} /></>);
    expect(screen.getAllByRole("button")).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "More for Dune" }));
    await user.click(screen.getByRole("menuitem", { name: "Take off" }));
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it("is a checkbox while several are being chosen", async () => {
    const user = userEvent.setup();
    const choose = vi.fn();
    show(<WorkCard work={DUNE} menu={[{ label: "Take off" }]} chosen={false} onChoose={choose} />);
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    await user.click(screen.getByText("Novel in English"));
    expect(choose).toHaveBeenCalledWith(true);
    expect(screen.getByRole("checkbox", { name: "Dune" })).toBeInTheDocument();
  });

  describe("held with a finger", () => {
    /** jsdom has pointer events without a place. */
    const touch = (what: "pointerDown" | "pointerMove" | "pointerUp", on: HTMLElement, y: number) => {
      const event = createEvent[what](on);
      for (const [name, value] of Object.entries({ pointerType: "touch", clientX: 10, clientY: y })) Object.defineProperty(event, name, { value });
      fireEvent(on, event);
    };
    const hold = (ms: number, move = 0) => {
      setViewport("mobile");
      vi.useFakeTimers();
      show(<WorkCard work={DUNE} menu={[{ label: "Take off" }]} />);
      const link = screen.getByRole("link", { name: "Dune" });
      touch("pointerDown", link, 10);
      if (move) touch("pointerMove", link, 10 + move);
      act(() => { vi.advanceTimersByTime(ms); });
      touch("pointerUp", link, 10 + move);
      fireEvent.click(link);
    };

    it("opens the menu and not the work", () => {
      hold(600);
      expect(screen.getByRole("menuitem", { name: "Take off" })).toBeInTheDocument();
      expect(place()).toBe("/");
    });
    it("opens the work after a short tap", () => {
      hold(100);
      expect(screen.queryByRole("menu")).not.toBeInTheDocument();
      expect(place()).toBe("/works/w1");
    });
    it("leaves a finger that scrolls alone", () => {
      hold(600, 40);
      expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    });
  });
});

describe("WorkGrid", () => {
  it("is a named list in the chosen view", async () => {
    const user = userEvent.setup();
    function Page() {
      const [view, setView] = useState<WorkView>("covers");
      return <><ViewPicker view={view} onChange={setView} /><WorkGrid view={view} label="Shelf">{[DUNE, { ...DUNE, title: "Emma" }].map((work) => <WorkCard key={work.title} work={work} />)}{false}</WorkGrid></>;
    }
    show(<Page />);
    const list = screen.getByRole("list", { name: "Shelf" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Covers", pressed: true })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "List" }));
    expect(list.parentElement).toHaveAttribute("data-view", "list");
    expect(screen.getByRole("button", { name: "List", pressed: true })).toBeInTheDocument();
  });

  it("waits in the same shape, and says so once", () => {
    const { container } = show(<WorkGridSkeleton count={5} view="large" />);
    expect(screen.getByText(/^Loading/)).toBeInTheDocument();
    expect(container.querySelectorAll('.workgrid[data-view="large"] .workgrid__cell')).toHaveLength(5);
  });
});

describe("WorkRow", () => {
  const row = <WorkRow title="Reading now" to="/shelf?view=reading" lead={<WorkLead work={{ ...DUNE, fraction: 0.5 }} line="Chapter 12"><button type="button">Go on</button></WorkLead>}>
    {["Emma", "Ulysses", "Beloved"].map((title) => <WorkCard key={title} work={{ ...DUNE, title }} />)}
  </WorkRow>;

  it.each(["en", "ar"] as const)("goes from card to card with the arrow that points there, and stops at the ends (%s)", async (language) => {
    const user = userEvent.setup();
    show(row, language);
    const [on, back] = language === "ar" ? ["{ArrowLeft}", "{ArrowRight}"] : ["{ArrowRight}", "{ArrowLeft}"];
    screen.getByRole("link", { name: "Emma" }).focus();
    await user.keyboard(on);
    expect(screen.getByRole("link", { name: "Ulysses" })).toHaveFocus();
    await user.keyboard(on + on);
    expect(screen.getByRole("link", { name: "Beloved" })).toHaveFocus();
    await user.keyboard(back);
    expect(screen.getByRole("link", { name: "Ulysses" })).toHaveFocus();
  });

  it("starts with the work you are in, and names what its link leads to", () => {
    show(row);
    const list = screen.getByRole("list", { name: "Reading now" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(4);
    expect(within(list).getByRole("heading", { level: 3, name: "Dune" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "All of Reading now" })).toHaveAttribute("href", "/shelf?view=reading");
  });

  it.each([["en", 1], ["ar", -1]] as const)("has its two buttons only while something is out of sight (%s)", (language, sign) => {
    const { container } = show(row, language);
    const box = container.querySelector(".workrow__scroll")!;
    expect(container.querySelector(".workrow__steps")).toBeNull();
    Object.defineProperties(box, { scrollWidth: { value: 1000 }, clientWidth: { value: 400 }, scrollLeft: { value: 0, writable: true } });
    const by = vi.fn();
    box.scrollBy = by;
    fireEvent.scroll(box);
    const [back, on] = [...container.querySelectorAll(".workrow__steps button")] as HTMLElement[];
    expect(back).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(on!);
    expect(by.mock.calls[0]![0].left).toBeCloseTo(sign * 340);
    box.scrollLeft = sign * 600;
    fireEvent.scroll(box);
    expect(on).toHaveAttribute("aria-disabled", "true");
    expect(back).not.toHaveAttribute("aria-disabled");
  });
});
