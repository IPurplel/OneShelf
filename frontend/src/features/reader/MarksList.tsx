import { IconButton } from "@/components/Button";
import { useI18n } from "@/i18n/i18n";
import type { Locator } from "./useBookMarks";

export type Mark = { id: string; locator: Locator; words: string };

/** Places and passages that were kept: a press goes there, and each can be taken away again. */
export function MarksList({ marks, none, onGo, onRemove }: {
  marks: readonly Mark[]; none: string; onGo: (locator: Locator) => void; onRemove: (id: string) => void;
}) {
  const { t } = useI18n();
  if (marks.length === 0) return <p className="rlist__none">{none}</p>;
  return (
    <ul className="rlist">
      {marks.map((mark) => (
        <li key={mark.id} className="rlist__pair">
          <button type="button" className="rlist__row" onClick={() => onGo(mark.locator)}>
            <span className="rlist__words rlist__words--passage" dir="auto">{mark.words}</span>
          </button>
          <IconButton icon="trash" size={20} label={t("read.mark.remove", { words: mark.words })} onClick={() => onRemove(mark.id)} />
        </li>
      ))}
    </ul>
  );
}
