import { useId, useState } from "react";

import { Button } from "@/components/Button";
import { Icon } from "@/components/Icon";
import { useI18n } from "@/i18n/i18n";
import type { StringKey } from "@/i18n/strings";
import { isolate } from "@/lib/format";

/** Why a source gave nothing, by the engine's category: a site that refuses is not a site that is down. */
const REASONS: Record<string, StringKey> = {
  transport: "search.reason.transport", timeout: "search.reason.timeout", server_error: "search.reason.server",
  access_refused: "search.reason.refused", rate_limit: "search.reason.rate", auth_failure: "search.reason.auth",
};
/** More names than this are a number. */
const NAMED = 2;

/** After the results: which sources did not answer, why if somebody wants to know, and one way to ask them again. */
export function SilentSources({ silent, nameOf, retrying, onRetry }: {
  silent: readonly { id: string; category?: string }[]; nameOf: (source: string) => string; retrying: boolean; onRetry: () => void;
}) {
  const { t, tn, language } = useI18n();
  const [open, setOpen] = useState(false);
  const id = useId();
  const list = (names: string[]) => new Intl.ListFormat(language).format(names.map(isolate));
  // One line per reason, however many sources share it.
  const reasons = new Map<StringKey, string[]>();
  for (const { id: source, category } of silent) {
    const reason = REASONS[category ?? ""] ?? "search.reason.changed";
    reasons.set(reason, [...reasons.get(reason) ?? [], nameOf(source)]);
  }
  return (
    <div className="silent">
      <p className="silent__line"><Icon name="info" size={20} />
        {silent.length <= NAMED ? t("search.silent", { sources: list(silent.map(({ id: source }) => nameOf(source))) }) : tn("search.failed", silent.length)}</p>
      <div className="silent__actions">
        <Button variant="ghost" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>{t("search.details")}</Button>
        <Button variant="ghost" busy={retrying} onClick={onRetry}>{t("reader.retry")}</Button>
      </div>
      <ul id={id} className="silent__reasons" hidden={!open}>
        {[...reasons].map(([reason, names]) => <li key={reason}>{t(reason, { source: list(names) })}</li>)}
      </ul>
    </div>
  );
}
