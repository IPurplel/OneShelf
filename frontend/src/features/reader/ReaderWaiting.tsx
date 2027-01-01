import { Link } from "react-router-dom";

import { Icon } from "@/components/Icon";
import { useI18n } from "@/i18n/i18n";

/** The place of a page that is on its way: as tall as the screen, so nothing moves when the page takes it. */
export function PageWaiting() {
  const { t } = useI18n();
  return <div className="reader__frame reader__page--skeleton reader__waiting" role="status">
    <span className="reader__waitingNote">{t("reader.opening")}</span>
  </div>;
}

/** The reader before it is known what the chapter is: its own frame and its way back, and the page's place. */
export function ReaderWaiting({ title, unit, back }: { title?: string; unit?: string | null; back: string }) {
  const { t } = useI18n();
  return (
    <div className="reader reader--black" data-resolved-theme="dark">
      <div className="reader__bar reader__bar--top" data-hidden="false">
        <Link className="reader__button reader__button--icon" to={back} aria-label={t("reader.back")} title={t("reader.back")}>
          <span className="reader__icon reader__icon--flip"><Icon name="back" size={20} /></span>
          <span className="reader__label" aria-hidden="true">{t("reader.back")}</span>
        </Link>
        <div className="reader__heading">
          <span className="reader__title" dir="auto">{title ?? ""}</span>
          <span className="reader__unit" dir="auto">{unit ?? ""}</span>
        </div>
      </div>
      <div className="reader__stage"><PageWaiting /></div>
    </div>
  );
}
