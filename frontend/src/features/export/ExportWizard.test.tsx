/** Master §34: what is copied and where is said before anything happens, and nothing is ever downloaded for it. */
import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { get, mockApi, post } from "@/test/http";
import { renderWithProviders } from "@/test/render";
import { ExportWizard } from "./ExportWizard";

const unit = (id: string, title: string, downloaded = true) => ({ id, title, number: null, unit_type: "chapter", volume: null, order: 1, release_date: null,
  availability: "available", url: null, downloaded, formats: downloaded ? ["cbz"] : [], read_state: "unread", fraction: 0, read_at: null });
const WORK = {
  work: { id: "w1", title: "The Irregular Chronicle", original_title: null, creator: null, description: null, content_type: "manga", content_type_source: "source", aliases: [] },
  shelf: { on_shelf: true, favorite: false, pinned: false, completed: false },
  follow: { following: false, preferred_source_id: null, track_id: null, language: null, last_successful_at: null },
  tracks: [{ id: "t1", source_id: "alpha", language: "en", kind: "local", availability: "available", unit_count: 3 }],
  selected_track_id: "t1", units: [unit("u1", "Prologue"), unit("u2", "Chapter 1"), unit("u3", "Chapter 2", false)], continue_unit_id: "u1",
};
const PREVIEW = { files: 2, total_bytes: 2000, missing_units: [] as string[], choices: [], disclosure: null };
const REPORT = { job_id: "j1", state: "completed", copied: 2, skipped: 0, failed: 0, errors: [] as string[] };
const mock = (...more: Parameters<typeof mockApi>[0]) => mockApi([...more, get("/api/works/w1", WORK), post("/api/export/preview", PREVIEW), post("/api/export", REPORT)]);
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const folder = () => screen.getByRole("textbox", { name: "Folder to copy to" });

async function open() {
  const user = userEvent.setup();
  renderWithProviders(<ExportWizard workId="w1" onClose={() => {}} />);
  await screen.findByRole("textbox");
  return user;
}

afterEach(() => vi.unstubAllGlobals());

