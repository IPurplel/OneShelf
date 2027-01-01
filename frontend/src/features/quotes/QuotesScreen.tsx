import { useState } from "react";
import { Link } from "react-router-dom";

import { api } from "@/api/client";
import { useResource } from "@/api/useApi";
import { Button, IconButton, LinkButton } from "@/components/Button";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Empty } from "@/components/Empty";
import { Select } from "@/components/Field";
import { Notice } from "@/components/Notice";
import { Skeleton } from "@/components/Skeleton";
import { toast } from "@/components/Toast";
import { BackToMe } from "@/features/me/BackToMe";
import { readerLink } from "@/features/reader/links";
import { useI18n } from "@/i18n/i18n";
import { directionFromText } from "@/lib/textDirection";
import { shareQuoteImage } from "./quoteImage";
import "@/styles/reading-fonts.css";
import "./quotes.css";

export type Quote = {
  id: string; text: string; colour: string; created_at: string; unit_id: string; unit_title: string | null;
  work_id: string; work_title: string; cover_url: string | null;
};

/**
 * Every sentence you highlighted, in every book, newest first. Each says where it came from and opens the book there;
 * it can be copied with its source, saved as a picture to share, or let go.
 */
export function QuotesScreen() {
  const { t, tn, number, date, errorText } = useI18n();
  const { data, error, reload } = useResource<{ highlights: Quote[] }>("/api/highlights");
  const [book, setBook] = useState("");
  const [leaving, setLeaving] = useState<Quote | null>(null);
  const [busy, setBusy] = useState(false);

  const quotes = data?.highlights ?? [];
  const count = (work: string) => quotes.filter((quote) => quote.work_id === work).length;
  const books = [...new Map(quotes.map((quote) => [quote.work_id, quote.work_title]))];
  // The book is gone from the list once its last quote is.
  const only = books.some(([id]) => id === book) ? book : "";

  const copy = async (quote: Quote) => {
    try {
      await navigator.clipboard.writeText(`“${quote.text}”\n— ${quote.work_title}`);
      toast.success(t("quotes.copied"));
    } catch {
      toast.error(t("quotes.copyFailed"));
    }
  };
  const remove = async (quote: Quote) => {
    setBusy(true);
    try {
      await api.delete(`/api/reader/highlights/${quote.id}`);
      toast.success(t("quotes.deleted"));
    } catch (failure) {
      toast.error(errorText(failure));
    }
    setBusy(false);
    setLeaving(null);
    reload();
  };

  return (
    <section className="screen screen--narrow">
      <BackToMe />
      <div className="paper__head">
        <h1 className="screen__title">{t("quotes.title")}</h1>
        {books.length > 1 && (
          <div className="quotes__book">
            <Select label={t("quotes.books")} hideLabel value={only} onChange={setBook}
                    options={[{ value: "", label: tn("quotes.allBooks", quotes.length) }, ...books.map(([id, title]) => ({ value: id, label: `${title} (${number(count(id))})` }))]} />
          </div>
        )}
      </div>
      {data === null && error === null && <Skeleton count={6} />}
      {error !== null && <Notice kind="problem" action={<Button onClick={reload}>{t("offline.retry")}</Button>}>{error}</Notice>}
      {data !== null && quotes.length === 0 && (
        <Empty title={t("quotes.empty.title")} action={<LinkButton variant="primary" to="/shelf">{t("history.empty.action")}</LinkButton>}>{t("quotes.empty")}</Empty>
      )}
      {quotes.filter((quote) => only === "" || quote.work_id === only).map((quote) => (
        <article key={quote.id} className="paper quote" data-colour={quote.colour}>
          <blockquote className="quote__text" dir={directionFromText(quote.text) ?? "auto"}><mark>{quote.text}</mark></blockquote>
          <div className="quote__foot">
            <p className="quote__source">
              <Link to={readerLink(quote.unit_id, quote.work_id)}><bdi>{quote.work_title}</bdi></Link>
              <span className="quote__where">{quote.unit_title && quote.unit_title !== quote.work_title && <span><bdi>{quote.unit_title}</bdi></span>}<time dateTime={quote.created_at}>{date(quote.created_at)}</time></span>
            </p>
            <IconButton icon="copy" label={t("quotes.copy")} onClick={() => void copy(quote)} />
            <IconButton icon="share" label={t("quotes.share")} onClick={() => void shareQuoteImage(quote, t("app.name")).catch(() => toast.error(t("quotes.imageFailed")))} />
            <IconButton icon="trash" label={t("quotes.delete")} onClick={() => setLeaving(quote)} />
          </div>
        </article>
      ))}
      {leaving && <ConfirmDialog danger title={t("quotes.delete.title")} body={t("quotes.delete.body")} confirmLabel={t("quotes.delete")} busy={busy}
                                 onCancel={() => setLeaving(null)} onConfirm={() => void remove(leaving)} />}
    </section>
  );
}
