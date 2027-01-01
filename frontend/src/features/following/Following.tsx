import { useState } from "react";
import { Link } from "react-router-dom";

import { api } from "@/api/client";
import type { Resource } from "@/api/useApi";
import { Button, LinkButton } from "@/components/Button";
import { Empty } from "@/components/Empty";
import { Notice } from "@/components/Notice";
import { toast } from "@/components/Toast";
import { workLink } from "@/features/reader/links";
import { languageName } from "@/i18n/language";
import { useI18n } from "@/i18n/i18n";
import { useSince } from "@/lib/since";
import { plainName } from "@/lib/sourceName";
import { type Follow, isTroubled } from "./follows";
import "./following.css";

const ALL = "all";
const keyOf = (follow: Follow) => `${follow.work_id}:${follow.language}`;

/**
 * Under the new chapters: everything you follow (Master §20, §32.10), what does not answer first, each with a way to
 * look again now. Checking never downloads anything (INV-09).
 */
export function Following({ resource: { data, error, loading, reload }, onDone }: { resource: Resource<{ follows: Follow[] }>; onDone: () => void }) {
  const { t, tn, language, errorText } = useI18n();
  const since = useSince();
  const [busy, setBusy] = useState<string | null>(null);

  if (error !== null) {
    return <Notice kind="problem" title={t("follow.failed")} action={<Button onClick={reload}>{t("reader.retry")}</Button>}>{error === "offline" ? t("state.offline") : error}</Notice>;
  }
  if (data === null) return <div className="skeleton is-loading" role="status"><span className="visually-hidden">{t("state.loading")}</span></div>;
  const follows = data.follows ?? [];
  if (follows.length === 0) {
    return <Empty title={t("follow.empty")} action={<LinkButton variant="primary" to="/discover">{t("follow.findWorks")}</LinkButton>}>{t("follow.empty.body")}</Empty>;
  }

  const check = async (what: string, call: () => Promise<{ new_units?: unknown[] } | null>) => {
    setBusy(what);
    try {
      const answer = await call();
      // Of one work the answer says what came; of all of them the shelf itself does.
      const came = answer?.new_units?.length ?? 0;
      toast.success(what === ALL ? t("follow.checkedAll") : came > 0 ? tn("follow.checked", came) : t("follow.checkedNone"));
      onDone();
    } catch (failure) {
      toast.error(errorText(failure));
    } finally {
      setBusy(null);
    }
  };
  const row = (follow: Follow) => {
    const spoken = languageName(follow.language, language);
    return (
      <li key={keyOf(follow)} className="follows__row">
        <div className="follows__text">
          <Link className="follows__work" to={workLink(follow.work_id, follow.track_id)}><bdi>{follow.work_title}</bdi></Link>
          <p className="follows__from">{t("follow.from", { source: `\u2068${follow.source_name ? plainName(follow.source_name) : follow.source_id}\u2069`, language: spoken })}</p>
          <p className="follows__when">
            {isTroubled(follow) ? t(`follow.state.${follow.state}` as "follow.state.degraded")
              : follow.state === "checking" ? t("follow.state.checking")
              : follow.last_successful_at === null ? t("follow.notAnsweredYet")
              : t("follow.lastAnswered", { when: lower(since(follow.last_successful_at)) })}
          </p>
        </div>
        <Button busy={busy === keyOf(follow)} disabled={busy !== null || loading}
                aria-label={t("follow.checkOne", { title: follow.work_title, language: spoken })}
                onClick={() => void check(keyOf(follow), () => api.post(`/api/follows/${follow.work_id}/check?${new URLSearchParams({ language: follow.language })}`))}>
          {t("follow.check")}
        </Button>
      </li>
    );
  };
  /** Said in the middle of a sentence. */
  const lower = (words: string) => words.charAt(0).toLocaleLowerCase(language) + words.slice(1);
  const troubled = follows.filter(isTroubled), quiet = follows.filter((follow) => !isTroubled(follow));
  return (
    <div className="follows">
      <header className="follows__head">
        <h2>{tn("follow.all", new Set(follows.map((follow) => follow.work_id)).size)}</h2>
        <Button busy={busy === ALL} disabled={busy !== null || loading} onClick={() => void check(ALL, () => api.post("/api/follows/check-all"))}>{t("follow.checkAll")}</Button>
      </header>
      {troubled.length > 0 && (
        <section aria-labelledby="follows-troubled">
          <h3 id="follows-troubled">{t("follow.attention")}</h3>
          <ul className="follows__rows" role="list">{troubled.map(row)}</ul>
        </section>
      )}
      {quiet.length > 0 && (
        <section aria-labelledby="follows-quiet">
          <h3 id="follows-quiet">{t("follow.current")}</h3>
          <ul className="follows__rows" role="list">{quiet.map(row)}</ul>
        </section>
      )}
    </div>
  );
}
