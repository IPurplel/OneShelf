import { useCallback, useEffect, useRef, useState } from "react";

import { Button } from "@/components/Button";
import { Notice } from "@/components/Notice";
import { Sheet } from "@/components/Sheet";
import { useI18n } from "@/i18n/i18n";

export type Selected = { text: string; start: number; end: number };

/**
 * Capturing a highlight (Master §26.22, §27, ledger K3).
 *
 * The chapter or page is rendered for reading inside an isolated frame, and OneShelf deliberately cannot
 * reach inside it — that isolation is the point. So a highlight is taken here instead, from the plain
 * text OneShelf itself extracted: text nodes only, never the document's own markup, in the app's own
 * document where a selection can be read. What is kept is the passage and where it was.
 *
 * The selection is remembered as it is made, because pressing a button can clear it.
 */
export function HighlightPane({ text, direction, onKeep, onClose }: {
  text: string;
  direction?: "ltr" | "rtl";
  onKeep: (selection: Selected) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const passage = useRef<HTMLParagraphElement | null>(null);
  const [chosen, setChosen] = useState<Selected | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const read = useCallback(() => {
    const selected = selectedIn(passage.current);
    if (selected === null) return;
    setChosen(selected);
    setProblem(null);
  }, []);

  useEffect(() => {
    document.addEventListener("selectionchange", read);
    return () => document.removeEventListener("selectionchange", read);
  }, [read]);

  const keep = () => {
    const selection = selectedIn(passage.current) ?? chosen;
    if (selection === null) {
      setProblem(t("book.selectFirst"));
      return;
    }
    onKeep(selection);
  };

  return (
    <Sheet title={t("book.highlight")} onClose={onClose}
           foot={<Button variant="primary" wide onClick={keep}>{t("book.keepHighlight")}</Button>}>
      <p className="choices__note">{t("book.highlightHelp")}</p>
      {problem !== null && <Notice kind="problem" title={problem} />}
      {chosen !== null && <p className="book__keeping">{t("book.keeping", { text: chosen.text })}</p>}
      <p className="book__passage" dir={direction ?? "auto"} ref={passage} onMouseUp={read} onKeyUp={read}>{text}</p>
    </Sheet>
  );
}

/** The passage selected inside, and where in the text it is. */
function selectedIn(container: HTMLElement | null): Selected | null {
  const selection = window.getSelection();
  if (selection === null || container === null || selection.rangeCount === 0 || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  if (!container.contains(range.commonAncestorContainer)) return null;
  const text = range.toString();
  if (text.trim() === "") return null;
  const before = range.cloneRange();
  before.selectNodeContents(container);
  before.setEnd(range.startContainer, range.startOffset);
  const start = before.toString().length;
  return { text, start, end: start + text.length };
}
