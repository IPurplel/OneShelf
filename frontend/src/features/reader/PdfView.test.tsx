/** Master §26.22: a PDF is navigated, searched through its own text layer, bookmarked and highlighted. */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type ComponentProps, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BookReader } from "./BookReader";
import { useBookMarks } from "./useBookMarks";
import { PdfView } from "./PdfView";
import { renderWithProviders } from "@/test/render";

/** The only book of its work. */
const ONLY = { title: "A Quiet Book", chapter: null, previous: null, next: null };

const PAGES = [
  "Chapter One. The quiet begins here.",
  "Chapter Two. Rain on the window, and a long wait.",
];

const scales: number[] = [];
const pdfFailures = vi.hoisted(() => ({ renderOnce: false }));

vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: { workerSrc: "" },
  getDocument: () => ({
    promise: Promise.resolve({
      numPages: PAGES.length,
      getPage: (number: number) => Promise.resolve({
        getViewport: ({ scale }: { scale: number }) => {
          scales.push(scale);
          return { width: 100 * scale, height: 140 * scale };
        },
        render: () => ({ cancel: () => undefined, promise: pdfFailures.renderOnce
          ? (pdfFailures.renderOnce = false, Promise.reject(new Error("PDF page could not render")))
          : Promise.resolve() }),
        getTextContent: () => Promise.resolve({
          items: PAGES[number - 1]!.split(" ").map((word) => ({ str: word, hasEOL: true })),
        }),
      }),
    }),
  }),
}));

type Call = { url: string; method: string; body: unknown };

function stubMarks(progress?: Record<string, unknown>, failures?: { bookmarks?: boolean }): Call[] {
  const calls: Call[] = [];
  const marks: { bookmarks: unknown[]; highlights: unknown[] } = { bookmarks: [], highlights: [] };
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const method = (init?.method ?? "GET").toUpperCase();
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ url, method, body });
    const json = (payload: unknown) => new Response(JSON.stringify(payload), {
      status: 200, headers: { "Content-Type": "application/json" },
    });
    if (url.endsWith("/file")) {
      return new Response(new Uint8Array([37, 80, 68, 70]) as BodyInit,
                          { status: 200, headers: { "Content-Type": "application/pdf" } });
    }
    if (url.endsWith("/marks")) return json(marks);
    if (url.endsWith("/bookmarks") && method === "POST") {
      if (failures?.bookmarks) return new Response(JSON.stringify({ error: { message: "Marks unavailable" } }),
        { status: 503, headers: { "Content-Type": "application/json" } });
      const made = { id: "b1", locator: body.locator, label: body.label, created_at: "2026-09-18T10:00:00+00:00" };
      marks.bookmarks.push(made);
      return json(made);
    }
    if (url.endsWith("/highlights") && method === "POST") {
      const made = { id: "h1", locator: body.locator, text: body.text, colour: "yellow",
                     created_at: "2026-09-18T10:00:00+00:00" };
      marks.highlights.push(made);
      return json(made);
    }
    return json(progress ?? { read_state: "unread", fraction: 0, locator: null, revision: 0 });
  }));
  return calls;
}

function selectWithin(element: HTMLElement, start: number, end: number) {
  const range = document.createRange();
  const walk = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  for (let before = 0; walk.nextNode(); before += walk.currentNode.nodeValue!.length) {
    const length = walk.currentNode.nodeValue!.length;
    if (start >= before && start < before + length) range.setStart(walk.currentNode, start - before);
    if (end > before && end <= before + length) range.setEnd(walk.currentNode, end - before);
  }
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
}

const BYTES = new ArrayBuffer(8);
const nothing = () => {};
/** With the marks of its book, as the Book Reader gives them. */
function Document(props: Partial<ComponentProps<typeof PdfView>>) {
  const marks = useBookMarks("u9");
  return <PdfView book={{ ...ONLY, unitId: "u9", workId: "w1" }} marks={marks} data={BYTES} onProgress={nothing} onLeave={nothing} {...props} />;
}
const view = () => <Document />;

