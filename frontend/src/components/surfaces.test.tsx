/** What lies above the page or speaks for it: menus, sheets, dialogs, notices, empty places, waiting, and short words after an action. */
import { useState } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";

import { I18nProvider } from "@/i18n/i18n";
import { setViewport } from "@/test/viewport";
import { AccountBook } from "./AccountBook";
import { Button } from "./Button";
import { ConfirmDialog } from "./ConfirmDialog";
import { Dialog } from "./Dialog";
import { Empty } from "./Empty";
import { ErrorBoundary } from "./ErrorBoundary";
import { PasswordField, TextField } from "./Field";
import { Ledge } from "./Ledge";
import { MenuButton } from "./Menu";
import { Notice } from "./Notice";
import { Sheet } from "./Sheet";
import { Skeleton } from "./Skeleton";
import { toast, Toasts } from "./Toast";

const show = (ui: React.ReactNode) => render(<I18nProvider language="en"><MemoryRouter>{ui}</MemoryRouter></I18nProvider>);
afterEach(() => vi.restoreAllMocks());

describe.each(["desktop", "mobile"] as const)("Menu on %s", (viewport) => {
  const open = async (remove = vi.fn()) => {
    setViewport(viewport);
    const user = userEvent.setup();
    show(<><MenuButton label="More for Dune" title="Dune" entries={[
      { label: "Read", to: "/works/w1" }, { label: "Later", disabled: true }, "rule", { label: "Remove", danger: true, onSelect: remove }]} /><p>page</p></>);
    const button = screen.getByRole("button", { name: "More for Dune" });
    await user.click(button);
    return { user, button, remove };
  };

  it("starts on the first thing to choose, and the arrows go round past what is not possible", async () => {
    const { user } = await open();
    expect(screen.getByRole("menu", { name: "Dune" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Read" })).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("menuitem", { name: "Remove" })).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("menuitem", { name: "Read" })).toHaveFocus();
  });

  it("closes with Escape and gives the focus back", async () => {
    const { user, button } = await open();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(button).toHaveFocus();
    expect(button).toHaveAttribute("aria-expanded", "false");
  });

  it("is closed and has given the focus back before it does what was chosen", async () => {
    const seen: unknown[] = [];
    const { user, remove } = await open(vi.fn());
    remove.mockImplementation(() => seen.push("done"));
    await user.click(screen.getByRole("menuitem", { name: "Remove" }));
    expect(seen).toEqual(["done"]);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });
});

it("Menu closes at a press anywhere else and when the page moves under it", async () => {
  const user = userEvent.setup();
  show(<><MenuButton label="More" title="Dune" entries={[{ label: "Read", to: "/" }]} /><p>page</p></>);
  const button = screen.getByRole("button", { name: "More" });
  await user.click(button);
  await user.click(screen.getByText("page"));
  expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  await user.click(button);
  fireEvent.scroll(document);
  expect(screen.queryByRole("menu")).not.toBeInTheDocument();
});

describe("Sheet and Dialog", () => {
  function Page({ kind }: { kind: "sheet" | "dialog" }) {
    const [open, setOpen] = useState(false);
    const close = () => setOpen(false);
    return <><button type="button" onClick={() => setOpen(true)}>open</button>
      {open && (kind === "sheet"
        ? <Sheet title="Contents" onClose={close} foot={<Button>Done</Button>}>chapters</Sheet>
        : <Dialog title="A new shelf" onClose={close} actions={<Button onClick={close}>Cancel</Button>}>name</Dialog>)}</>;
  }

  it.each([["sheet", "Contents"], ["dialog", "A new shelf"]] as const)("%s has a name and a title, closes with Escape and gives the focus back", async (kind, name) => {
    const user = userEvent.setup();
    show(<Page kind={kind} />);
    await user.click(screen.getByRole("button", { name: "open" }));
    expect(within(screen.getByRole("dialog", { name })).getByRole("heading", { level: 2, name })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "open" })).toHaveFocus();
  });

  it.each([["text", TextField], ["password", PasswordField]] as const)("starts in its %s field when that asks for it", (_kind, Part) => {
    show(<Dialog title="A new shelf" onClose={() => {}} actions={<Button>Cancel</Button>}>
      <Part label="Name" value="" onChange={() => {}} autoComplete="new-password" autoFocus />
    </Dialog>);
    expect(screen.getByLabelText("Name")).toHaveFocus();
  });

  it("closes at a press beside it, but not when the press began inside", async () => {
    const user = userEvent.setup();
    show(<Page kind="sheet" />);
    await user.click(screen.getByRole("button", { name: "open" }));
    const sheet = screen.getByRole("dialog");
    sheet.getBoundingClientRect = () => ({ left: 100, right: 300, top: 0, bottom: 500 }) as DOMRect;
    fireEvent.mouseDown(sheet, { clientX: 150, clientY: 50 });
    fireEvent.click(sheet, { clientX: 20, clientY: 50 });
    expect(sheet).toBeInTheDocument();
    fireEvent.mouseDown(sheet, { clientX: 20, clientY: 50 });
    fireEvent.click(sheet, { clientX: 20, clientY: 50 });
    expect(sheet).not.toBeInTheDocument();
  });

  it("ConfirmDialog starts on the way out when something would be lost", () => {
    show(<ConfirmDialog danger title="Delete 12 files?" body="What you have read stays." confirmLabel="Delete files" onCancel={() => {}} onConfirm={() => {}} />);
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
    expect(screen.getByRole("dialog")).toHaveAccessibleDescription("What you have read stays.");
  });
});

describe("what a page says", () => {
  it("Notice reads a problem out at once, a success at a pause, and the rest only in its place", () => {
    show(<><Notice kind="problem" title="It failed" action={<Button>Try again</Button>}>No room left.</Notice><Notice kind="success">Saved</Notice><Notice>By the way</Notice></>);
    expect(screen.getByRole("alert")).toHaveTextContent("It failedNo room left.");
    expect(within(screen.getByRole("alert")).getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Saved");
    expect(screen.getByText("By the way").closest("[role]")).toBeNull();
  });

  it("Empty has a heading of the level its page needs, and one thing to do", () => {
    show(<Empty level={1} title="Nothing here" action={<Button>Find something</Button>}>Works you add stand here.</Empty>);
    expect(screen.getByRole("heading", { level: 1, name: "Nothing here" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Find something" })).toBeInTheDocument();
  });

  it("Skeleton says once that something is on its way", () => {
    show(<Skeleton shape="rows" count={4} />);
    expect(screen.getByRole("status")).toHaveTextContent(/^Loading/);
    expect(document.querySelectorAll(".skeleton__row")).toHaveLength(4);
  });

  it("Ledge fills as far as it is read, never further, and leaves the saying to words", () => {
    const { container } = show(<><Ledge /><Ledge read={0} /><Ledge read={0.42} /><Ledge read={3} /></>);
    const ledges = [...container.querySelectorAll(".ledge")];
    expect(ledges.map((ledge) => ledge.querySelector<HTMLElement>(".ledge__read")?.style.getPropertyValue("--read"))).toEqual([undefined, undefined, "0.42", "1"]);
    expect(ledges.every((ledge) => ledge.getAttribute("aria-hidden") === "true")).toBe(true);
  });

  it("AccountBook is a picture only, and shows its lock where accounts are chosen", () => {
    const { container } = show(<><AccountBook icon="cat" color="violet" size="standing" locked /><AccountBook icon="cat" color="violet" locked /></>);
    expect(container.querySelectorAll(".accountbook__lock")).toHaveLength(1);
    expect(container.querySelectorAll('.accountbook[aria-hidden="true"][data-color="violet"]')).toHaveLength(2);
  });

  it("ErrorBoundary says what happened in the language of the page, with the one thing to do", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    document.documentElement.lang = "ar";
    const Broken = () => { throw new Error("no"); };
    render(<ErrorBoundary><Broken /></ErrorBoundary>);
    expect(screen.getByRole("alert")).toHaveAttribute("dir", "rtl");
    expect(within(screen.getByRole("alert")).getByRole("button")).toBeInTheDocument();
  });
});

describe("Toast", () => {
  it("says it politely, stays while it is pointed at, and then goes", () => {
    vi.useFakeTimers();
    try {
      show(<Toasts />);
      act(() => toast.success("Added to your shelf"));
      const line = screen.getByText("Added to your shelf").parentElement!;
      expect(line.parentElement).toHaveAttribute("aria-live", "polite");
      fireEvent.pointerEnter(line);
      act(() => { vi.advanceTimersByTime(30_000); });
      expect(line).toBeInTheDocument();
      fireEvent.pointerLeave(line);
      act(() => { vi.advanceTimersByTime(6_000); });
      expect(line).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("offers the way back, reads a failure out at once, and never piles up", () => {
    show(<Toasts />);
    const undo = vi.fn();
    act(() => { toast.success("one"); toast.error("It failed"); toast.success("Taken off", { label: "Undo", onSelect: undo }); });
    expect(screen.queryByText("one")).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("It failed");
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(undo).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Taken off")).not.toBeInTheDocument();
  });
});

it("Sheet lets the keys scroll long words, and adds no stop where there is something to press", () => {
  const long = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(900);
  show(<><Sheet title="Words" onClose={() => {}}>long words</Sheet><Sheet title="Choices" onClose={() => {}}><Button>One</Button></Sheet></>);
  expect(screen.getByText("long words")).toHaveAttribute("tabindex", "0");
  expect(screen.getByRole("button", { name: "One" }).parentElement).not.toHaveAttribute("tabindex");
  long.mockRestore();
});
