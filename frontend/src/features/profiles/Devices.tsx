import { useState } from "react";

import { api } from "@/api/client";
import { useResource } from "@/api/useApi";
import { Button } from "@/components/Button";
import { Notice } from "@/components/Notice";
import { Sheet } from "@/components/Sheet";
import { Skeleton } from "@/components/Skeleton";
import { toast } from "@/components/Toast";
import { useI18n } from "@/i18n/i18n";

type Session = { id: string; label: string; created_at: string; last_active_at: string; current: boolean };

/** Where this account is open, and a way to close it on a device that is not at hand. */
export function Devices({ onClose }: { onClose: () => void }) {
  const { t, date, errorText } = useI18n();
  const { data, error, reload } = useResource<{ sessions: Session[] }>("/api/profiles/sessions");
  const [ending, setEnding] = useState<string | null>(null);
  const name = (label: string) => {
    const [browser, system] = label.split(" · ");
    return system ? t("account.devices.on", { browser: browser!, system }) : label;
  };
  const end = async (id: string) => {
    setEnding(id);
    try {
      await api.delete(`/api/profiles/sessions/${encodeURIComponent(id)}`);
      toast.success(t("account.devices.ended"));
      reload();
    } catch (refused) {
      toast.error(errorText(refused));
    }
    setEnding(null);
  };
  const sessions = data === null ? [] : [...data.sessions].sort((a, b) => Number(b.current) - Number(a.current) || b.last_active_at.localeCompare(a.last_active_at));
  return (
    <Sheet title={t("account.devices.title")} place="centre" onClose={onClose}>
      {data === null && (error === null ? <Skeleton count={3} /> : <Notice kind="problem" action={<Button onClick={reload}>{t("offline.retry")}</Button>}>{error}</Notice>)}
      <ul className="people">
        {sessions.map((each) => (
          <li key={each.id} className="people__row">
            <span className="people__who">
              <span className="people__name">{name(each.label)}</span>
              <span className="people__note">{each.current ? t("account.devices.here")
                : t("account.devices.active", { date: date(each.last_active_at, { dateStyle: "medium", timeStyle: "short" }) })}</span>
            </span>
            {!each.current && (
              <Button busy={ending === each.id} aria-label={t("account.devices.endOf", { device: name(each.label) })} onClick={() => void end(each.id)}>
                {t("account.devices.end")}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {sessions.length === 1 && sessions[0]!.current && <p className="people__note">{t("account.devices.only")}</p>}
    </Sheet>
  );
}
