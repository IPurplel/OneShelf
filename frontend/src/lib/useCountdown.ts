import { useCallback, useEffect, useState } from "react";

/**
 * Seconds until something may be tried again: `[left, start]`. It counts against the clock, so a phone that slept in
 * between is not made to wait longer.
 */
export function useCountdown(): [left: number, start: (seconds: number) => void] {
  const [until, setUntil] = useState(0);
  const [left, setLeft] = useState(0);
  const start = useCallback((seconds: number) => {
    setUntil(seconds > 0 ? Date.now() + seconds * 1000 : 0);
    setLeft(Math.ceil(seconds));
  }, []);
  useEffect(() => {
    if (until === 0) return;
    const timer = setInterval(() => {
      const now = Math.max(0, Math.ceil((until - Date.now()) / 1000));
      setLeft(now);
      if (now === 0) setUntil(0);
    }, 1000);
    return () => clearInterval(timer);
  }, [until]);
  return [left, start];
}
