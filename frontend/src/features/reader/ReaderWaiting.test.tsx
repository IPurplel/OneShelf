import { act, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { connection } from "@/api/connection";
import { renderWithProviders } from "@/test/render";
import { KindOfWork } from "./BackToWork";
import { Failed } from "./ReaderWaiting";

afterEach(() => { act(() => connection.answered()); vi.unstubAllGlobals(); });

it("opens by itself what failed without a connection, and says that it was the connection", async () => {
  const retry = vi.fn();
  renderWithProviders(<Failed message="offline" retry={retry} back="/works/w" />);
  vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))));
  await act(async () => { connection.failed(); });
  expect(screen.getByRole("alert")).toHaveTextContent(/no connection to oneshelf/i);
  expect(retry).not.toHaveBeenCalled();
  act(() => connection.answered());
  expect(retry).toHaveBeenCalledOnce();
});

it.each([
  ["en", "manga", "Back to the manga"], ["ar", "manga", "العودة إلى صفحة المانجا"],
  ["ar", "book", "العودة إلى صفحة الكتاب"], ["ar", "unknown", "العودة إلى صفحة التفاصيل"],
] as const)("calls the way back in %s by what a %s is", (language, kind, name) => {
  renderWithProviders(<KindOfWork.Provider value={kind}><Failed message="no" retry={() => undefined} back="/works/w" /></KindOfWork.Provider>, { language });
  expect(screen.getByRole("link", { name })).toHaveAttribute("href", "/works/w");
});
