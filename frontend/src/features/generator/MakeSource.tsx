import { useState } from "react";
import { useNavigate } from "react-router-dom";

import { api } from "@/api/client";
import { Button } from "@/components/Button";
import { TextField } from "@/components/Field";
import { Notice } from "@/components/Notice";
import { toast } from "@/components/Toast";
import { Advanced } from "@/features/settings/Advanced";
import { Panel } from "@/features/settings/Panel";
import { Permissions, TestResult } from "@/features/sources/PackageReview";
import { useI18n } from "@/i18n/i18n";
import { capabilityLabel } from "@/i18n/sourceLabels";
import type { StringKey } from "@/i18n/strings";
import "./generator.css";

type FieldSpec = { css?: string; json?: string; transforms?: unknown[]; template?: string };
type Recipe = { request?: { url?: string }; extract?: { items?: { css?: string }; fields?: Record<string, FieldSpec> } };
type Draft = {
  id: string; start_url: string; manifest: { id: string; name: string; version: string };
  recipes: Record<string, Recipe>; confidence: Record<string, string>;
  notes: string[]; permissions: string[]; rejected_domains: string[];
};
type Tested = { passed: boolean; cases: number; failures: string[] };

const SURE: Record<string, StringKey> = { confirmed: "make.sure", probable: "make.likely", unsupported: "make.cannot", unknown: "make.missing" };
const steps = (transforms: unknown[] = []) => transforms.map((step) => typeof step === "string" ? step : JSON.stringify(step)).join(", ");

/**
 * A source made from a site somebody can already read. What was found is a proposal: how sure each part is, what it may
 * reach and every selector can be read, and it cannot be added before its own tests have passed.
 */
