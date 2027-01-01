import { Link } from "react-router-dom";

import { Icon } from "@/components/Icon";
import { useI18n } from "@/i18n/i18n";

/** The way back from a page behind your book. */
export function BackToMe() {
  const { t } = useI18n();
  return <Link className="screen__back" to="/me"><Icon name="back" size={20} />{t("me.title")}</Link>;
}
