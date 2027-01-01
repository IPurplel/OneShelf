import { screen } from "@testing-library/react";
import { expect, it } from "vitest";

import { plainName } from "@/lib/sourceName";
import { renderWithProviders } from "@/test/render";
import { WorkCard } from "./WorkCard";

it("says nothing about a language that the source does not tell", () => {
  renderWithProviders(<>
    <WorkCard work={{ work_id: "a", title: "Silent", content_type: null, availability: { und: 1 } }} />
    <WorkCard work={{ work_id: "b", title: "Typed", content_type: "manga", availability: { und: 1, ar: 1 } }} />
  </>);
  const line = (name: string) => screen.getByRole("link", { name }).closest("article")!.querySelector(".workcard__line")!.textContent;
  expect(line("Silent")).toBe("");
  expect(line("Typed")).toBe("Manga in Arabic");
});

it("names a source without the kind and languages its package writes behind it", () => {
  expect(plainName("3asq (Al-Aasheq) · Manga · AR")).toBe("3asq (Al-Aasheq)");
  expect(plainName("MangaDex · Manga · Multi")).toBe("MangaDex");
  expect(plainName("Gutenberg")).toBe("Gutenberg");
});
