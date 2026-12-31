import { memo, useLayoutEffect, useRef } from "react";

import { useI18n } from "@/i18n/i18n";
import type { HeldPage } from "./pageImage";

/** One page and the place it keeps. Memoised: turning a page or scrolling re-renders the pages it concerns only. */
export const PageFrame = memo(function PageFrame({ index, label, slot, src, held, loaded, strip, opening, height, onShown, onBroken }: {
  index: number; label: string | null; slot: number; src: string | undefined;
  /** The page is in this browser, decoded: it is painted together with its frame. */
  held: HeldPage | undefined;
  loaded: boolean; strip: boolean;
  /** The page the chapter opens on: asked for before the others, and not only once it is laid out. */
  opening: boolean;
  /** The height kept free until the page is here. */
  height: number;
  onShown: (index: number, image: HTMLImageElement) => void; onBroken: (index: number) => void;
}) {
  const { t } = useI18n();
  // A page already asked for by its own address stays that request: when a copy of it arrives by another way
  // meanwhile, changing the address would start the picture over.
  const address = useRef(src);
  const asking = address.current !== undefined && !address.current.startsWith("blob:");
  if (!(asking && (src === undefined || src.startsWith("blob:")))) address.current = src;
  // Taking the picture off the page does not take back its request, which would go on holding a place in the queue
  // in front of the source. Taking its address away does. (An effect that runs again gives the address back.)
  const picture = useRef<HTMLImageElement>(null);
  useLayoutEffect(() => {
    const element = picture.current;
    if (element === null) return;
    if (address.current !== undefined && !element.hasAttribute("src")) element.src = address.current;
    return () => { if (!element.complete) element.removeAttribute("src"); };
  }, []);
  const copy = address.current === held?.url ? held : undefined;
  const here = loaded || copy !== undefined;
  const size = copy !== undefined && copy.width > 0 ? { width: copy.width, height: copy.height } : {};
  return (
    <div data-page={index} data-page-slot={slot} data-loaded={here ? "true" : "false"}
         /* §26.24: the page keeps its place while it loads, so nothing under it moves. */
         className={`reader__frame${here ? "" : " reader__page--skeleton reader__waiting"}`}
         style={strip && copy === undefined ? { minBlockSize: `${height}px` } : undefined}>
      {opening && !here && <span className="reader__waitingNote" aria-hidden="true">{t("reader.opening")}</span>}
      <img ref={picture} className="reader__page" src={address.current} {...size}
           alt={t("reader.page", { index: label ?? index })}
           decoding={copy !== undefined ? "sync" : "async"}
           loading={strip && !opening ? "lazy" : "eager"}
           fetchPriority={strip && !opening ? "auto" : "high"}
           onLoad={(event) => onShown(index, event.currentTarget)}
           onError={() => onBroken(index)} />
    </div>
  );
});
