import { useEffect } from "react";
import { useLocation, useNavigate } from "react-router-dom";

import { SearchField } from "@/components/Field";
import { useI18n } from "@/i18n/i18n";
import { setTyped, useTyped } from "./typed";

/** Explore's address for these words; filters chosen there stay while it is open. */
export function exploreFor(words: string, here: { pathname: string; search: string }): string {
  const next = new URLSearchParams();
  if (words.trim() !== "") next.set("q", words.trim());
  if (here.pathname === "/discover") {
    const now = new URLSearchParams(here.search);
    for (const kind of ["category", "language"]) for (const value of now.getAll(kind)) next.append(kind, value);
  }
  return next.size > 0 ? `/discover?${next}` : "/discover";
}

/** The one search field: in the top bar of a desk, and at the top of Explore on a phone. */
export function SearchBox({ large = false }: { large?: boolean }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const here = useLocation();
  const exploring = here.pathname === "/discover";
  const asked = exploring ? new URLSearchParams(here.search).get("q") ?? "" : "";
  const typed = useTyped();
  // It says what the page shows, also after Back; away from Explore it waits empty for the next thing.
  useEffect(() => setTyped(asked), [asked, here.pathname]);
  return (
    <form role="search" className={large ? undefined : "topbar__search"} onSubmit={(event) => {
      event.preventDefault();
      if (typed.trim() !== "" || exploring) navigate(exploreFor(typed, here));
    }}>
      <SearchField large={large} label={t("nav.searchField")} {...(large && { placeholder: t("search.placeholder") })} value={typed} answersSlash
                   autoFocus={large && (here.state as { search?: boolean } | null)?.search === true}
                   onChange={(next) => {
                     setTyped(next);
                     // An emptied field asks for nothing: what the sources have is there again.
                     if (next === "" && asked !== "") navigate(exploreFor("", here));
                   }} />
    </form>
  );
}
