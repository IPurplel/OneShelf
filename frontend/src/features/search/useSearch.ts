import { useCallback, useEffect, useRef, useState } from "react";

import { withAccount } from "@/api/account";
import { api } from "@/api/client";
import type { SearchUpdate } from "@/api/types";
import { useI18n } from "@/i18n/i18n";

export type Search = {
  update: SearchUpdate | null;
  /** The whole search broke off, or the pasted link could not be read. What had come by then stays. */
  problem: string | null;
  again: () => void;
  retrying: boolean;
  /** Which source could not even be asked again. */
  retryProblem: { source: string; message: string } | null;
  retry: (sources: readonly string[]) => Promise<void>;
};

/**
 * One search (Master §6): the library answers first and its works stay while the sources catch up; a pasted link is
 * looked at instead of searched for. Only the newest search speaks: whatever arrives for an older one is dropped.
 * `turn` changes with every time it is asked for, also with the same words.
 */
export function useSearch({ words, isLink, categories, languages, turn }: {
  words: string; isLink: boolean; categories: readonly string[]; languages: readonly string[]; turn: string;
}): Search {
  const { t, errorText } = useI18n();
  const [update, setUpdate] = useState<SearchUpdate | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [retryProblem, setRetryProblem] = useState<Search["retryProblem"]>(null);
  const [attempt, setAttempt] = useState(0);
  const generation = useRef(0);
  const stream = useRef<EventSource | null>(null);
  const keep = useRef(false);

  const close = useCallback(() => {
    stream.current?.close();
    stream.current = null;
  }, []);

  useEffect(() => {
    const mine = ++generation.current;
    const current = () => generation.current === mine;
    close();
    if (!keep.current) setUpdate(null);
    keep.current = false;
    setProblem(null);
    setRetrying(false);
    setRetryProblem(null);
    const stop = () => { generation.current++; close(); };
    if (words === "") return stop;
    if (isLink) {
      api.post<{ result: SearchUpdate["results"][number] }>("/api/resolve-url", { url: words }).then(({ result }) => {
        if (current()) setUpdate({ stage: "complete", results: [result], source_status: {}, sources_total: 1, sources_done: 1, sources_failed: 0 });
      }, (error: unknown) => { if (current()) setProblem(errorText(error)); });
      return stop;
    }
    const asked = new URLSearchParams({ q: words });
    for (const category of categories) asked.append("category", category);
    for (const language of languages) asked.append("language", language);
    const source = new EventSource(withAccount(`/api/search?${asked}`));
    stream.current = source;
    source.addEventListener("error", () => {
      if (!current() || stream.current !== source) return;
      setProblem(t("search.connectionFailed"));
      close();
      // A stream does not say why it was refused. If it is because this page belongs to another account, this does.
      void api.get("/api/profiles").catch(() => {});
    });
    for (const stage of ["local", "partial", "complete"] as const) {
      source.addEventListener(stage, (event) => {
        if (!current() || stream.current !== source) return;
        setUpdate(JSON.parse((event as MessageEvent<string>).data) as SearchUpdate);
        if (stage === "complete") close();
      });
    }
    return stop;
  // The filters are new arrays on every render; what is in them decides.
  }, [words, isLink, categories.join("\0"), languages.join("\0"), turn, attempt, close, t]);   // eslint-disable-line react-hooks/exhaustive-deps

  const retry = async (sources: readonly string[]) => {
    const mine = generation.current;
    setRetryProblem(null);
    setRetrying(true);
    // One after the other: each answer is the whole result so far.
    for (const source of sources) {
      try {
        const answer = await api.post<SearchUpdate>("/api/search/retry", { query: words, source_id: source, categories, languages });
        if (mine !== generation.current) return;
        setUpdate(answer);
      } catch (error) {
        if (mine !== generation.current) return;
        setRetryProblem({ source, message: errorText(error) });
      }
    }
    setRetrying(false);
  };
  return { update, problem, again: () => { keep.current = true; setAttempt((count) => count + 1); }, retrying, retryProblem, retry };
}
