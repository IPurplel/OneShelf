import { accountHeader } from "./account";
import { connection, inItsPlace } from "./connection";

/** The API client. Same-origin, cookie-carrying, and honest about failure (Master §46). */
export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly category?: string,
              /** What else the answer said about it, such as `retry_after`. */
              readonly detail: Readonly<Record<string, unknown>> = {}) {
    super(message);
    this.name = "ApiError";
  }
}

/** How many seconds to wait before trying again, when the answer says so. */
export function retryAfter(error: unknown): number {
  const seconds = error instanceof ApiError ? error.detail.retry_after : undefined;
  return typeof seconds === "number" && seconds > 0 ? seconds : 0;
}

export type Query = Record<string, string | number | boolean | undefined>;

function url(path: string, query?: Query): string {
  if (!query) return path;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) params.set(key, String(value));
  }
  const search = params.toString();
  return search ? `${path}?${search}` : path;
}

type AccountTrouble = "PROFILE_REQUIRED" | "PROFILE_CHANGED";
let onAccountTrouble: (code: AccountTrouble) => void = () => {};
/** The one listener (app/accounts.tsx) that opens "Who is reading?" or starts the page again. */
export function listenForAccountTrouble(listener: (code: AccountTrouble) => void): () => void {
  onAccountTrouble = listener;
  return () => { onAccountTrouble = () => {}; };
}

type PasswordGate = (writing: boolean) => Promise<boolean>;
let passwordGate: PasswordGate = async () => false;
/** The one gate (app/accounts.tsx) that asks a manager for a password of their own. True: it is set, try again. */
export function guardWithPassword(gate: PasswordGate): () => void {
  passwordGate = gate;
  return () => { passwordGate = async () => false; };
}

const writes = new Set<Promise<unknown>>();
/** When every change already sent has been answered, or after `ms`: a place in a book must not be lost by leaving. */
export function writesSettled(ms: number): Promise<void> {
  return Promise.race([Promise.allSettled([...writes]).then(() => {}), new Promise<void>((resolve) => { setTimeout(resolve, ms); })]);
}

/**
 * `fetch` for everything OneShelf serves. It says whose interface this is, and hears when the answer is about the
 * account rather than about the request. Use it, never `fetch`, for an address under `/api`.
 */
export async function apiFetch(address: string, init: RequestInit = {}): Promise<Response> {
  const response = await send(address, init);
  if (response.status !== 401 && response.status !== 409) return response;
  const code = await response.clone().json().then((body) => body?.error?.code, () => undefined);
  if (code === "PROFILE_REQUIRED" || code === "PROFILE_CHANGED") onAccountTrouble(code);
  // Nothing was done yet, so once there is a password the same request simply goes again.
  if (code === "MANAGER_PASSWORD_REQUIRED" && await passwordGate(isWrite(init))) return send(address, init);
  return response;
}

const isWrite = (init: RequestInit) => init.method !== undefined && init.method !== "GET";

async function send(address: string, init: RequestInit): Promise<Response> {
  const sending = fetch(address, { credentials: "same-origin", ...init, headers: { ...init.headers as Record<string, string>, ...accountHeader() } });
  if (isWrite(init)) {
    writes.add(sending);
    void sending.catch(() => {}).finally(() => writes.delete(sending));
  }
  let response: Response;
  try {
    response = await sending;
  } catch (error) {
    if (!init.signal?.aborted) connection.failed();
    throw error;
  }
  connection.answered();
  return response;
}

async function request<T>(method: string, path: string, options: { body?: unknown; query?: Query; signal?: AbortSignal } = {}): Promise<T> {
  const response = await apiFetch(url(path, options.query), {
    method,
    headers: options.body === undefined ? undefined : { "Content-Type": "application/json" },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: options.signal,
  });
  return answerOf<T>(response);
}

/** What the answer holds, or the failure it tells of. Without words of OneShelf's own, its number says whose fault it is. */
export async function answerOf<T>(response: Response): Promise<T> {
  const text = await response.text();
  if (response.ok) return (text ? JSON.parse(text) : null) as T;
  const error = errorIn(text);
  const wordless = !error.code && !error.message;
  if (wordless && inItsPlace(response.status)) throw new Error(`OneShelf was not reached (HTTP ${response.status}).`);
  throw new ApiError(response.status, error.code ?? (wordless && response.status >= 500 ? "SERVER_ERROR" : "REQUEST_FAILED"),
    error.message || response.statusText || `Could not complete the request (HTTP ${response.status}).`,
    typeof error.category === "string" ? error.category : undefined, error);
}

type Said = { code?: string; message?: string; category?: unknown };
function errorIn(text: string): Said {
  try {
    return JSON.parse(text)?.error ?? {};
  } catch {
    return {};          // a bare "Internal Server Error", or a page of the proxy
  }
}

export const api = {
  get: <T>(path: string, query?: Query, signal?: AbortSignal) => request<T>("GET", path, { query, signal }),
  post: <T>(path: string, body?: unknown) => request<T>("POST", path, { body }),
  put: <T>(path: string, body?: unknown) => request<T>("PUT", path, { body }),
  patch: <T>(path: string, body?: unknown) => request<T>("PATCH", path, { body }),
  delete: <T>(path: string, body?: unknown) => request<T>("DELETE", path, { body }),
};
