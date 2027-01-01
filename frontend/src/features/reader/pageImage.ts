/** A page kept in the browser: its bytes behind an object URL, and its picture already decoded. */
export type HeldPage = { url: string; bytes: number; width: number; height: number;
                         /** Kept so the browser keeps the decoded picture too. */ picture: HTMLImageElement | null };

/**
 * Keep a page's bytes and decode its picture now, so that showing it later paints it in the same frame.
 *
 * Null when the browser cannot draw these bytes as they are: the page is then asked for in the ordinary way when
 * it is turned to, and says itself what is wrong.
 */
export async function holdPage(blob: Blob): Promise<HeldPage | null> {
  const url = URL.createObjectURL(blob);
  const held: HeldPage = { url, bytes: blob.size, width: 0, height: 0, picture: null };
  if (typeof Image === "undefined" || typeof Image.prototype.decode !== "function") return held;
  const picture = new Image();
  picture.src = url;
  try {
    await picture.decode();
  } catch {
    URL.revokeObjectURL(url);
    return null;
  }
  return { ...held, width: picture.naturalWidth, height: picture.naturalHeight, picture };
}

/** The seconds a 503 asks to wait before the next prefetch, or null when the answer is not such a refusal. */
export function refusedFor(response: Response): number | null {
  const seconds = Number(response.headers.get("Retry-After"));
  return response.status === 503 && Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}
