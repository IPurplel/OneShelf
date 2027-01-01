/**
 * Whose interface this is. It lives outside React because every request says it, also those made far from any component.
 *
 * The cookie decides what the server does; this only lets the server notice that the page on the screen belongs to
 * somebody else (another tab changed the account) and refuse instead of writing into the wrong history.
 */
export const FIRST_ACCOUNT = "first";

let current: string | null = null;

/** `null`: not known yet, or a server from before accounts. */
export function setAccount(id: string | null): void {
  current = id;
}

/** Under whose name this device keeps things. Before accounts there was one reader, who became the first account. */
export const storageAccount = () => current ?? FIRST_ACCOUNT;

export const accountHeader = (): Record<string, string> => (current === null ? {} : { "X-OneShelf-Profile": current });

/** An event stream cannot send a header, so its address says it. */
export function withAccount(url: string): string {
  return current === null ? url : `${url}${url.includes("?") ? "&" : "?"}profile=${encodeURIComponent(current)}`;
}
