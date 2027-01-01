import { useRef, useState } from "react";

import { api } from "@/api/client";
import { useResource } from "@/api/useApi";
import { useI18n } from "@/i18n/i18n";

/**
 * Settings that are kept with the library. What was chosen shows at once; if the library refuses, it goes back to what
 * is true and says so. `write` is for a field that keeps its own draft and wants to know that it failed.
 */
export function useSettings<T extends object>(path: string) {
  const { t, errorText } = useI18n();
  const { data: loaded, error, reload } = useResource<T>(path);
  const [saved, setSaved] = useState<T | null>(null);
  const [expected, setExpected] = useState<T | null>(null);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const pending = useRef(false);
  const data = expected ?? saved ?? loaded;

  const write = async (body: object, next?: T) => {
    if (pending.current) return;
    pending.current = true;
    setSaving(true);
    setProblem(null);
    if (next) setExpected(next);
    try {
      setSaved(await api.post<T>(path, body));
    } finally {
      pending.current = false;
      setExpected(null);
      setSaving(false);
    }
  };
  const choose = (body: object, next: T) => void write(body, next).catch((failure) => setProblem(t("settings.notSaved", { message: errorText(failure) })));
  return { data, error, reload, saving, problem, write, choose };
}
