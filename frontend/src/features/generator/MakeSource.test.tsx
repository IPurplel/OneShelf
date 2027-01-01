/** Master §12, §32.14: the generator proposes, the developer reviews, and nothing installs by itself. */
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MakeSource } from "./MakeSource";
import { Toasts } from "@/components/Toast";
import { renderWithProviders } from "@/test/render";
import { mockApi, post } from "@/test/http";

const DRAFT = {
  id: "d1", state: "draft", start_url: "https://example.org", package_path: null, bundle_path: null,
  manifest: { id: "generated.example-org", name: "Example", version: "0.1.0",
              capabilities: ["search", "listing"], network: { domains: ["example.org"], cdn_domains: [] } },
  source: { id: "generated.example-org" },
  recipes: {
    search: { request: { url: "{base_url}/search?q={query}" }, response: { format: "html" },
              extract: { items: { css: "li.result" },
                         fields: { listing_key: { css: "h3 a", transforms: ["normalize_url"] },
                                   title: { css: "h3 a", required: true } } } },
  },
  tests: { cases: 2 },
  confidence: { search: "confirmed", work: "probable", catalog: "unknown", reader: "unsupported" },
  unsupported: { catalog: "unknown", reader: "unsupported" },
  notes: ["The reader page needs JavaScript."],
  fetches: ["https://example.org/search?q=test"],
  permissions: ["network:domain:example.org"],
  rejected_domains: ["tracker.example.net"],
};

const draft = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.type(screen.getByRole("textbox", { name: "Address of a page" }), "https://example.org");
  await user.type(screen.getByRole("textbox", { name: "Name for the source" }), "Example");
  await user.click(screen.getByRole("button", { name: "Look at the site" }));
  return screen.findByRole("region", { name: "Example" });
};

afterEach(() => vi.unstubAllGlobals());

describe("Adapter generator", () => {
  it("reports what it worked out and what it could not, and how sure it is", async () => {
    mockApi([post("/api/generator/drafts", DRAFT)]);
    const user = userEvent.setup();
    renderWithProviders(<><MakeSource /><Toasts /></>);
    await draft(user);

    expect(await screen.findByText("Found")).toBeInTheDocument();
    expect(screen.getByText("Probably right")).toBeInTheDocument();
    expect(screen.getByText("Not found")).toBeInTheDocument();
    expect(screen.getByText("Not possible")).toBeInTheDocument();
    expect(screen.getByText("The reader page needs JavaScript.")).toBeInTheDocument();
    expect(screen.getByText(/reach example\.org/i)).toBeInTheDocument();
    expect(screen.getByText(/tracker\.example\.net/)).toBeInTheDocument();
  });

  it("does not offer to build a source that can do nothing", async () => {
    const none = { search: "unknown", work: "unknown", catalog: "unknown", reader: "unknown" };
    mockApi([post("/api/generator/drafts", { ...DRAFT, recipes: {}, confidence: none, unsupported: none })]);
    const user = userEvent.setup();
    renderWithProviders(<MakeSource />);
    await draft(user);
    expect(screen.getByText("Nothing on this page could be read")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Build and test" })).toBeNull();
  });

  it("shows every field and the selector behind it", async () => {
    mockApi([post("/api/generator/drafts", DRAFT)]);
    const user = userEvent.setup();
    renderWithProviders(<><MakeSource /><Toasts /></>);
    await draft(user);

    await user.click(await screen.findByRole("button", { name: "How it reads the site" }));
    const inspector = await screen.findByRole("region", { name: "Search" });
    expect(within(inspector).getByText("title")).toBeInTheDocument();
    expect(within(inspector).getByText("Asks for").nextSibling).toHaveTextContent("/search?q=");
    expect(within(inspector).getAllByText("h3 a").length).toBeGreaterThan(0);
    expect(within(inspector).getByText(/normalize_url/)).toBeInTheDocument();
  });

  it("will not offer to install until the package's own tests pass", async () => {
    mockApi([post("/api/generator/drafts/d1/generate", { path: "/work/d1.osp", installed: false }),
             post("/api/generator/drafts/d1/test", { passed: true, cases: 2, failures: [] }),
             post("/api/generator/drafts", DRAFT)]);
    const user = userEvent.setup();
    renderWithProviders(<><MakeSource /><Toasts /></>);
    await draft(user);

    expect(screen.queryByRole("button", { name: "Add" })).not.toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: "Build and test" }));

    expect(await screen.findByText("2 tests passed.")).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Add" })).toBeInTheDocument();
  });

  it("installs the draft with exactly the permissions it showed", async () => {
    const calls = mockApi([              post("/api/generator/drafts/d1/generate", { path: "/work/d1.osp", installed: false }),
                           post("/api/generator/drafts/d1/test", { passed: true, cases: 2, failures: [] }),
                           post("/api/generator/drafts/d1/install", { plugin_id: "generated.example-org",
                                                                      version: "0.1.0", state: "active" }),
                           post("/api/generator/drafts", DRAFT)]);
    const user = userEvent.setup();
    renderWithProviders(<><MakeSource /><Toasts /></>);
    await draft(user);
    await user.click(await screen.findByRole("button", { name: "Build and test" }));
    await user.click(await screen.findByRole("button", { name: "Add" }));

    expect(await screen.findByText("Example was added.")).toBeInTheDocument();
    const install = calls.find((c) => c.url === "/api/generator/drafts/d1/install");
    expect(install?.body).toEqual({ approved_permissions: ["network:domain:example.org"] });
  });

  it("prepares a submission bundle without sending it anywhere", async () => {
    mockApi([post("/api/generator/drafts/d1/submission", { path: "/work/d1-submission.zip", published: false }),
             post("/api/generator/drafts", DRAFT)]);
    const user = userEvent.setup();
    renderWithProviders(<><MakeSource /><Toasts /></>);
    await draft(user);

    await user.click(await screen.findByRole("button", { name: "Package, notes and passing it on" }));
    expect(screen.getByText("generated.example-org")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Prepare the file" }));
    expect(await screen.findByText("/work/d1-submission.zip")).toBeInTheDocument();
    expect(screen.getByText(/nothing was sent anywhere/i)).toBeInTheDocument();
  });
});
