import { Button } from "@/components/Button";
import { Sheet } from "@/components/Sheet";
import { Switch } from "@/components/Switch";
import { useI18n } from "@/i18n/i18n";
import { Choices, PDF_FIT_PICTURES } from "./Choices";
import type { ReaderSettings } from "./settings";

/** How a document is shown: as wide as the screen or the page as a whole, and its colours (§26.22b). */
export function PdfSettings({ settings, onChange, onClose }: {
  settings: ReaderSettings; onChange: (update: Partial<ReaderSettings>) => void; onClose: () => void;
}) {
  const { t } = useI18n();
  return (
    <Sheet title={t("read.settings")} onClose={onClose}>
      <Choices label={t("read.fit")} value={settings.pdfFit === "page" ? "page" : "width"} onChange={(pdfFit) => onChange({ pdfFit, pdfZoom: 1 })}
               choices={[{ value: "width", label: t("pdf.fitWidth"), picture: PDF_FIT_PICTURES.width },
                         { value: "page", label: t("pdf.fitPage"), picture: PDF_FIT_PICTURES.page }]} />
      {settings.pdfZoom !== 1 && <Button onClick={() => onChange({ pdfZoom: 1 })}>{t("reader.zoomReset")}</Button>}
      <div>
        <Switch label={t("read.night")} hint={t("read.night.hint")} on={settings.nightLight} onChange={(nightLight) => onChange({ nightLight })} />
        <Switch label={t("read.inverted")} hint={t("read.inverted.hint")} on={settings.pageColors === "inverted"}
                onChange={(on) => onChange({ pageColors: on ? "inverted" : "original" })} />
      </div>
      <p className="choices__note">{t("read.kept")}</p>
    </Sheet>
  );
}
