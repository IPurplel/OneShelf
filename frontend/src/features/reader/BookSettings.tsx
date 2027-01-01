import { Sheet } from "@/components/Sheet";
import { useI18n } from "@/i18n/i18n";
import { Choices, Lines } from "./Choices";
import { BOOK_TYPE } from "./settings";
import type { BookFont, BookMargins, BookSize, BookSpacing, BookTheme, ReaderSettings } from "./settings";

const FONTS: BookFont[] = ["serif", "sans"];
const SIZES: BookSize[] = ["smaller", "normal", "larger", "largest"];
const GAPS: Record<BookSpacing, number> = { tight: 6, normal: 8, loose: 10.5 };
const SIDES: Record<BookMargins, number> = { narrow: 5, normal: 12, wide: 19 };
const THEMES: BookTheme[] = ["paper", "sepia", "dark", "night"];

/**
 * How a book reads (§26.22a): each choice is a picture of the text it makes. None of them reach the book: they are
 * applied by OneShelf's own stylesheet inside a frame that keeps its empty sandbox and its own CSP (§27, ledger K3).
 */
export function BookSettings({ settings, onChange, onClose }: {
  settings: ReaderSettings;
  onChange: (update: Partial<ReaderSettings>) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const letters = t("read.letters");
  return (
    <Sheet title={t("read.settings")} onClose={onClose}>
      <Choices label={t("book.size")} value={settings.bookSize} onChange={(bookSize) => onChange({ bookSize })}
               choices={SIZES.map((value) => ({ value, label: t(`book.size.${value}` as const),
                 picture: <span className="draw__letters" style={{ fontSize: BOOK_TYPE.size[value] * 1.25, fontFamily: BOOK_TYPE.font[settings.bookFont] }}>{letters}</span> }))} />
      <Choices label={t("book.theme")} value={settings.bookTheme} onChange={(bookTheme) => onChange({ bookTheme })}
               choices={THEMES.map((value) => ({ value, label: t(`book.theme.${value}` as const),
                 picture: <span className="draw__letters draw__letters--page" style={{ background: BOOK_TYPE.theme[value].background, color: BOOK_TYPE.theme[value].ink }}>{letters}</span> }))} />
      <Choices label={t("book.font")} value={settings.bookFont} onChange={(bookFont) => onChange({ bookFont })}
               choices={FONTS.map((value) => ({ value, label: t(`book.font.${value}` as const),
                 picture: <span className="draw__letters" style={{ fontSize: 26, fontFamily: BOOK_TYPE.font[value] }}>{letters}</span> }))} />
      <Choices label={t("book.spacing")} value={settings.bookSpacing} onChange={(bookSpacing) => onChange({ bookSpacing })}
               choices={(["tight", "normal", "loose"] as const).map((value) => ({ value, label: t(`book.spacing.${value}` as const), picture: <Lines gap={GAPS[value]} /> }))} />
      <Choices label={t("book.margins")} value={settings.bookMargins} onChange={(bookMargins) => onChange({ bookMargins })}
               choices={(["narrow", "normal", "wide"] as const).map((value) => ({ value, label: t(`book.margins.${value}` as const), picture: <Lines side={SIDES[value]} /> }))} />
      <p className="choices__note">{t("read.kept")}</p>
    </Sheet>
  );
}
