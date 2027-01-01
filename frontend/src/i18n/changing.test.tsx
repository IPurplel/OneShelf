/** Changing the language fetches its words first, and stays with the old ones when they cannot be had. */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";

import { Toasts } from "@/components/Toast";
import { I18nProvider, useI18n } from "./i18n";
import { loadWords } from "./strings";

vi.mock("./strings", async (original) => {
  const real = await original<typeof import("./strings")>();
  return { ...real, loadWords: vi.fn(real.loadWords) };
});

function Page() {
  const { t, toggleLanguage } = useI18n();
  return <button type="button" onClick={toggleLanguage}>{t("nav.home")}</button>;
}
const show = () => render(<I18nProvider language="en"><Page /><Toasts /></I18nProvider>);
beforeEach(() => { vi.mocked(loadWords).mockClear(); });

it("changes when the words are here, not before", async () => {
  let arrive = () => {};
  vi.mocked(loadWords).mockImplementationOnce(() => new Promise<void>((done) => { arrive = done; }));
  show();
  await userEvent.click(screen.getByRole("button", { name: "Home" }));
  expect(screen.getByRole("button", { name: "Home" })).toBeInTheDocument();
  expect(document.documentElement.lang).toBe("en");
  arrive();
  expect(await screen.findByRole("button", { name: "الرئيسية" })).toBeInTheDocument();
  expect(document.documentElement).toMatchObject({ lang: "ar", dir: "rtl" });
  expect(window.localStorage.getItem("oneshelf.language")).toBe("ar");
});

it("stays as it is and says so when they cannot be fetched, and can be asked again", async () => {
  vi.mocked(loadWords).mockRejectedValueOnce(new TypeError("Failed to fetch"));
  show();
  await userEvent.click(screen.getByRole("button", { name: "Home" }));
  await waitFor(() => expect(document.body).toHaveTextContent(/not responding/i));
  expect(window.localStorage.getItem("oneshelf.language")).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Home" }));
  expect(await screen.findByRole("button", { name: "الرئيسية" })).toBeInTheDocument();
});
