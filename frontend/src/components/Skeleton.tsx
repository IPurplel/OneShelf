import { useI18n } from "@/i18n/i18n";

/** The shape of what is coming, in its real size. For works use `WorkGridSkeleton` and `WorkRowSkeleton`. */
export function Skeleton({ shape = "lines", count = shape === "rows" ? 6 : 3 }: { shape?: "lines" | "rows"; count?: number }) {
  const { t } = useI18n();
  return (
    <div className="skeleton is-loading" role="status">
      <span className="visually-hidden">{t("state.loading")}</span>
      {Array.from({ length: count }, (_, index) => <span key={index} className={shape === "rows" ? "skeleton__row" : "skeleton__bar"} aria-hidden="true" />)}
    </div>
  );
}
