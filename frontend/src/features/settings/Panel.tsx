import { type ReactNode, useId } from "react";

import { Button } from "@/components/Button";
import { Notice } from "@/components/Notice";
import { Skeleton } from "@/components/Skeleton";
import { useI18n } from "@/i18n/i18n";
import "./settings.css";

/** One subject of a settings page: its name, one line where the name is not enough, and what can be set. */
export function Panel({ title, help, children, id }: { title: string; help?: string; children?: ReactNode; id?: string }) {
  const heading = useId();
  return (
    <section className="paper panel" aria-labelledby={heading} id={id}>
      <div className="panel__words"><h2 id={heading}>{title}</h2>{help && <p className="panel__help">{help}</p>}</div>
      {children}
    </section>
  );
}

/** What stands in a panel until the library has answered, or when it did not. `height`: of what comes, so that nothing below jumps. */
export function Waiting({ error, retry, height }: { error: string | null; retry: () => void; height?: number }) {
  const { t } = useI18n();
  return error === null ? <div style={{ minBlockSize: height }}><Skeleton /></div> : <Notice kind="problem" action={<Button onClick={retry}>{t("offline.retry")}</Button>}>{error}</Notice>;
}