export function MakeSource() {
  const { t, errorText } = useI18n();
  const navigate = useNavigate();
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [built, setBuilt] = useState<string | null>(null);
  const [tested, setTested] = useState<Tested | null>(null);
  const [bundle, setBundle] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [doing, setDoing] = useState<"look" | "test" | "add" | "bundle" | null>(null);

  const attempt = async (what: NonNullable<typeof doing>, work: () => Promise<void>) => {
    if (doing !== null) return;
    setProblem(null);
    setDoing(what);
    try { await work(); } catch (failure) { setProblem(errorText(failure)); }
    setDoing(null);
  };
  const look = () => attempt("look", async () => {
    setDraft(null);
    setDraft(await api.post<Draft>("/api/generator/drafts", { url: url.trim(), name: name.trim() }));
    setBuilt(null);
    setTested(null);
    setBundle(null);
  });
  const test = (id: string) => attempt("test", async () => {
    setBuilt((await api.post<{ path: string }>(`/api/generator/drafts/${id}/generate`)).path);
    setTested(await api.post<Tested>(`/api/generator/drafts/${id}/test`));
  });
  const add = ({ id, permissions, manifest }: Draft) => attempt("add", async () => {
    await api.post(`/api/generator/drafts/${id}/install`, { approved_permissions: permissions });
    toast.success(t("package.added", { name: manifest.name }), { label: t("sources.show"), onSelect: () => navigate("/sources") });
    setDraft(null);
    setUrl("");
    setName("");
  });
  const prepare = (id: string) => attempt("bundle", async () => setBundle((await api.post<{ path: string }>(`/api/generator/drafts/${id}/submission`)).path));
  const useless = draft !== null && Object.keys(draft.recipes).length === 0;
  const trouble = problem !== null && <Notice kind="problem">{problem}</Notice>;

  return (
    <>
      <Panel title={t("make.title")} help={t("make.help")}>
        <form className="stack" onSubmit={(event) => { event.preventDefault(); void look(); }}>
          <TextField label={t("make.url")} inputMode="url" autoCapitalize="none" spellCheck={false} dir="ltr" maxLength={2048} value={url} onChange={setUrl} hint={t("make.url.hint")} />
          <TextField label={t("make.name")} maxLength={80} value={name} onChange={setName} />
          <div className="panel__actions"><Button type="submit" variant={draft ? "quiet" : "primary"} busy={doing === "look"} disabled={!url.trim() || !name.trim()}>{t("make.look")}</Button></div>
        </form>
        {doing === "look" && <p role="status">{t("make.looking")}</p>}
        {draft === null && trouble}
      </Panel>

      {draft !== null && (
        <Panel title={draft.manifest.name} help={t("make.found")}>
          <ul className="make__parts">
            {Object.entries(draft.confidence).map(([part, sure]) => (
              <li key={part}><span>{capabilityLabel(part, t)}</span><span data-sure={sure}>{t(SURE[sure] ?? "make.missing")}</span></li>
            ))}
          </ul>
          {draft.notes.length > 0 && <ul className="make__reasons">{draft.notes.map((note) => <li key={note}><bdi>{note}</bdi></li>)}</ul>}
          {useless ? <Notice kind="problem" title={t("make.nothing")}>{t("make.nothing.next")}</Notice> : <>
          <section className="package__part" aria-labelledby="make-may">
            <h3 id="make-may">{t("package.may")}</h3>
            <Permissions permissions={draft.permissions} />
            {draft.rejected_domains.length > 0 && <p className="panel__help">{t("make.rejected", { domains: draft.rejected_domains.join(", ") })}</p>}
          </section>
          {tested !== null && <TestResult {...tested} />}
          {trouble}
          <div className="panel__actions">
            {tested?.passed ? <Button variant="primary" busy={doing === "add"} onClick={() => void add(draft)}>{t("package.add")}</Button>
              : <Button variant="primary" busy={doing === "test"} onClick={() => void test(draft.id)}>{t(tested ? "make.testAgain" : "make.test")}</Button>}
          </div>
          <div>
            <Advanced label={t("make.recipes")}>
              {Object.entries(draft.recipes).map(([part, recipe]) => (
                <section key={part} className="make__recipe" aria-label={capabilityLabel(part, t)}>
                  <h4>{capabilityLabel(part, t)}</h4>
                  <dl className="details">
                    <div className="details__pair"><dt>{t("make.request")}</dt><dd><code dir="ltr">{recipe.request?.url ?? "—"}</code></dd></div>
                    <div className="details__pair"><dt>{t("make.items")}</dt><dd><code dir="ltr">{recipe.extract?.items?.css ?? "—"}</code></dd></div>
                    {Object.entries(recipe.extract?.fields ?? {}).map(([field, spec]) => (
                      <div key={field} className="details__pair"><dt><code dir="ltr">{field}</code></dt>
                        <dd><code dir="ltr">{spec.css ?? spec.json ?? spec.template ?? "—"}</code>{spec.transforms?.length ? <> <code dir="ltr" className="make__steps">{steps(spec.transforms)}</code></> : null}</dd></div>
                    ))}
                  </dl>
                </section>
              ))}
            </Advanced>
            <Advanced label={t("make.more")}>
              <dl className="details">
                <div className="details__pair"><dt>{t("sources.id")}</dt><dd><code dir="ltr">{draft.manifest.id}</code></dd></div>
                <div className="details__pair"><dt>{t("sources.version")}</dt><dd><bdi>{draft.manifest.version}</bdi></dd></div>
                <div className="details__pair"><dt>{t("make.lookedAt")}</dt><dd><bdi dir="ltr">{draft.start_url}</bdi></dd></div>
                {built && <div className="details__pair"><dt>{t("make.written")}</dt><dd><code dir="ltr">{built}</code></dd></div>}
              </dl>
              <p>{t("make.bundle.help")}</p>
              {bundle && <Notice kind="success"><code dir="ltr">{bundle}</code> {t("make.bundle.kept")}</Notice>}
              <div className="panel__actions"><Button busy={doing === "bundle"} onClick={() => void prepare(draft.id)}>{t("make.bundle")}</Button></div>
            </Advanced>
          </div>
          </>}
        </Panel>
      )}
    </>
  );
}
