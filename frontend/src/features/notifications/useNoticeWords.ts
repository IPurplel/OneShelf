import type { Notification } from "@/api/types";
import { useAccounts } from "@/app/accounts";
import { reasonFor } from "@/features/downloads/reasons";
import { useManagerNames } from "@/features/profiles/managers";
import { plainName } from "@/features/sources/source";
import { useI18n } from "@/i18n/i18n";
import { bytes, isolate } from "@/lib/format";

type Unit = { title?: string | null; number?: string | null };
type Words = { title: string; line: string | null; more?: string | null };

/**
 * A notice in the reader's language, from what it is about. The library writes its own sentences in English; they are
 * used only for a notice this version does not know.
 */
export function useNoticeWords(): (item: Notification) => Words {
  const { t, tn, date } = useI18n();
  const { account, accounts } = useAccounts();
  const managers = useManagerNames();
  const chapter = ({ number, title }: Unit) => (number ? t("notify.chapter", { number: isolate(number) }) : title ? isolate(title) : null);

  const releases = (units: Unit[]): string => {
    const only = units.length === 1 ? chapter(units[0]!) : null;
    if (only !== null) return t("notify.release.single", { chapter: only });
    const numbers = units.map((unit) => Number(unit.number || NaN)).sort((a, b) => a - b);
    const first = numbers[0]!, last = numbers.at(-1)!;
    // Only when nothing between the two is missing; a chapter without a number makes this false as well.
    return units.length > 1 && last - first === units.length - 1 && numbers.every(Number.isInteger)
      ? t(units.length === 2 ? "notify.release.pair" : "notify.release.range", { first, last }) : tn("notify.release", units.length);
  };

  /**
   * While the password is a manager's, when the account was opened since is said, and not by whom: nobody knows, and it
   * may well have been the reader.
   */
  const passwordSet = (by: string, held: boolean, openedAt: string[]): Words => {
    const title = t("notify.accountPassword.title"), name = isolate(by);
    if (!held) return { title, line: by ? t("notify.accountPassword.by", { name }) : null };
    const last = openedAt.at(-1);
    return { title, line: t("notify.accountPassword.held", { name }),
             more: last ? tn("notify.accountPassword.opened", openedAt.length, { when: isolate(date(last, { dateStyle: "medium", timeStyle: "short" })) }) : null };
  };

  return ({ dedupe_key, title, summary, payload, about }) => {
    const data = payload as { by?: string; held?: boolean; opened_at?: string[]; units?: Unit[]; category?: string; free_bytes?: number; version?: string; source_id?: string };
    const source = isolate(about?.source_name ? plainName(about.source_name) : data.source_id ?? "");
    switch (dedupe_key.split(":")[0]) {
      case "account-password": return passwordSet(data.by ?? "", data.held ?? false, data.opened_at ?? []);
      case "new-release": return { title: about?.work_title ?? title, line: data.units?.length ? releases(data.units) : summary };
      case "download-failed": {
        const which = about?.unit ? chapter(about.unit) : null;
        const whole = which === null || about?.unit?.title === about?.work_title;
        const reason = reasonFor(data.category);
        return { title: about?.work_title ?? about?.unit?.title ?? title,
                 line: `${whole ? t("notify.failed.whole") : t("notify.failed", { chapter: which })} ${t(reason === "downloads.error.other" ? "notify.failed.other" : reason)}` };
      }
      case "source-auth": return !account.is_manager
        ? { title: t("notify.signin.member.title", { source }), line: t("notify.signin.member", { names: managers(accounts) ?? t("managers.unnamed") }) } : { title: t("notify.signin", { source }), line: t("notify.signin.why") };
      case "storage-low": return { title: t("notify.low"), line: t("notify.low.why", { free: isolate(bytes(data.free_bytes ?? 0)) }) };
      case "storage-unavailable": return { title: about?.storage_root_name ? t("notify.away", { name: isolate(about.storage_root_name) }) : t("notify.away.unnamed"), line: t("notify.away.why") };
      case "catalog-suspicious": return { title: t("notify.odd", { source }), line: t("notify.odd.why") };
      case "source-bootstrap": return { title: t("notify.missing", { source }), line: t("notify.missing.why") };
      case "plugin-update": return { title: t("notify.update", { source }), line: data.version ? t("notify.update.why", { version: isolate(data.version) }) : null };
      case "source-recovered": return { title: t("notify.back", { source }), line: null };
      case "backup-failed": return { title: t("notify.backup"), line: t("notify.backup.why") };
      default: return { title, line: summary || null };
    }
  };
}
