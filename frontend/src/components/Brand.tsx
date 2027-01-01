import { useI18n } from "@/i18n/i18n";

/** Three books on one shelf, with the place you are in marked on it. The same drawing is in public/icon.svg. */
export function BrandMark({ size = 24 }: { size?: number }) {
  return (
    <svg className="brand__mark" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <rect x="2" y="4" width="5" height="15" rx="1.2" fill="currentColor" />
      <rect x="9" y="1" width="5" height="18" rx="1.2" fill="currentColor" />
      <rect x="16" y="7" width="5" height="12" rx="1.2" fill="currentColor" />
      <rect x="0" y="20" width="24" height="3" rx="0.8" fill="var(--mark)" />
    </svg>
  );
}

export function Brand() {
  const { t } = useI18n();
  return <><BrandMark /><span>{t("app.name")}</span></>;
}
