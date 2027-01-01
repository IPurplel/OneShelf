import { Button, LinkButton } from "@/components/Button";
import { Notice } from "@/components/Notice";
import { Sheet } from "@/components/Sheet";
import { Skeleton } from "@/components/Skeleton";
import { useResource } from "@/api/useApi";
import type { Track } from "@/api/types";
import { sourceLabel } from "@/features/work/tracks";
import { useI18n } from "@/i18n/i18n";
import { languageName } from "@/i18n/language";
import { workLink } from "./links";

export type Alternative = {
  track_id: string;
  source_id: string;
  language: string;
  kind: "source" | "local";
  availability: string;
  unit_id: string | null;
  unit_title: string | null;
  confident: boolean;
  reason: "no_match" | "ambiguous" | null;
};

type Alternatives = {
  unit_id: string;
  track_id: string;
  source_id: string;
  language: string;
  alternatives: Alternative[];
};

/**
 * Changing source from inside the reader (Master §26.16, INV-25).
 *
 * Switching is manual, the alternatives are same-language only, and the layouts are never claimed to
 * agree. Where the other source's copy of this unit was found confidently, it can be opened at its
 * start or at an *approximate* position, which is what it says, because OneShelf does not map pages
 * across sources. Where it was not found, this says so and offers that source's own list: the one
 * thing it will not do is guess.
 */
export function SourceSwitch({ unitId, tracks, onStart, onApproximate, onClose, workId }: {
  unitId: string;
  tracks: readonly Track[];
  onStart: (alternative: Alternative) => void;
  onApproximate: (alternative: Alternative) => void;
  onClose: () => void;
  workId: string;
}) {
  const { t, language } = useI18n();
  const { data: offer, error, reload } = useResource<Alternatives>(`/api/reader/units/${unitId}/alternatives`);
  const nameOf = (alternative: Alternative) => {
    const track = tracks.find((each) => each.id === alternative.track_id);
    return track === undefined ? alternative.source_id : sourceLabel(track);
  };
  return (
    <Sheet title={t("reader.changeSource")} onClose={onClose}>
      {error !== null && <Notice kind="problem" title={t("read.failed")} action={<Button onClick={reload}>{t("reader.retry")}</Button>}>
        <p>{error === "offline" ? t("state.offline") : error}</p>
      </Notice>}
      {offer === null && error === null && <Skeleton />}
      {offer?.alternatives.length === 0 && <p className="rlist__none">{t("reader.changeSource.none")}</p>}
      {offer !== null && offer.alternatives.length > 0 && <>
        <p className="choices__note">{t("read.source.warning")}</p>
        <ul className="others">
          {offer.alternatives.map((alternative) => {
            const source = nameOf(alternative);
            return (
              <li key={alternative.track_id} className="other">
                <h3 className="other__name"><bdi>{source}</bdi></h3>
                {alternative.confident ? <>
                  <p className="other__more">{t("read.source.found", { language: languageName(alternative.language, language), unit: alternative.unit_title ?? "" })}</p>
                  <div className="other__ways">
                    <Button onClick={() => onStart(alternative)}>{t("reader.changeSource.startUnit")}</Button>
                    <Button onClick={() => onApproximate(alternative)}>{t("read.source.near")}</Button>
                  </div>
                </> : <>
                  <p className="other__more">
                    {t(alternative.reason === "ambiguous" ? "reader.changeSource.ambiguous" : "reader.changeSource.notFound", { source })}
                  </p>
                  {/* No equivalent unit, so the honest offer is the track itself (§26.16). */}
                  <LinkButton to={workLink(workId, alternative.track_id)}>{t("reader.changeSource.openTrack", { source })}</LinkButton>
                </>}
              </li>
            );
          })}
        </ul>
      </>}
    </Sheet>
  );
}
