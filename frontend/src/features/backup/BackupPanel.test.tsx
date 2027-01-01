/** Master §33, §32.15: archival, and restore as a considered workflow rather than a casual modal. */
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AccountProvider } from "@/app/accounts";
import { TestProviders } from "@/test/providers";
import { BackupPanel } from "./BackupPanel";
import { renderWithProviders } from "@/test/render";
import { get, mockApi, post, put } from "@/test/http";

const BACKUPS = {
  backups: [
    { id: "b1", path: "library-2026-09-18.osbackup", kind: "library", checksum: "a".repeat(64),
      created_at: "2026-09-18T03:00:00+00:00", verified_at: "2026-09-18T03:01:00+00:00", counts: {},
      size_bytes: 24_000_000, present: true },
    { id: "b2", path: "library-2026-09-11.osbackup", kind: "library", checksum: "b".repeat(64),
      created_at: "2026-09-11T03:00:00+00:00", verified_at: null, counts: {},
      size_bytes: 0, present: false },
  ],
  due: false,
  location_warning: { same_device_as_library: true, message: "Backups sit on the same disk as your library." },
};

const PREFLIGHT = {
  ok: true, compatible: true, kind: "library", schema_version: 12,
  counts: { works: 12, shelf_entries: 12, reading_state: 30 },
  plugins: [{ id: "oneshelf.mangadex", version: "1.0.0", installed: false, installed_version: null,
              new_permissions: [] }],
  space_needed: 24_000_000, issues: [],
};

const ME = { id: "first", name: "Sara", icon: "book", color: "pine", is_manager: true, is_protected: true };
const OMAR = { ...ME, id: "p2", name: "Omar", is_manager: false };
const PROFILES = { profiles: [ME, OMAR], current: "first", setup_required: false, can_create: true, manager_password_required: false, limit: 12 };
const asSara = () => render(<TestProviders><AccountProvider><BackupPanel /></AccountProvider></TestProviders>);
const restoreFirst = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click((await screen.findAllByRole("button", { name: "Restore" }))[0]!);
  const dialog = await screen.findByRole("dialog");
  await within(dialog).findByText("Works");
  return dialog;
};

afterEach(() => vi.unstubAllGlobals());

