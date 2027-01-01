import { Link, useLocation } from "react-router-dom";

import { Icon } from "@/components/Icon";
import { useI18n } from "@/i18n/i18n";
import { AccountMark } from "./AccountMark";
import { ACCOUNT_PLACE, PLACES, placeOf } from "./places";

/** The four places, under the thumb. */
export function BottomTabs() {
  const { t } = useI18n();
  const here = placeOf(useLocation().pathname);
  return (
    <nav className="bottomtabs" aria-label={t("nav.primary")}>
      {[...PLACES, ACCOUNT_PLACE].map((place) => (
        <Link key={place.path} className="bottomtabs__tab" to={place.path} aria-current={here === place ? "page" : undefined}>
          {place === ACCOUNT_PLACE ? <AccountMark size="tiny" /> : <Icon name={place.icon} size={24} />}
          <span>{t(place.label)}</span>
        </Link>
      ))}
    </nav>
  );
}
