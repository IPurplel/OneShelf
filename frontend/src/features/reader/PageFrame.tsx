import { memo } from "react";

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
  const here = loaded || held !== undefined;
  const size = held !== undefined && held.width > 0 ? { width: held.width, height: held.height } : {};
  return (
    <div data-page={index} data-page-slot={slot} data-loaded={here ? "true" : "false"}
         /* §26.24: the page keeps its place while it loads, so nothing under it moves. */
         className={`reader__frame${here ? "" : " reader__page--skeleton"}`}
         style={strip && !(here && held !== undefined) ? { minBlockSize: `${height}px` } : undefined}>
      <img className="reader__page" src={src} {...size}
           alt={t("reader.page", { index: label ?? index })}
           decoding={held !== undefined ? "sync" : "async"}
           loading={strip && !opening ? "lazy" : "eager"}
           fetchPriority={strip && !opening ? "auto" : "high"}
           onLoad={(event) => onShown(index, event.currentTarget)}
           onError={() => onBroken(index)} />
    </div>
  );
});
