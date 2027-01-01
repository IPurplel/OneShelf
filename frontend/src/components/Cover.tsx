import { useEffect, useRef, useState } from "react";

import { coverSizes } from "@/lib/cover";
import { CoverPlaceholder } from "./CoverPlaceholder";
import { useCoverSlot } from "./coverSlots";

/**
 * Taking an image off the page does not stop its request: only an image without an address does. Without this the
 * server would go on asking the source for covers nobody can see, ahead of the ones on the screen.
 */
const abandonable = (image: HTMLImageElement | null) => () => {
  // Asked a moment later, when it has really left: in development React lets go of every element once and takes it back.
  queueMicrotask(() => {
    if (image && !image.complete && !image.isConnected) {
      image.removeAttribute("srcset");
      image.removeAttribute("src");
    }
  });
};

/** Covers that have been shown: the browser keeps them, so a card that comes back has its cover at once. */
const shown = new Set<string>();

/**
 * The picture of a work at 2:3, which keeps its room from the first moment: plain while it is on its way, the title on
 * a book when there is none or it fails (the card itself never becomes unusable, INV-28).
 * `width` is the widest it is drawn, in CSS pixels; it only chooses which size to fetch.
 */
export function Cover({ url, title, width = 190 }: { url?: string | null; title: string; width?: number }) {
  const box = useRef<HTMLSpanElement>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<string | null>(() => (url && shown.has(url) ? url : null));
  const [nearViewport, setNearViewport] = useState(false);
  const showCover = url && failed !== url;
  const settled = !showCover || loaded === url;
  // Native lazy loading fetches well beyond the viewport. A crowded Search can otherwise start many
  // cover requests at once, all competing for the same source's limited request slots. A card scrolled past
  // before its cover came gives its turn up, and asks again if it comes back: the browser does not load a lazy
  // image that far away, so three of them would hold every slot and no other cover would ever load.
  useEffect(() => {
    if (settled) return;
    const node = box.current;
    if (!node || typeof IntersectionObserver === "undefined") {
      setNearViewport(true);
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      setNearViewport(entries[entries.length - 1]!.isIntersecting);
    }, { rootMargin: "240px 0px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [settled, url]);
  // At most a few covers load at once, so they never take every connection the person's taps need.
  const slot = useCoverSlot(!settled && nearViewport ? url! : null, box);
  return (
    <span className="cover" ref={box}>
      {!showCover && <CoverPlaceholder title={title} />}
      {showCover && (slot.granted || loaded === url) &&
        <img ref={abandonable} {...coverSizes(url, width)} src={url} alt="" loading="lazy" decoding="async"
             onError={() => { slot.release(); setFailed(url); }}
             // A lazy-loading placeholder (a 1×1 pixel) is not a cover.
             onLoad={(event) => {
               slot.release();
               if (event.currentTarget.naturalWidth <= 1) setFailed(url);
               else { shown.add(url); setLoaded(url); }
             }} />}
    </span>
  );
}