describe("Export", () => {
  it("says what will be copied and where, and copies exactly that", async () => {
    const calls = mock();
    const user = await open();
    expect(button("Continue")).toBeDisabled();
    await user.type(folder(), "/usb");
    await user.click(screen.getByRole("radio", { name: /one zip/i }));
    await user.selectOptions(screen.getByRole("combobox", { name: /there already/i }), "keep_both");
    await user.click(button("Continue"));
    const review = await screen.findByText("2 files, \u20682.0 KB\u2069");
    expect(calls.some((call) => call.url === "/api/export")).toBe(false);
    for (const words of ["/usb", "As one ZIP file", "Keep both"]) expect(review.closest("dl")).toHaveTextContent(words);
    await user.click(button("Copy 2 files"));
    expect(await screen.findByText("2 files copied.")).toBeInTheDocument();
    const [asked, done] = ["/api/export/preview", "/api/export"].map((url) => calls.find((call) => call.url === url)?.body as object);
    expect(asked).toEqual({ work_id: "w1", language: "en", source_id: "alpha", unit_ids: ["u1", "u2"], destination: "/usb", output: "zip", conflict: "keep_both" });
    expect(done).toEqual({ ...asked, missing_policy: "export_downloaded_only" });
  });

  it("offers only what is downloaded, says what is not, and never downloads for it (INV-21)", async () => {
    const calls = mock(post("/api/export/preview", { ...PREVIEW, files: 1, missing_units: ["u2"] }));
    const user = await open();
    expect(screen.getByText(/one more is not downloaded/i)).toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: "Only some" }));
    expect(screen.getAllByRole("checkbox").map((box) => box.closest("label")?.textContent)).toEqual(["Prologue", "Chapter 1"]);
    await user.click(screen.getByRole("radio", { name: /everything here/i }));
    await user.type(folder(), "/usb");
    await user.click(button("Continue"));
    expect(await screen.findByText(/missing or damaged in the library and is left out/i)).toBeInTheDocument();
    await user.click(button("Copy one file"));
    const sent = calls.find((call) => call.url === "/api/export")?.body as Record<string, unknown>;
    expect(sent.missing_policy).toBe("export_downloaded_only");
    expect(sent).not.toHaveProperty("acknowledge_permanent_download");
  });

  it("copies only the chapters that are chosen, and keeps the choices on the way back", async () => {
    const calls = mock();
    const user = await open();
    await user.type(folder(), "/usb");
    await user.click(screen.getByRole("radio", { name: "Only some" }));
    expect(button("Continue")).toBeDisabled();
    await user.click(screen.getByRole("checkbox", { name: "Chapter 1" }));
    await user.click(button("Continue"));
    await user.click(await screen.findByRole("button", { name: "Back" }));
    expect(folder()).toHaveValue("/usb");
    expect(screen.getByRole("checkbox", { name: "Chapter 1" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Prologue" })).not.toBeChecked();
    expect((calls.find((call) => call.url === "/api/export/preview")?.body as { unit_ids: string[] }).unit_ids).toEqual(["u2"]);
  });

  it.each(["failure", "success"] as const)("does not let a late %s speak for choices that changed since", async (late) => {
    let answer!: (response: Response) => void;
    let checks = 0;
    vi.stubGlobal("fetch", vi.fn((path: string) => {
      if (path.startsWith("/api/works/")) return Promise.resolve(Response.json(WORK));
      checks += 1;
      return checks === 1 ? new Promise<Response>((resolve) => { answer = resolve; }) : Promise.resolve(Response.json(PREVIEW));
    }));
    const user = await open();
    await user.type(folder(), "/A");
    await user.click(button("Continue"));
    await user.clear(folder());
    await user.type(folder(), "/A");                                          // even when it reads the same again
    await act(async () => answer(late === "failure" ? Response.json({ error: { code: "X", message: "Old check failed" } }, { status: 503 }) : Response.json({ ...PREVIEW, files: 1 })));
    expect(folder()).toBeInTheDocument();
    expect(screen.queryByText("Old check failed")).toBeNull();
    await user.click(button("Continue"));
    expect(await screen.findByText(/^2 files,/)).toBeInTheDocument();
  });

  it.each([["en", "destination_missing", /no such folder/i], ["en", "destination_full", /not enough free space/i], ["ar", "destination_closed", /لا يُسمح/]] as const)(
    "says in %s what is wrong with the folder: %s", async (language, category, words) => {
      mock(post("/api/export/preview", { error: { code: "EXPORT_REFUSED", message: "destination", category } }, 422));
      const user = userEvent.setup();
      renderWithProviders(<ExportWizard workId="w1" onClose={() => {}} />, { language });
      const field = await screen.findByRole("textbox");
      await user.type(field, "/usb");
      await user.click(button(language === "en" ? "Continue" : "متابعة"));
      expect(await screen.findByText(words)).toBeInTheDocument();
      expect(field).toHaveAttribute("aria-invalid", "true");
      expect(field).toHaveValue("/usb");
    });

  it("names the files that could not be copied and why, and lets the choices be changed", async () => {
    mock(post("/api/export", { ...REPORT, state: "completed_with_issues", copied: 0, skipped: 1, failed: 1, errors: ["/usb/W (en)/Chapter 1.cbz: a different file already exists at the destination"] }));
    const user = await open();
    await user.type(folder(), "/usb");
    await user.click(button("Continue"));
    await user.click(await screen.findByRole("button", { name: "Copy 2 files" }));
    const line = (await screen.findByText("Chapter 1", { selector: "bdi" })).closest("li")!;
    expect(within(line).getByText(/a different file with this name/i)).toBeInTheDocument();
    expect(screen.getByText(/1 was there already/i)).toBeInTheDocument();
    await user.click(button("Change and try again"));
    expect(folder()).toHaveValue("/usb");
  });

  it("copies from the source and language that are open on the work page", async () => {
    const calls = mock(get("/api/works/w1", { ...WORK, tracks: [...WORK.tracks, { ...WORK.tracks[0], id: "t-ar", source_id: "beta", language: "ar" }], selected_track_id: "t-ar", units: [unit("a1", "الفصل ١")] }));
    renderWithProviders(<ExportWizard workId="w1" trackId="t-ar" onClose={() => {}} />);
    const user = userEvent.setup();
    await user.type(await screen.findByRole("textbox"), "/usb");
    await user.click(button("Continue"));
    await screen.findByText(/^2 files,/);
    expect(calls).toContainEqual({ url: "/api/works/w1?track_id=t-ar", method: "GET", body: undefined });
    expect(calls.find((call) => call.url === "/api/export/preview")?.body).toMatchObject({ source_id: "beta", language: "ar", unit_ids: ["a1"] });
  });

  it("says so when nothing is downloaded yet", async () => {
    mock(get("/api/works/w1", { ...WORK, units: [unit("u3", "Chapter 2", false)] }));
    renderWithProviders(<ExportWizard workId="w1" onClose={() => {}} />);
    expect(await screen.findByText("Nothing to copy yet")).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});
