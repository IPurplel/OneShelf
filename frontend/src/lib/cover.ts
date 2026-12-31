/**
 * The sizes a cover comes in (`w` on `/api/covers`; backend `covers/cache.py` keeps the same list). A source's
 * own file is often a thousand pixels wide or more, and a card is drawn at 150 to 190.
 */
const CARD_WIDTHS = [240, 480];
const BACKDROP_WIDTH = 1080;

const sized = (url: string, width: number) => `${url}&w=${width}`;
const resizable = (url: string) => url.startsWith("/api/covers?");

/** `srcset` and `sizes` for a cover drawn `cssWidth` pixels wide; nothing for an address that is not ours. */
export function coverSizes(url: string, cssWidth: number): { srcSet?: string; sizes?: string } {
  if (!resizable(url)) return {};
  return { srcSet: CARD_WIDTHS.map((width) => `${sized(url, width)} ${width}w`).join(", "), sizes: `${cssWidth}px` };
}

/** The one cover a work's own page shows: fetched beside the page's other requests, not after its chapter list. */
export function coverNow(url: string): string {
  return resizable(url) ? `${url}&now=1` : url;
}

/** The wide artwork behind the hero. */
export function coverBackdrop(url: string): string {
  return resizable(url) ? sized(url, BACKDROP_WIDTH) : url;
}
