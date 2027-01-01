import { Sheet } from "@/components/Sheet";
import { useI18n } from "@/i18n/i18n";
import { PageSettings } from "./PageSettings";
import type { ReaderSettings } from "./settings";

/** The choices of this work. Each change is seen at once on the page beside it. */
export function SettingsPanel({ settings, onChange, onClose }: {
  settings: ReaderSettings; onChange: (update: Partial<ReaderSettings>) => void; onClose: () => void;
}) {
  const { t } = useI18n();
  return (
    <Sheet title={t("read.settings")} onClose={onClose}>
      <PageSettings settings={settings} onChange={onChange} ofWork />
      <p className="choices__note">{t("read.kept")}</p>
    </Sheet>
  );
}
