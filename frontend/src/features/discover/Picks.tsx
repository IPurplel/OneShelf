import { useRef, useState } from "react";

import { api } from "@/api/client";
import type { ShelfEntry } from "@/api/types";
import { Button } from "@/components/Button";
import { Notice } from "@/components/Notice";
import { Toggle, Toggles } from "@/components/Toggle";
import { WorkCard } from "@/components/WorkCard";
import { WorkGrid } from "@/components/WorkGrid";
import { ResultCard } from "@/features/search/ResultCard";
import { useI18n } from "@/i18n/i18n";
import { isolate } from "@/lib/format";
import { plainName } from "@/lib/sourceName";
import type { DiscoverItem, Feed } from "./SourceBrowser";

type Mood = "continue" | "short" | "light" | "fresh";
/** Something from the sources that is not on the shelf yet, or a mood, which picks from the shelf. */
type Kind = "sources" | Mood;
const MOODS: readonly Mood[] = ["continue", "short", "light", "fresh"];
type SourcePick = { item: DiscoverItem | null; reason: { source_id: string; source_name: string; kind: Feed } | null };
type ShelfPick = { item: ShelfEntry | null; reason: { kind: Mood; remaining?: number; content_type?: string } | null; more?: boolean };
type Pick = { kind: "sources"; found: SourcePick } | { kind: Mood; found: ShelfPick };

/**
 * For who cannot decide: one press gives one work, with what made it the pick (chapters left, a comic, not started).
 * The works already shown are passed along, so another one is never a repeat.
 */
export function Picks({ sources }: { sources: boolean }) {
  const { t, errorText } = useI18n();
  const [kind, setKind] = useState<Kind | null>(null);
  const [pick, setPick] = useState<Pick | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const shown = useRef<string[]>([]);
  const turn = useRef(0);

  const draw = async (next: Kind) => {
    const mine = ++turn.current;
    if (next !== kind) { shown.current = []; setPick(null); }
    setKind(next);
    setBusy(true);
    setProblem(null);
    try {
      const answer: Pick = next === "sources" ? { kind: next, found: await api.get<SourcePick>("/api/discover/random", { from: "sources" }) }
        : { kind: next, found: await api.get<ShelfPick>("/api/discover/random", {
            from: "library", mood: next, exclude: shown.current.length > 0 ? shown.current.join(",") : undefined }) };
      if (mine !== turn.current) return;
      if (answer.kind !== "sources" && answer.found.item) shown.current.push(answer.found.item.work_id);
      setPick(answer);
    } catch (error) {
      if (mine === turn.current) setProblem(errorText(error));
    } finally {
      if (mine === turn.current) setBusy(false);
    }
  };
  const last = pick !== null && pick.kind !== "sources" && pick.found.item !== null && pick.found.more === false;
  return (
    <section className="suggest" aria-labelledby="picks-title" aria-busy={busy || undefined}>
      <h2 id="picks-title">{t("discover.pick.title")}</h2>
      <Toggles line label={t("discover.pick.title")}>
        <Toggle icon="discover" on={kind === "sources"} disabled={!sources} onClick={() => void draw("sources")}>{t("discover.surprise")}</Toggle>
        {MOODS.map((mood) => <Toggle key={mood} on={kind === mood} onClick={() => void draw(mood)}>{t(`discover.mood.${mood}`)}</Toggle>)}
      </Toggles>
      {problem !== null && <Notice kind="problem" action={<Button onClick={() => void draw(kind!)}>{t("reader.retry")}</Button>}>{problem}</Notice>}
      <div aria-live="polite">
        {pick !== null && problem === null && (
          <div className="suggest__one">
            <p className="suggest__why"><Why pick={pick} /></p>
            {pick.found.item !== null && (
              <WorkGrid view="list" label={t("discover.pick.title")}>
                {pick.kind === "sources" ? <ResultCard key="one" result={pick.found.item} /> : <WorkCard key="one" work={{ ...pick.found.item, fraction: pick.found.item.read_fraction }} />}
              </WorkGrid>
            )}
            {last ? <p className="suggest__why">{t("discover.noMore")}</p>
              : pick.found.item !== null && <Button busy={busy} onClick={() => void draw(pick.kind)}>{t("discover.another")}</Button>}
          </div>
        )}
      </div>
    </section>
  );
}

function Why({ pick }: { pick: Pick }) {
  const { t } = useI18n();
  if (pick.kind === "sources") {
    const { item, reason } = pick.found;
    return item === null || reason === null ? t("discover.none.sources") : t("discover.reason.sources", { source: isolate(plainName(reason.source_name)), list: t(`discover.feed.${reason.kind}`) });
  }
  const { item, reason } = pick.found;
  if (item === null) return t(pick.kind === "fresh" ? "discover.none.library" : `discover.none.${pick.kind}`);
  if (reason?.kind === "continue" || reason?.kind === "short") {
    return reason.remaining === undefined ? t(reason.kind === "continue" ? "discover.reason.started" : "discover.reason.shortOne")
      : t(`discover.reason.${reason.kind}`, { remaining: reason.remaining });
  }
  return t(reason?.kind === "light" ? "discover.reason.light" : "discover.reason.library");
}
