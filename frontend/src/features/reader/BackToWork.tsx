import { createContext, useContext } from "react";

import { LinkButton } from "@/components/Button";
import { useI18n } from "@/i18n/i18n";

/** What is being read: a manga, a book. Null while it is not known. */
export const KindOfWork = createContext<string | null>(null);

const KINDS = ["manga", "manhwa", "manhua", "comic", "book", "paper", "novel"] as const;

/**
 * The way from the reader to the page of what is read, which is called by its kind: the Arabic for "the work" is also
 * "my job".
 */
export function BackToWork({ to, primary = false, onLeave }: { to: string; primary?: boolean; onLeave?: () => void }) {
  const { t } = useI18n();
  const kind = useContext(KindOfWork);
  return <LinkButton variant={primary ? "primary" : "ghost"} to={to} onClick={onLeave}>
    {t(`reader.backTo.${KINDS.find((known) => known === kind) ?? "other"}`)}
  </LinkButton>;
}
