import { useState } from "react";

import { useAccounts } from "@/app/accounts";
import { ApiError, api } from "@/api/client";
import type { Track } from "@/api/types";
import { Button } from "@/components/Button";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Notice } from "@/components/Notice";
import { useI18n } from "@/i18n/i18n";
import { languageName } from "@/i18n/language";
import { archivedTrack, type CatalogAttempt, sourceLabel } from "./tracks";

type ReadingLanguages = { source_id: string; listing_key: string; title: string; content_type: string | null; languages: string[] };

/** Where the chapters come from and in which language. Nothing is changed by itself: a person chooses. */
export function Sources({ tracks, selected, workId, attempt, onChoose, onRefresh, onChanged }: {
  tracks: readonly Track[]; selected: string | null; workId: string; attempt: CatalogAttempt | null;
  onChoose: (trackId: string | null) => void; onRefresh: (track: Track) => Promise<void>; onChanged: () => void;
}) {
  const { t, tn, language, errorText } = useI18n();
  const { account } = useAccounts();
  const [working, setWorking] = useState<"languages" | "opening" | "split" | null>(null);
  const [found, setFound] = useState<{ trackId: string; value: ReadingLanguages } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [parting, setParting] = useState<Track | null>(null);

  const attemptTo = async (what: NonNullable<typeof working>, run: () => Promise<void>) => {
    setWorking(what);
    setProblem(null);
    try { await run(); } catch (error) { setProblem(error instanceof ApiError ? errorText(error) : t("work.track.openFailed")); } finally { setWorking(null); }
  };
  const findLanguages = (track: Track) => attemptTo("languages", async () => {
    setFound({ trackId: track.id, value: await api.get<ReadingLanguages>(`/api/tracks/${track.id}/languages`) });
  });
  const openLanguage = (choice: string, listing: ReadingLanguages) => attemptTo("opening", async () => {
    const opened = await api.post<{ work_id: string; track_id: string; catalog: string }>("/api/listings/open", {
      source_id: listing.source_id, listing_key: listing.listing_key, title: listing.title, content_type: listing.content_type, language: choice,
    });
    if (opened.work_id !== workId) throw new Error("Unexpected work");
    if (opened.catalog === "empty") { setProblem(t("work.track.noReadableChapters")); return; }
    if (opened.catalog !== "refreshed" && opened.catalog !== "present") { setProblem(t("work.track.openFailed")); return; }
    setFound(null);
    if (opened.track_id === selected) onChanged();
    else onChoose(opened.track_id);
  });
  const split = (track: Track) => attemptTo("split", async () => {
    setParting(null);
    await api.post("/api/mappings/split", { listing_id: track.listing_id });
    if (track.id === selected) onChoose(null);
    onChanged();
  });

  const where = (track: Track) => {
    const spoken = languageName(track.language, language);
    return track.kind === "local" ? t("work.track.local", { language: spoken }) : t("work.track.from", { language: spoken, source: sourceLabel(track) });
  };
  // Two editions from one source differ only by what the source calls them.
  const edition = (track: Track) => tracks.filter((each) => each.source_id === track.source_id && each.language === track.language).length > 1
    ? [track.listing_title, track.listing_key && `(${track.listing_key})`].filter(Boolean).join(" ") || null : null;

  return (
    <div className="sources">
      {problem !== null && <Notice kind="problem"><p>{problem}</p></Notice>}
      <ul className="sources__list">
        {tracks.map((track) => {
          const here = track.id === selected, name = where(track), which = edition(track);
          const live = track.kind === "source" && !archivedTrack(track);
          const choices = found?.trackId === track.id ? found.value : null;
          return (
            <li key={track.id} className={here ? "source source--current" : "source"} aria-current={here || undefined}>
              <div className="source__words">
                <p className="source__name">{name}</p>
                {which !== null && <p className="source__more" dir="auto">{which}</p>}
                <p className="source__more">
                  {archivedTrack(track) ? t("work.track.archived") : tn("work.chapters.count", track.unit_count)}
                </p>
                {here && attempt?.status === "empty" && <p className="source__more" role="status">{t("work.catalog.empty", { language: languageName(track.language, language) })}</p>}
              </div>
              {here ? <p className="source__here">{t("work.track.current")}</p>
                : <Button aria-label={t("work.track.useNamed", { source: which === null ? name : `${name}, ${which}` })} onClick={() => onChoose(track.id)}>{t("work.track.use")}</Button>}
              {here && live && (
                <div className="source__actions">
                  <Button busy={attempt?.trackId === track.id && attempt.status === "checking"} onClick={() => void onRefresh(track)}>{t("work.track.refresh")}</Button>
                  <Button busy={working === "languages"} disabled={working === "opening"} onClick={() => void findLanguages(track)}>{t("work.track.findLanguages")}</Button>
                </div>
              )}
              {choices !== null && (
                <div className="source__choices" role="status">
                  {choices.languages.length === 0 ? <p>{t("work.track.noLanguages")}</p> : <>
                    <p>{t("work.track.availableLanguages")}</p>
                    <div className="source__actions">
                      {choices.languages.map((choice) => <Button key={choice} disabled={working === "opening"} onClick={() => void openLanguage(choice, choices)}>{languageName(choice, language)}</Button>)}
                    </div>
                  </>}
                </div>
              )}
              {account.is_manager && live && track.listing_id != null && tracks.length > 1 && (
                <Button variant="ghost" className="source__split" busy={working === "split"} onClick={() => setParting(track)}>{t("work.split.open")}</Button>
              )}
            </li>
          );
        })}
      </ul>
      {parting !== null && <ConfirmDialog title={t("work.split.title")} body={t("work.split.body", { source: where(parting) })} confirmLabel={t("work.split.confirm")}
                                          onCancel={() => setParting(null)} onConfirm={() => void split(parting)} />}
    </div>
  );
}
