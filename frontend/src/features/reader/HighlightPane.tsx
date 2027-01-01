import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";

import { Button } from "@/components/Button";
import { Notice } from "@/components/Notice";
import { Sheet } from "@/components/Sheet";
import { useI18n } from "@/i18n/i18n";

export type Selected = { text: string; start: number; end: number };

/**
 * Keeping a quote (Master §26.22, §27, ledger K3).
 *
 * The chapter or page is rendered for reading inside an isolated frame, and OneShelf deliberately cannot
 * reach inside it — that isolation is the point. So a quote is taken here instead, from the plain
 * text OneShelf itself extracted: text nodes only, never the document's own markup, in the app's own
 * document. A press on a sentence keeps it; any other words are selected and kept with the button, which is
 * at the foot, away from the menu a phone puts at a selection. What is kept is the passage and where it was.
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
  const sentences = useMemo(() => sentencesOf(text), [text]);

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

  // The press that takes a selection away, or makes one, is not a press on the sentence under it.
  const selecting = useRef(false);
  const keepSentence = (event: MouseEvent | KeyboardEvent) => {
    const at = (event.target as Element).closest<HTMLElement>("[data-sentence]")?.dataset.sentence;
    if (at !== undefined) onKeep(sentences[Number(at)]!);
  };
  const onPress = (event: MouseEvent) => {
    if (selecting.current || selectedIn(passage.current) !== null) return;
    keepSentence(event);
  };
  const onKey = (event: KeyboardEvent) => {
    const here = event.target as HTMLElement;
    if (event.key === "Enter" || event.key === " ") { event.preventDefault(); keepSentence(event); return; }
    const to = { ArrowDown: here.nextElementSibling, ArrowUp: here.previousElementSibling,
                 Home: passage.current?.firstElementChild, End: passage.current?.lastElementChild }[event.key];
    if (!(to instanceof HTMLElement)) return;
    event.preventDefault();
    // One stop for Tab in the whole chapter, and the arrows from sentence to sentence.
    here.tabIndex = -1;
    to.tabIndex = 0;
    to.focus();
  };

  return (
    <Sheet title={t("book.highlight")} onClose={onClose}
           foot={<Button variant="primary" wide onClick={keep}>{t("book.keepHighlight")}</Button>}>
      <p className="choices__note">{t("book.highlightHelp")}</p>
      {problem !== null && <Notice kind="problem" title={problem} />}
      {chosen !== null && <p className="book__keeping">{t("book.keeping", { text: chosen.text })}</p>}
      <p className="book__passage" dir={direction ?? "auto"} ref={passage} onMouseUp={read} onKeyUp={read} onKeyDown={onKey}
         onPointerDown={() => { selecting.current = selectedIn(passage.current) !== null; }} onClick={onPress}>
        {sentences.map((sentence, index) => [
          text.slice(sentences[index - 1]?.end ?? 0, sentence.start),
          <span key={index} className="book__sentence" role="button" tabIndex={index === 0 ? 0 : -1} data-sentence={index}>{sentence.text}</span>,
        ])}
      </p>
    </Sheet>
  );
}

/** The sentences of a text and where each stands in it; the space between them belongs to none. */
export function sentencesOf(text: string): Selected[] {
  const found: Selected[] = [];
  for (const { segment, index } of new Intl.Segmenter(undefined, { granularity: "sentence" }).segment(text)) {
    const words = segment.trim();
    if (words === "") continue;
    const start = index + segment.indexOf(words);
    found.push({ text: words, start, end: start + words.length });
  }
  return found;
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
