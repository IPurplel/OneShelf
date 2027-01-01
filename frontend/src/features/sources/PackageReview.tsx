import { useId } from "react";

import { Button } from "@/components/Button";
import { Notice } from "@/components/Notice";
import { Sheet } from "@/components/Sheet";
import { Skeleton } from "@/components/Skeleton";
import { useI18n } from "@/i18n/i18n";
import { capabilityWords } from "@/i18n/sourceLabels";
import { explain } from "./permissions";
import { mostlyIn } from "./source";

export type Package = {
  name: string;
  version: string;
  /** What it takes the place of. */
  from?: string | null;
  publisher: string | null;
  description: string | null;
  capabilities: string[];
  permissions: string[];
  /** Asked for now and not by the version that is here. */
  added?: string[];
  trust?: string;
  passed: boolean;
  cases: number;
  failures: string[];
  note?: string;
};

/** What a package may do, in words and as it is written in the package. */
export function Permissions({ permissions, added = [] }: { permissions: string[]; added?: string[] }) {
  const { t } = useI18n();
  return (
    <ul className="permissions">
      {permissions.map((permission) => (
        <li key={permission}>
          <span>{explain(permission, t)}{added.includes(permission) && <> <strong className="permissions__new">{t("package.new")}</strong></>}</span>
          <code dir="ltr">{permission}</code>
        </li>
      ))}
    </ul>
  );
}

export function TestResult({ passed, cases, failures }: { passed: boolean; cases: number; failures: string[] }) {
  const { t, tn } = useI18n();
  if (passed) return <p className="package__passed">{tn("package.passed", cases)}</p>;
  return <Notice kind="problem" title={t("package.failed")}><ul className="make__reasons">{failures.map((failure) => <li key={failure}><bdi>{failure}</bdi></li>)}</ul></Notice>;
}

/**
 * Before anything is added: what it may reach, which stands first so that nobody agrees without seeing it, whether it
 * passes its own tests, and who made it. One that fails them cannot be added at all, and what is agreed to is exactly
 * the list on the screen.
 */
export function PackageReview({ name, found, problem, busy, action, onInstall, onClose }: {
  name: string; found: Package | null; problem: string | null; busy: boolean; action: string; onInstall: () => void; onClose: () => void;
}) {
  const { t, language } = useI18n();
  const may = useId(), tests = useId();
  return (
    <Sheet title={name} onClose={onClose}
           foot={found?.passed ? <div className="dialog__actions"><Button onClick={onClose}>{t("common.cancel")}</Button><Button variant="primary" busy={busy} onClick={onInstall}>{action}</Button></div> : undefined}>
      <div className="stack">
        {problem !== null && <Notice kind="problem">{problem}</Notice>}
        {found === null && problem === null && <><p role="status">{t("package.checking")}</p><Skeleton /></>}
        {found !== null && (
          <>
            {found.note && <p>{found.note}</p>}
            <section className="package__part" aria-labelledby={may}>
              <h3 id={may}>{t("package.may")}</h3>
              <Permissions permissions={found.permissions} added={found.added} />
              <p className="panel__help">{t("package.mayNote")}</p>
            </section>
            <section className="package__part" aria-labelledby={tests}>
              <h3 id={tests}>{t("package.tests")}</h3>
              <TestResult passed={found.passed} cases={found.cases} failures={found.failures} />
            </section>
            {found.description && <p dir={mostlyIn(found.description)}>{found.description}</p>}
            <dl className="details">
              <div className="details__pair"><dt>{t("package.publisher")}</dt><dd><bdi>{found.publisher ?? t("package.noPublisher")}</bdi></dd></div>
              {found.trust && <div className="details__pair"><dt>{t("package.trust")}</dt><dd>{found.trust}</dd></div>}
              <div className="details__pair"><dt>{t("sources.version")}</dt><dd>{found.from && found.from !== found.version ? t("package.fromTo", { from: found.from, to: found.version }) : <bdi>{found.version}</bdi>}</dd></div>
              <div className="details__pair"><dt>{t("sources.capabilities")}</dt><dd>{capabilityWords(found.capabilities, t, language)}</dd></div>
            </dl>
          </>
        )}
      </div>
    </Sheet>
  );
}
