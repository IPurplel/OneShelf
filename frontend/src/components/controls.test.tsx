/** The parts a person presses, writes in and chooses with: by mouse, by keyboard, and as a screen reader hears them. */
import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";

import { I18nProvider } from "@/i18n/i18n";
import type { Language } from "@/i18n/strings";
import { Button, IconButton, LinkButton } from "./Button";
import { PasswordField, SearchField, Select, TextField } from "./Field";
import { Switch } from "./Switch";
import { TabPanel, Tabs } from "./Tabs";
import { Toggle, Toggles } from "./Toggle";

const show = (ui: React.ReactNode, language: Language = "en") =>
  render(<I18nProvider language={language}><MemoryRouter>{ui}</MemoryRouter></I18nProvider>);

describe("Button", () => {
  it("does not send the form it happens to stand in, unless it is the one that should", async () => {
    const user = userEvent.setup();
    const send = vi.fn((event: React.FormEvent) => event.preventDefault());
    show(<form onSubmit={send}><Button>Look</Button><Button type="submit">Save</Button></form>);
    await user.click(screen.getByRole("button", { name: "Look" }));
    expect(send).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("keeps its words and the focus while busy, and does not answer a second press", async () => {
    const user = userEvent.setup();
    const press = vi.fn(), send = vi.fn((event: React.FormEvent) => event.preventDefault());
    show(<form onSubmit={send}><Button type="submit" busy onClick={press}>Save</Button></form>);
    const button = screen.getByRole("button", { name: "Save" });
    button.focus();
    await user.keyboard("{Enter}");
    await user.click(button);
    expect(press).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(button).toHaveFocus();
    expect(button).toHaveAttribute("aria-busy", "true");
    expect(button).toHaveAttribute("aria-disabled", "true");
  });

  it("is a link when it goes somewhere", () => {
    show(<LinkButton to="/shelf" variant="primary">Shelf</LinkButton>);
    expect(screen.getByRole("link", { name: "Shelf" })).toHaveAttribute("href", "/shelf");
  });
});

describe("IconButton", () => {
  it("has a name, and does not read its number out a second time", () => {
    show(<><IconButton icon="bell" label="Notifications, 120 new" count={120} /><IconButton icon="star" label="Favorite" count={0} /></>);
    const bell = screen.getByRole("button", { name: "Notifications, 120 new" });
    expect(bell).toHaveAttribute("title", "Notifications, 120 new");
    expect(bell).toHaveTextContent("99+");
    expect(screen.getByRole("button", { name: "Favorite" })).toHaveTextContent("");
  });
});

describe("Tabs", () => {
  function Shelf() {
    const [tab, setTab] = useState<"all" | "reading" | "done">("all");
    return <>
      <Tabs id="shelf" label="Your shelf" value={tab} onChange={setTab}
            tabs={[{ id: "all", label: "All", count: 312 }, { id: "reading", label: "Reading" }, { id: "done", label: "Finished" }]} />
      <TabPanel id="shelf" value={tab}>{`showing ${tab}`}</TabPanel>
    </>;
  }

  it.each(["en", "ar"] as const)("is one stop for Tab, with arrows that go where they point (%s)", async (language) => {
    const user = userEvent.setup();
    show(<Shelf />, language);
    const [on, back] = language === "ar" ? ["{ArrowLeft}", "{ArrowRight}"] : ["{ArrowRight}", "{ArrowLeft}"];
    await user.tab();
    const focused = () => document.activeElement?.textContent ?? "";
    expect(focused()).toMatch(/^All/);
    await user.keyboard(on);
    expect(focused()).toBe("Reading");
    expect(screen.getByRole("tabpanel", { name: "Reading" })).toHaveTextContent("showing reading");
    await user.keyboard(back + back);
    expect(focused()).toBe("Finished");                       // round the end
    await user.keyboard("{Home}");
    expect(focused()).toMatch(/^All/);
    await user.keyboard("{End}");
    expect(screen.getByRole("tab", { selected: true })).toHaveTextContent("Finished");
    await user.tab();
    expect(screen.getByRole("tablist")).not.toContainElement(document.activeElement as HTMLElement);
  });
});

describe("Toggle", () => {
  it("says whether it is on, inside a named group", async () => {
    const user = userEvent.setup();
    const press = vi.fn();
    show(<Toggles label="Language"><Toggle on onClick={press}>Arabic</Toggle><Toggle on={false}>English</Toggle></Toggles>);
    expect(screen.getByRole("group", { name: "Language" })).toContainElement(screen.getByRole("button", { name: "Arabic", pressed: true }));
    expect(screen.getByRole("button", { name: "English", pressed: false })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Arabic" }));
    expect(press).toHaveBeenCalledTimes(1);
  });
});

describe("Switch", () => {
  it("answers to its whole line, and reads its hint after its name", async () => {
    const user = userEvent.setup();
    const change = vi.fn();
    show(<Switch label="Download new chapters" hint="When a series has one." on={false} onChange={change} />);
    const control = screen.getByRole("switch", { name: "Download new chapters" });
    expect(control).toHaveAccessibleDescription("When a series has one.");
    await user.click(screen.getByText("When a series has one."));
    expect(change).toHaveBeenLastCalledWith(true);
    control.focus();
    await user.keyboard(" ");
    expect(change).toHaveBeenCalledTimes(2);
  });
});

describe("fields", () => {
  it("TextField ties its name, its hint and its problem to the field", async () => {
    const user = userEvent.setup();
    const change = vi.fn();
    show(<TextField label="Name" hint="Up to 40 characters." problem="This name is taken." value="" onChange={change} />);
    const field = screen.getByLabelText("Name");
    expect(field).toHaveAccessibleDescription("This name is taken. Up to 40 characters.");
    expect(field).toBeInvalid();
    expect(screen.getByRole("alert")).toHaveTextContent("This name is taken.");
    await user.type(field, "S");
    expect(change).toHaveBeenCalledWith("S");
  });

  it("PasswordField shows what was typed when asked, and never offers to correct it", async () => {
    const user = userEvent.setup();
    show(<PasswordField label="Password" autoComplete="new-password" value="secret1" onChange={() => {}} />);
    const field = screen.getByLabelText("Password");
    expect(field).toHaveAttribute("type", "password");
    expect(field).toHaveAttribute("autocomplete", "new-password");
    expect(field).toHaveAttribute("autocapitalize", "none");
    await user.click(screen.getByRole("button", { name: "Show password" }));
    expect(field).toHaveAttribute("type", "text");
    await user.click(screen.getByRole("button", { name: "Hide password" }));
    expect(field).toHaveAttribute("type", "password");
  });

  it("a refused password is selected, so that the next try takes its place", async () => {
    const user = userEvent.setup();
    function SignIn() {
      const [value, setValue] = useState(""), [problem, setProblem] = useState<string | null>(null);
      return <form onSubmit={(event) => { event.preventDefault(); setProblem(null); queueMicrotask(() => setProblem("Wrong password.")); }}>
        <PasswordField label="Password" autoComplete="current-password" value={value} onChange={setValue} problem={problem} /><Button type="submit">Open</Button></form>;
    }
    show(<SignIn />);
    await user.click(screen.getByLabelText("Password"));
    for (const attempt of ["first try", "second try"]) {
      await user.keyboard(attempt);
      expect(screen.getByLabelText("Password")).toHaveValue(attempt);
      await user.click(screen.getByRole("button", { name: "Open" }));
      expect(await screen.findByText("Wrong password.")).toBeInTheDocument();
      expect(screen.getByLabelText("Password")).toHaveFocus();
    }
    await user.keyboard("right");
    expect(screen.getByLabelText("Password")).toHaveValue("right");
  });

  it.each([["en", "This is still empty.", "This is too short."], ["ar", "هذا الحقل فارغ.", "هذه أقصر من المطلوب."]] as const)(
    "says what the browser will not send in the language of the page, one field at a time (%s)", async (language, empty, short) => {
      const user = userEvent.setup(), send = vi.fn((event: React.FormEvent) => event.preventDefault());
      function Join() {
        const [name, setName] = useState(""), [password, setPassword] = useState("");
        return <form onSubmit={send}><TextField label="Name" required value={name} onChange={setName} />
          <PasswordField label="Password" autoComplete="new-password" required minLength={6} value={password} onChange={setPassword} /><Button type="submit">Save</Button></form>;
      }
      show(<Join />, language);
      await user.click(screen.getByRole("button", { name: "Save" }));
      const [who, password] = [screen.getByLabelText("Name"), screen.getByLabelText("Password")];
      expect(who).toHaveFocus();
      expect(who).toHaveAccessibleDescription(empty);
      expect(password).toHaveAccessibleDescription(empty);
      // jsdom cannot tell that something is too short, so it is told. The browser draws its bubble unless the event was answered.
      Object.defineProperty(password, "validity", { configurable: true, value: { valid: false, tooShort: true } });
      expect(fireEvent.invalid(password)).toBe(false);
      expect(password).toHaveAccessibleDescription(short);
      await user.type(who, "Sara");
      await user.type(password, "abcdef");
      expect(screen.queryByText(empty)).toBeNull();
      expect(screen.queryByText(short)).toBeNull();
      await user.click(screen.getByRole("button", { name: "Save" }));
      expect(send).toHaveBeenCalledTimes(1);
    });

  it("SearchField can be emptied, and the focus stays in it", async () => {
    const user = userEvent.setup();
    function Search() {
      const [value, setValue] = useState("dune");
      return <SearchField label="Search" value={value} onChange={setValue} />;
    }
    show(<Search />);
    await user.click(screen.getByRole("button", { name: /clear/i }));
    expect(screen.getByRole("searchbox", { name: "Search" })).toHaveValue("");
    expect(screen.getByRole("searchbox")).toHaveFocus();
    expect(screen.queryByRole("button", { name: /clear/i })).not.toBeInTheDocument();
  });

  it("Select has a name also when it is not written beside it", async () => {
    const user = userEvent.setup();
    const change = vi.fn();
    const options = [{ value: "new", label: "Newest first" }, { value: "title", label: "By title" }] as const;
    show(<><Select label="Order" options={options} value="new" onChange={change} /><Select label="Quiet order" hideLabel options={options} value="new" onChange={change} /></>);
    await user.selectOptions(screen.getByRole("combobox", { name: "Order" }), "title");
    expect(change).toHaveBeenCalledWith("title");
    expect(screen.getByRole("combobox", { name: "Quiet order" })).toBeInTheDocument();
    expect(screen.queryByText("Quiet order")).not.toBeInTheDocument();
  });
});
