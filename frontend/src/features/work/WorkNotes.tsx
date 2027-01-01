import { useEffect, useRef, useState } from "react";

import { api } from "@/api/client";
import { useResource } from "@/api/useApi";
import { Button } from "@/components/Button";
import { Field } from "@/components/Field";
import { toast } from "@/components/Toast";
import { useI18n } from "@/i18n/i18n";

type NotesData = { work_id: string; rating: number | null; note: string | null };

/** What someone thinks of a work: a mark out of ten and a note, for nobody else. */
export function WorkNotes({ workId }: { workId: string }) {
  const { t, number, errorText } = useI18n();
  const { data, error, reload } = useResource<NotesData>(`/api/works/${workId}/notes`);
  const [note, setNote] = useState("");
  const [rating, setRating] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const loaded = useRef<string | null>(null);

  useEffect(() => {
    // Once for a work: an answer that comes later never writes over what is being typed.
    if (data === null || loaded.current === workId) return;
    loaded.current = workId;
    setNote(data.note ?? "");
    setRating(data.rating);
  }, [data, workId]);

  if (error !== null) return <p className="work__quiet">{error}</p>;
  const save = async () => {
    setSaving(true);
    try {
      const words = note.trim();
      await (words === "" && rating === null ? api.delete(`/api/works/${workId}/notes`)
        : api.put(`/api/works/${workId}/notes`, { rating, note: words || null }));
      reload();
      toast.success(t("work.notes.saved"));
    } catch (problem) {
      toast.error(errorText(problem));
    } finally {
      setSaving(false);
    }
  };
  const changed = data !== null && (note.trim() !== (data.note ?? "") || rating !== data.rating);
  return (
    <div className="worknotes">
      <fieldset className="rating">
        <legend>{t("rating.title")}</legend>
        <div className="rating__marks">
          {Array.from({ length: 10 }, (_, at) => at + 1).map((mark) => (
            <label key={mark} className="rating__mark">
              <input type="radio" name="rating" value={mark} checked={rating === mark} disabled={data === null}
                     onChange={() => setRating(mark)} onClick={() => { if (rating === mark) setRating(null); }} />
              <span>{number(mark)}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <Field label={t("work.notes.note")}>
        {(wiring) => <textarea {...wiring} className="field field--area" dir="auto" rows={4} placeholder={t("notes.placeholder")} value={note}
                               disabled={data === null} onChange={(event) => setNote(event.target.value)} />}
      </Field>
      <Button busy={saving} disabled={!changed} onClick={() => void save()}>{t("notes.save")}</Button>
    </div>
  );
}