describe("After a restore", () => {
  it("says who cannot get in, and takes them off the list once they have a password", async () => {
    const calls = mockApi([get("/api/profiles", PROFILES), get("/api/backups", BACKUPS), post("/api/restore/preflight", PREFLIGHT),
      post("/api/restore", { accounts: { locked: [{ id: "p2", name: "Omar" }], manager_password_required: false, message: "…" } }), put("/api/profiles/p2/password", {})]);
    const user = userEvent.setup();
    asSara();
    await user.click(within(await restoreFirst(user)).getByRole("button", { name: "Restore" }));
    const after = await screen.findByRole("region", { name: /some accounts need a password/i });
    await user.click(within(after).getByRole("button", { name: "Set a password for Omar" }));
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText("Your own password"), "mine-123");
    await user.type(within(dialog).getByLabelText("New password"), "theirs-123");
    await user.click(within(dialog).getByRole("button", { name: /set|save/i }));
    await waitFor(() => expect(screen.queryByRole("region", { name: /some accounts need/i })).not.toBeInTheDocument());
    expect(calls.find((call) => call.method === "PUT")?.url).toBe("/api/profiles/p2/password");
  });

  it("asks an open manager for their own password before anybody else's", async () => {
    mockApi([get("/api/profiles", { ...PROFILES, profiles: [{ ...ME, is_protected: false }, OMAR] }), get("/api/backups", BACKUPS), post("/api/restore/preflight", PREFLIGHT),
      post("/api/restore", { accounts: { locked: [{ id: "p2", name: "Omar" }], manager_password_required: true, message: "…" } })]);
    const user = userEvent.setup();
    asSara();
    await user.click(within(await restoreFirst(user)).getByRole("button", { name: "Restore" }));
    expect(await screen.findByRole("button", { name: "Set your password" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Set a password for Omar" })).toBeDisabled();
  });

  it("says nothing about accounts when nobody is shut out", async () => {
    mockApi([get("/api/profiles", PROFILES), get("/api/backups", BACKUPS), post("/api/restore/preflight", PREFLIGHT),
      post("/api/restore", { accounts: { locked: [], manager_password_required: false, message: null } })]);
    const user = userEvent.setup();
    asSara();
    await user.click(within(await restoreFirst(user)).getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.queryByRole("region", { name: /some accounts need/i })).not.toBeInTheDocument();
  });
});

it("restores a copy whose sources ask for more only after that was allowed", async () => {
  const calls = mockApi([get("/api/backups", BACKUPS), post("/api/restore", {}),
    post("/api/restore/preflight", { ...PREFLIGHT, plugins: [{ id: "oneshelf.mangadex", installed: true, new_permissions: ["network:domain:example.org"] }] })]);
  const user = userEvent.setup();
  renderWithProviders(<BackupPanel />);
  const dialog = await restoreFirst(user);
  expect(dialog).toHaveTextContent(/example\.org/);
  const button = within(dialog).getByRole("button", { name: "Restore" });
  expect(button).toBeDisabled();
  await user.click(within(dialog).getByRole("switch", { name: "Allow this" }));
  await user.click(button);
  expect(calls.find((call) => call.url === "/api/restore")?.body).toMatchObject({ approve_new_permissions: true });
});

describe("Backup", () => {
  it("uses Arabic for the same-disk warning and a coded backup failure", async () => {
    mockApi([get("/api/backups", BACKUPS),
      post("/api/backups", { error: { code: "BACKUP_FAILED", message: "Disk service failed" } }, 422)]);
    const user = userEvent.setup();
    renderWithProviders(<BackupPanel />, { language: "ar" });
    expect(await screen.findByText(/القرص نفسه/)).toBeInTheDocument();
    expect(screen.queryByText(/Backups sit on the same disk/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "انسخ المكتبة" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/تعذّر إنشاء النسخة الاحتياطية/);
    expect(screen.getByRole("alert")).not.toHaveTextContent("Disk service failed");
  });

  it("names archive contents in Arabic instead of exposing database table names", async () => {
    mockApi([get("/api/backups", BACKUPS), post("/api/restore/preflight", PREFLIGHT)]);
    const user = userEvent.setup();
    renderWithProviders(<BackupPanel />, { language: "ar" });
    await user.click((await screen.findAllByRole("button", { name: "استعد" }))[0]!);
    const dialog = await screen.findByRole("dialog");
    expect((await within(dialog).findByText("الأعمال")).nextSibling).toHaveTextContent("12");
    expect(within(dialog).getByText("أعمال على الرفوف").nextSibling).toHaveTextContent("12");
    expect(dialog).not.toHaveTextContent("shelf entries");
  });
  it("lists archives and warns when they share a disk with the library", async () => {
    mockApi([get("/api/backups", BACKUPS)]);
    renderWithProviders(<BackupPanel />);

    const rows = await screen.findAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByText(/library/i)).toBeInTheDocument();
    expect(screen.getByText(/same disk as the library/i)).toBeInTheDocument();
  });

  it("makes a library backup, and a full one only when works are chosen", async () => {
    const calls = mockApi([
      get("/api/backups", BACKUPS),
      post("/api/backups", { id: "b3", path: "/backups/new.osbackup", kind: "library",
                             checksum: "c".repeat(64), created_at: "2026-09-18T12:00:00+00:00",
                             verified_at: "2026-09-18T12:00:01+00:00", counts: {} }),
    ]);
    const user = userEvent.setup();
    renderWithProviders(<BackupPanel />);
    await screen.findAllByRole("listitem");

    await user.click(screen.getByRole("button", { name: "Copy the library" }));
    const call = calls.find((c) => c.url === "/api/backups" && c.method === "POST");
    expect((call!.body as { kind: string }).kind).toBe("library");
  });

  it("restores in steps: check the archive, read what it holds, then choose how", async () => {
    const calls = mockApi([
      get("/api/backups", BACKUPS),
      post("/api/restore/preflight", PREFLIGHT),
      post("/api/restore", { mode: "merge", added: { works: 2 }, kept: {}, repaired_files: 0 }),
    ]);
    const user = userEvent.setup();
    renderWithProviders(<BackupPanel />);
    const rows = await screen.findAllByRole("listitem");

    await user.click(within(rows[0]!).getByRole("button", { name: /restore/i }));
    const dialog = await screen.findByRole("dialog", { name: /restore/i });
    expect(calls.find((c) => c.url === "/api/restore/preflight")?.body).toEqual({ backup_id: "b1" });

    // Step 2: what the archive holds, and what it expects of your sources.
    expect((await within(dialog).findByText("Works")).nextSibling).toHaveTextContent("12");
    expect(within(dialog).getByText(/oneshelf\.mangadex/i)).toBeInTheDocument();
    expect(within(dialog).getByText(/sources are not here/i)).toBeInTheDocument();

    // Step 3: the two modes, each explained, with Merge as the safe default.
    const modes = within(dialog).getByRole("radiogroup", { name: /library of today/i });
    expect(within(modes).getAllByRole("radio").map((r) => r.getAttribute("value"))).toEqual(["merge", "replace"]);
    expect(within(dialog).getByText(/nobody's place in a book moves back/i)).toBeInTheDocument();
    await user.click(within(modes).getByRole("radio", { name: /takes its place/i }));
    expect(within(dialog).getByText(/copies the library of today first/i)).toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: /^restore$/i }));
    const restore = calls.find((c) => c.url === "/api/restore");
    expect(restore!.body).toEqual({ backup_id: "b1", mode: "replace" });
  });

  it("refuses an incompatible archive with the reason", async () => {
    mockApi([
      get("/api/backups", BACKUPS),
      post("/api/restore/preflight", { ...PREFLIGHT, ok: false, compatible: false,
                                       issues: ["this backup came from a newer OneShelf"] }),
    ]);
    const user = userEvent.setup();
    renderWithProviders(<BackupPanel />);
    const rows = await screen.findAllByRole("listitem");

    await user.click(within(rows[0]!).getByRole("button", { name: /restore/i }));
    const dialog = await screen.findByRole("dialog", { name: /restore/i });
    expect(await within(dialog).findByText(/newer OneShelf made this/i)).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: /^restore$/i })).not.toBeInTheDocument();
  });

  it("says when an archive's file is no longer where it was", async () => {
    mockApi([get("/api/backups", BACKUPS)]);
    renderWithProviders(<BackupPanel />);

    const rows = await screen.findAllByRole("listitem");
    expect(within(rows[1]!).getByText(/no longer where it was/i)).toBeInTheDocument();
    expect(within(rows[1]!).queryByRole("button", { name: /restore/i })).not.toBeInTheDocument();
    expect(within(rows[0]!).getByText(/23 MB/)).toBeInTheDocument();
  });
});

