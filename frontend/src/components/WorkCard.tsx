import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";

import { languageName } from "@/i18n/language";
import { useI18n } from "@/i18n/i18n";
import { CoverPlaceholder } from "@/components/CoverPlaceholder";
import { useCoverSlot } from "@/components/coverSlots";
import { Icon } from "@/components/Icon";
import { typeLabel } from "@/lib/contentType";
import { coverSizes } from "@/lib/cover";
import { bytes } from "@/lib/format";

export type CardWork = {
  work_id: string | null;
  title: string;
  cover_url?: string | null;
  content_type?: string | null;
  fraction?: number | null;
  availability?: Record<string, number>;
  /** How many different sources offer it. `availability` counts listings per language, not sources. */
  source_count?: number;
  /** It has files on this device, so it opens without a source. */
  downloaded?: boolean;
  /** How much those files take, when it is worth saying. */
  downloadedSize?: number;
};

// A crowded card says which languages, not every one of them: the rest are counted.
const SHOWN_LANGUAGES = 3;
// The widest a card's cover is drawn (`--shelf-card-width` on My Shelf); it only chooses which size to fetch.
const CARD_COVER_WIDTH = 190;

/**
 * Taking an image off the page does not stop its request: only an image without an address does. Without this the
 * server would go on asking the source for covers nobody can see, ahead of the ones on the screen.
 */
const abandonable = (image: HTMLImageElement | null) => () => {
  if (image && !image.complete) {
    image.removeAttribute("srcset");
    image.removeAttribute("src");
  }
};

/**
 * One logical Work, in three sizes (Master §32.6, and the approved reference).
 *
 * The cover stays dominant and stands on the shelf; below the front edge come the title, the kind of work,
 * and — when there is progress — a slim olive bar with its percentage. Availability stays concise: a
 * language and a source count, never every internal state.
 */
export function WorkCard({ work, size = "standard", onOpen, busy = false, problem, status }: {
  work: CardWork;
  size?: "compact" | "standard" | "detailed";
  /** For a result with no Work yet: the card is a button that opens it (see ResultCard). */
  onOpen?: () => void;
  busy?: boolean;
  problem?: string | null;
  /** What just happened to it (a download queued from Search, say), said politely. */
  status?: string | null;
}) {
  const { t, language, tn } = useI18n();
  // A cover that fails to load becomes the placeholder; the card itself never becomes unusable (INV-28).
  const [failed, setFailed] = useState<string | null>(null);
  const coverRef = useRef<HTMLSpanElement>(null);
  const [loaded, setLoaded] = useState<string | null>(null);
  const [nearViewport, setNearViewport] = useState(false);
  const showCover = work.cover_url && failed !== work.cover_url;
  const settled = !showCover || loaded === work.cover_url;
  // Native lazy loading fetches well beyond the viewport. A crowded Search can otherwise start many
  // cover requests at once, all competing for the same source's limited request slots. A card scrolled past
  // before its cover came gives its turn up, and asks again if it comes back: the browser does not load a lazy
  // image that far away, so three of them would hold every slot and no other cover would ever load.
  useEffect(() => {
    if (settled) return;
    const node = coverRef.current;
    if (!node || typeof IntersectionObserver === "undefined") {
      setNearViewport(true);
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      setNearViewport(entries[entries.length - 1]!.isIntersecting);
    }, { rootMargin: "240px 0px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [settled, work.cover_url]);
  // At most a few covers load at once, so they never take every connection the person's taps need.
  const slot = useCoverSlot(!settled && nearViewport ? work.cover_url! : null, coverRef);
  const languages = Object.entries(work.availability ?? {});
  const sources = work.source_count ?? languages.reduce((total, [, count]) => total + count, 0);
  const shownLanguages = languages.slice(0, SHOWN_LANGUAGES).map(([code]) => languageName(code, language));
  const moreLanguages = languages.length - shownLanguages.length;
  const href = work.work_id ? `/works/${work.work_id}` : undefined;
  const percent = work.fraction === null || work.fraction === undefined ? null : Math.round(work.fraction * 100);
  const kind = work.content_type ? typeLabel(work.content_type, t) : "";

  const cover = (
    <span className="workcard__cover" ref={coverRef}>
      <span className="workcard__pages" aria-hidden="true" />
      <span className="workcard__face">
        <CoverPlaceholder title={work.title} className="workcard__blank" />
        {showCover && (slot.granted || loaded === work.cover_url) &&
          <img ref={abandonable} {...coverSizes(work.cover_url!, CARD_COVER_WIDTH)} src={work.cover_url!} alt="" loading="lazy" decoding="async"
               onError={() => { slot.release(); setFailed(work.cover_url ?? null); }}
               // A lazy-loading placeholder (a 1×1 pixel) is not a cover: show the designed placeholder.
               onLoad={(event) => {
                 slot.release();
                 if (event.currentTarget.naturalWidth <= 1) setFailed(work.cover_url ?? null);
                 else setLoaded(work.cover_url ?? null);
               }} />}
      </span>
    </span>
  );

  const caption = (
    <span className="workcard__caption">
      <span className="workcard__title" dir="auto">{work.title}</span>
      {size !== "compact" && (kind || languages.length > 0 || sources > 0) && (
        <span className="workcard__meta">
          {kind && <span className="workcard__kind">{kind}</span>}
          {languages.length > 0 && (
            <span title={moreLanguages > 0 ? languages.map(([code]) => languageName(code, language)).join(" · ") : undefined}>
              {shownLanguages.join(" · ")}{moreLanguages > 0 && ` · ${t("work.moreLanguages", { count: moreLanguages })}`}
            </span>
          )}
          {sources > 0 && <span>{tn("work.sources", sources)}</span>}
        </span>
      )}
      {work.downloaded && size !== "compact" && (
        <span className="workcard__saved">
          <Icon name="downloads" size={13} />{t("work.card.downloaded")}
          {work.downloadedSize ? <> · <bdi>{bytes(work.downloadedSize)}</bdi></> : null}
        </span>
      )}
      {problem && <span className="notice notice--problem resultcard__problem" role="alert">{problem}</span>}
      {status && <span className="resultcard__status" role="status">{status}</span>}
      {percent !== null && (
        <span className="workcard__progress">
          <span className="workcard__track"><span style={{ inlineSize: `${percent}%` }} /></span>
          <span className="workcard__percent">{`${percent}%`}</span>
        </span>
      )}
    </span>
  );

  if (href) return <Link to={href} className={`workcard workcard--${size}`}>{cover}{caption}</Link>;
  if (onOpen) {
    return (
      <button type="button" className={`workcard workcard--${size} workcard--open`} onClick={onOpen}
              aria-busy={busy || undefined} disabled={busy}>{cover}{caption}</button>
    );
  }
  return <span className={`workcard workcard--${size}`}>{cover}{caption}</span>;
}
