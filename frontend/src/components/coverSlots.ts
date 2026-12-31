import { useEffect, useRef, useState, type RefObject } from "react";

import { api } from "@/api/client";

/**
 * How many covers may load at once. Covers queue behind a source's request rate, and a waiting image holds
 * one of the browser's six connections to OneShelf; three covers leave room for the live channel and for
 * whatever the person does next (a download sat 10.2 s unsent behind them, measured 2026-11-09).
 */
export const COVER_SLOTS = 3;
/** One source never holds them all: a source that allows a request every three seconds would stop every other. */
export const SLOTS_PER_SOURCE = COVER_SLOTS - 1;
/** The most covers asked about at once (`MAX_KEPT_ASKED` in backend `api/covers.py`). */
const KEPT_BATCH = 100;

type Slot = { source: string; start: () => void; onScreen: () => boolean; state: "waiting" | "loading" | "done" };
export type CoverRequest = { release: () => void; startNow: () => void; waiting: () => boolean };

const loading: Slot[] = [];
const queue: Slot[] = [];

function next(): void {
  while (loading.length < COVER_SLOTS) {
    const ready = queue.filter((slot) => loading.filter((other) => other.source === slot.source).length < SLOTS_PER_SOURCE);
    // What the person is looking at goes first; otherwise the order they were asked for.
    const slot = ready.find((waiting) => waiting.onScreen()) ?? ready[0];
    if (!slot) return;
    queue.splice(queue.indexOf(slot), 1);
    slot.state = "loading";
    loading.push(slot);
    slot.start();
  }
}

/**
 * Ask to load one cover of `source`. `start` runs when a slot is free; `release` frees it (or withdraws the request).
 * `startNow` is for a cover OneShelf already keeps: it waits for no source, so it needs no slot.
 * `onScreen` is asked when a slot frees up, not when the request is made: the page may have scrolled since.
 */
export function requestCoverSlot(source: string, start: () => void, onScreen: () => boolean = () => false): CoverRequest {
  const slot: Slot = { source, start, onScreen, state: "waiting" };
  queue.push(slot);
  next();
  return {
    release: () => {
      const held = slot.state === "loading" ? loading : slot.state === "waiting" ? queue : [];
      slot.state = "done";
      const index = held.indexOf(slot);
      if (index >= 0) held.splice(index, 1);
      next();
    },
    startNow: () => {
      if (slot.state !== "waiting") return;
      queue.splice(queue.indexOf(slot), 1);
      slot.state = "done";
      slot.start();
    },
    waiting: () => slot.state === "waiting",
  };
}

let asking: Map<string, (() => void)[]> | null = null;

/** Runs `then` if OneShelf already keeps this cover. Everything asked in one go is one request. */
function whenKept(url: string, then: () => void): void {
  if (asking === null) {
    asking = new Map();
    setTimeout(() => {
      const asked = asking!;
      asking = null;
      const urls = [...asked.keys()];
      for (let i = 0; i < urls.length; i += KEPT_BATCH) {
        api.post<{ kept?: string[] }>("/api/covers/kept", { covers: urls.slice(i, i + KEPT_BATCH) })
          .then((answer) => { for (const kept of answer?.kept ?? []) asked.get(kept)?.forEach((run) => run()); })
          .catch(() => {});                                  // they simply wait for a slot, as they would have
      }
    });
  }
  asking.set(url, [...(asking.get(url) ?? []), then]);
}

function isOnScreen(node: Element | null): boolean {
  if (!node) return false;
  const { top, bottom } = node.getBoundingClientRect();
  return bottom > 0 && top < window.innerHeight;
}

/** A slot for this cover for as long as it is wanted (null: not now): `granted` once it may load, `release` when it has. */
export function useCoverSlot(url: string | null, card: RefObject<Element | null>): { granted: boolean; release: () => void } {
  const [granted, setGranted] = useState(false);
  const request = useRef<CoverRequest | null>(null);
  useEffect(() => {
    if (url === null) return;
    const source = new URLSearchParams(url.split("?")[1] ?? "").get("source") ?? "";
    const own = requestCoverSlot(source, () => setGranted(true), () => isOnScreen(card.current));
    request.current = own;
    if (own.waiting()) whenKept(url, own.startNow);
    return () => {
      own.release();
      if (request.current === own) request.current = null;
      setGranted(false);
    };
  }, [url, card]);
  return { granted, release: () => request.current?.release() };
}