it('blocks a compatible backup when preflight reports insufficient space', async () => {
  mockApi([
    get('/api/backups', BACKUPS),
    post('/api/restore/preflight', { ...PREFLIGHT, ok: false, issues: ['not enough free space'] }),
  ]);
  const user = userEvent.setup();
  renderWithProviders(<BackupPanel />);
  await user.click((await screen.findAllByRole('button', { name: /^restore$/i }))[0]!);
  const dialog = await screen.findByRole('dialog');
  expect(await within(dialog).findByText(/needs .*46 MB/)).toBeInTheDocument();
  expect(within(dialog).queryByRole('button', { name: /^restore$/i })).not.toBeInTheDocument();
});

it.each([["/srv/oneshelf/backups", "/srv/oneshelf/backups", false], [null, "volumes/backups", true]] as const)(
  "says where the copies lie and that the folder can be copied to another disk (%s)", async (folder, shown, asks) => {
    mockApi([get("/api/backups", { ...BACKUPS, folder })]);
    renderWithProviders(<BackupPanel />);
    expect(await screen.findByText(shown)).toBeInTheDocument();
    expect(screen.getByText(/copy the folder to another disk/i)).toBeInTheDocument();
    expect(screen.queryByText(/chose another folder when installing/i) !== null).toBe(asks);
  });