afterEach(() => { scales.length = 0; pdfFailures.renderOnce = false; vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("Book Reader (PDF)", () => {
  it("retries a failed PDF file request without losing its Work link", async () => {
    stubMarks();
    const original = globalThis.fetch;
    let fail = true;
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("/file?format=pdf") && fail) {
        return Promise.resolve(Response.json({ error: { message: "PDF unavailable" } }, { status: 503 }));
      }
      return original(input, init);
    }));
    const user = userEvent.setup();
    renderWithProviders(<BookReader {...ONLY} unitId="u9" format="pdf" workId="w1" trackId="t1" />);
    expect(await screen.findByRole("alert")).toHaveTextContent("PDF unavailable");
    expect(screen.getByRole("link", { name: /back to its page/i })).toHaveAttribute("href", "/works/w1?track=t1");
    fail = false;
    await user.click(screen.getByRole("button", { name: /try again/i }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/1 of 2/i));
  });
  it("reports a PDF render failure and retries the page", async () => {
    stubMarks();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({} as CanvasRenderingContext2D);
    pdfFailures.renderOnce = true;
    const user = userEvent.setup();
    renderWithProviders(view());
    expect(await screen.findByRole("alert")).toHaveTextContent("PDF page could not render");
    await user.click(screen.getByRole("button", { name: /try again/i }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/1 of 2/i));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
  it("moves through the pages it actually has", async () => {
    stubMarks();
    const user = userEvent.setup();
    renderWithProviders(view());

    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/1 of 2/i));
    await user.click(screen.getByRole("button", { name: /next page/i }));
    expect(screen.getByRole("status")).toHaveTextContent(/2 of 2/i);
    await user.click(screen.getByRole("button", { name: /next page/i }));
    expect(screen.getByRole("status")).toHaveTextContent(/2 of 2/i);      // never past the end
  });

  it("searches the document's own text layer and goes to the page that matches", async () => {
    stubMarks();
    const user = userEvent.setup();
    renderWithProviders(view());
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/1 of 2/i));

    await user.click(screen.getByRole("button", { name: /search/i }));
    const panel = await screen.findByRole("dialog", { name: /search/i });
    expect(within(panel).getByRole("searchbox")).toHaveFocus();
    await user.keyboard("rain");
    const hit = await within(panel).findByRole("button", { name: /page 2/i });
    await user.click(hit);

    expect(screen.getByRole("status")).toHaveTextContent(/2 of 2/i);
  });

  it("keeps a bookmark and a highlight for the page being read", async () => {
    const calls = stubMarks();
    const user = userEvent.setup();
    renderWithProviders(view());
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/1 of 2/i));

    await user.click(screen.getByRole("button", { name: /bookmark this place/i }));
    expect(calls.find((c) => c.url.endsWith("/bookmarks") && c.method === "POST")?.body)
      .toMatchObject({ locator: { page: 1 }, label: "Page 1", operation_id: expect.any(String) });

    await user.click(screen.getByRole("button", { name: /^quote$/i }));
    const panel = await screen.findByRole("dialog", { name: /^quote$/i });
    const passage = (await within(panel).findByText(/the quiet begins/i)).closest("p")!;
    const start = passage.textContent!.indexOf("quiet");
    selectWithin(passage, start, start + "quiet".length);
    await user.click(within(panel).getByRole("button", { name: /keep this quote/i }));

    expect(calls.find((c) => c.url.endsWith("/highlights") && c.method === "POST")?.body)
      .toMatchObject({ text: "quiet", locator: { page: 1, start } });
  });

  it("reports a failed PDF bookmark and retries the same page", async () => {
    const failures = { bookmarks: true };
    const calls = stubMarks(undefined, failures);
    const user = userEvent.setup();
    renderWithProviders(view());
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/1 of 2/i));
    await user.click(screen.getByRole("button", { name: /bookmark this place/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/could not save.*marks unavailable/i);
    failures.bookmarks = false;
    await user.click(screen.getByRole("button", { name: /retry saving mark/i }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    const attempts = calls.filter(call => call.url.endsWith("/bookmarks") && call.method === "POST");
    expect(attempts).toHaveLength(2);
    expect(attempts[0]?.body).toMatchObject({ locator: { page: 1 }, label: "Page 1" });
    expect(attempts[1]?.body).toEqual(attempts[0]?.body);
  });

  it("says when a document has no text to search", async () => {
    stubMarks();
    const user = userEvent.setup();
    renderWithProviders(view());
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/1 of 2/i));

    await user.click(screen.getByRole("button", { name: /search/i }));
    const panel = await screen.findByRole("dialog", { name: /search/i });
    await user.type(within(panel).getByRole("searchbox"), "zzzz");
    expect(await within(panel).findByText(/nothing in this document matches/i)).toBeInTheDocument();
  });

  it("opens the document at the page it is given", async () => {
    stubMarks();
    renderWithProviders(
      <Document storedPage={2}
               onProgress={() => {}} onLeave={() => {}} />);

    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/2 of 2/i));
  });

  it("goes to a newer place from the library, unless a page was turned here", async () => {
    const user = userEvent.setup();
    stubMarks();
    function Told() {
      const [page, setPage] = useState(1);
      return <><button onClick={() => setPage((now) => 3 - now)}>told</button><Document storedPage={page} /></>;
    }
    renderWithProviders(<Told />);
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/1 of 2/i));
    await user.click(screen.getByRole("button", { name: "told" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/2 of 2/i));
    fireEvent.keyDown(document.body, { key: "ArrowLeft" });
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/1 of 2/i));
    await user.click(screen.getByRole("button", { name: "told" }));
    await user.click(screen.getByRole("button", { name: "told" }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByRole("status")).toHaveTextContent(/1 of 2/i);      // turned by hand: it stays
  });

  it("writes no page before it is known where the document was left", async () => {
    const calls = stubMarks();
    const answers = globalThis.fetch;
    let tell!: () => void;
    const known = new Promise<void>((resolve) => { tell = resolve; });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!String(input).endsWith("/progress") || init?.method === "POST") return answers(input, init);
      await known;
      return new Response(JSON.stringify({ read_state: "partial", fraction: 1, locator: { page: 2 }, revision: 3 }), { status: 200 });
    }));
    renderWithProviders(<BookReader {...ONLY} unitId="u9" format="pdf" workId="w1" />);
    await waitFor(() => expect(calls.some(({ url }) => url.includes("/file"))).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(scales).toEqual([]);                                // nothing was drawn, so nothing counts as read
    tell();
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/2 of 2/i));
  });

  it("is given the page the library holds, through the Book Reader that renders it", async () => {
    stubMarks({ read_state: "partial", fraction: 0.5, locator: { page: 2 }, revision: 3 });
    renderWithProviders(<BookReader {...ONLY} unitId="u9" format="pdf" workId="w1" />);

    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/2 of 2/i));
  });

  // §26.22b: a PDF is read at a size the reader chooses.
  it("zooms in, out and back to the fit", async () => {
    stubMarks();
    const user = userEvent.setup();
    renderWithProviders(view());
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/1 of 2/i));
    const atFit = scales.at(-1)!;

    await user.click(screen.getByRole("button", { name: /zoom in/i }));
    await waitFor(() => expect(scales.at(-1)!).toBeGreaterThan(atFit));

    await user.click(screen.getByRole("button", { name: /zoom out/i }));
    await waitFor(() => expect(scales.at(-1)!).toBeCloseTo(atFit, 5));

    await user.click(screen.getByRole("button", { name: /zoom in/i }));
    await user.click(screen.getByRole("button", { name: /reading settings/i }));
    await user.click(await screen.findByRole("button", { name: /reset the zoom/i }));
    await waitFor(() => expect(scales.at(-1)!).toBeCloseTo(atFit, 5));
  });

  it("fits the whole page when asked, and remembers the choice", async () => {
    stubMarks();
    const user = userEvent.setup();
    const first = renderWithProviders(view());
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/1 of 2/i));

    await user.click(screen.getByRole("button", { name: /reading settings/i }));
    await user.click(await screen.findByRole("radio", { name: /whole page/i }));
    await waitFor(() => expect(scales.at(-1)!).toBeGreaterThan(0));
    const fitted = scales.at(-1)!;
    first.unmount();

    stubMarks();
    scales.length = 0;
    renderWithProviders(view());
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/1 of 2/i));
    expect(scales.at(-1)!).toBeCloseTo(fitted, 5);
  });

  it("lets the keyboard reach the page area, which scrolls once it is zoomed", async () => {
    // Zooming makes the pane scrollable, and a scrollable region has to be reachable without a mouse
    // (WCAG 2.1.1) — the same defect the sequential reader had (I-06, now I-13 here).
    stubMarks();
    renderWithProviders(view());
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/1 of 2/i));

    const pane = screen.getByRole("img", { name: /book content/i }).closest(".book__pdf") as HTMLElement;
    expect(pane).toHaveAttribute("tabindex", "0");
    expect(pane).toHaveAccessibleName();
  });

  /** A pane of a given size, and every canvas drawn on for real enough to be laid on it. */
  function measured(width: number, height: number) {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(width);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(height);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({} as CanvasRenderingContext2D);
  }
  const drawn = () => document.querySelector<HTMLCanvasElement>(".book__sheet canvas");

  it("draws a page as sharp as the screen, at the width of the screen", async () => {
    measured(300, 600);
    vi.stubGlobal("devicePixelRatio", 2);
    stubMarks();
    renderWithProviders(view());
    await waitFor(() => expect(drawn()?.style.width).toBe("300px"));
    expect(drawn()!.width).toBe(600);
  });

  it("makes the page on the screen larger when zoomed, not only its drawing", async () => {
    measured(300, 600);
    stubMarks();
    const user = userEvent.setup();
    renderWithProviders(view());
    await waitFor(() => expect(drawn()?.style.width).toBe("300px"));
    await user.click(screen.getByRole("button", { name: /zoom in/i }));
    await waitFor(() => expect(drawn()?.style.width).toBe("375px"));
  });

  it("does not spread a page over the whole of a wide screen", async () => {
    measured(1900, 900);
    stubMarks();
    renderWithProviders(view());
    await waitFor(() => expect(drawn()?.style.width).toBe("1100px"));
  });

  it("turns the page from the sides of the screen, and puts the bars away from the middle", async () => {
    measured(300, 600);
    stubMarks();
    renderWithProviders(view());
    await waitFor(() => expect(drawn()).not.toBeNull());
    const pane = screen.getByRole("group", { name: /the document/i });
    Object.defineProperty(pane, "getBoundingClientRect", { value: () => ({ left: 0, top: 0, width: 300, height: 600 }) });
    fireEvent.click(pane, { clientX: 280 });
    expect(screen.getByRole("status")).toHaveTextContent(/2 of 2/i);
    fireEvent.click(pane, { clientX: 150 });
    expect(screen.getByRole("toolbar", { name: /reading controls/i })).toHaveAttribute("inert");
    fireEvent.click(pane, { clientX: 150 });
    expect(screen.getByRole("toolbar", { name: /reading controls/i })).not.toHaveAttribute("inert");
  });
});
