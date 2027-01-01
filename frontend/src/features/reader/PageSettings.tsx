import { Switch } from "@/components/Switch";
import { Toggle, Toggles } from "@/components/Toggle";
import { useI18n } from "@/i18n/i18n";
import { Around, Choices, DIRECTION_PICTURES, FIT_PICTURES, LAYOUT_PICTURES } from "./Choices";
import type { ReaderBackground, ReaderDirection, ReaderFit, ReaderMode, ReaderSettings, ReaderTransition } from "./settings";

const LAYOUTS: ReaderMode[] = ["single", "double", "long_strip"];
const DIRECTIONS: ReaderDirection[] = ["rtl", "ltr", "vertical"];
const FITS: ReaderFit[] = ["smart", "width", "height", "original"];
const AROUND: Record<ReaderBackground, string> = { black: "#000", dark: "#1d1d1d", white: "#fff" };
const TURNS: ReaderTransition[] = ["slide", "fade", "instant"];

/**
 * How pages are shown (§26.17), without anything of the reader around it: the same choices are made for one work
 * beside its page and for every work in the settings. Pairs are out of step in one work, never in all of them, and for
 * all of them layout and direction may be left to what each kind is made for.
 */
export function PageSettings({ settings, onChange, ofWork = false }: {
  settings: Omit<ReaderSettings, "mode" | "direction"> & Partial<ReaderSettings>; onChange: (update: Partial<ReaderSettings>) => void; ofWork?: boolean;
}) {
  const { t, number } = useI18n();
  const strip = settings.mode === "long_strip";
  return (
    <>
      <Choices label={t("read.layout")} value={settings.mode} onChange={(mode) => onChange({ mode })}
               choices={LAYOUTS.map((value) => ({ value, label: t(`read.layout.${value}` as const), picture: LAYOUT_PICTURES[value] }))} />
      {settings.mode === "double" && <div>
        <Switch label={t("read.coverAlone")} hint={t("read.coverAlone.hint")} on={settings.coverAlone} onChange={(coverAlone) => onChange({ coverAlone })} />
        {ofWork && <Switch label={t("read.shiftPairing")} hint={t("read.shiftPairing.hint")} on={settings.shiftPairing} onChange={(shiftPairing) => onChange({ shiftPairing })} />}
      </div>}
      {/* A strip has one direction only: down. */}
      {!strip && <Choices label={t("read.direction")} value={settings.direction} onChange={(direction) => onChange({ direction })}
               choices={DIRECTIONS.map((value) => ({ value, label: t(`read.direction.${value}` as const), picture: DIRECTION_PICTURES[value] }))} />}
      <Choices label={t("read.fit")} value={settings.fit} onChange={(fit) => onChange({ fit })}
               choices={FITS.map((value) => ({ value, label: t(`read.fit.${value}` as const), picture: FIT_PICTURES[value] }))} />
      <Choices label={t("read.around")} value={settings.background} onChange={(background) => onChange({ background })}
               choices={(["black", "dark", "white"] as const).map((value) => ({ value, label: t(`read.around.${value}` as const), picture: <Around colour={AROUND[value]} /> }))} />
      <div>
        <Switch label={t("read.night")} hint={t("read.night.hint")} on={settings.nightLight} onChange={(nightLight) => onChange({ nightLight })} />
        <Switch label={t("read.inverted")} hint={t("read.inverted.hint")} on={settings.pageColors === "inverted"}
                onChange={(on) => onChange({ pageColors: on ? "inverted" : "original" })} />
        <Switch label={t("read.autoNext")} hint={t("read.autoNext.hint")} on={settings.autoNext} onChange={(autoNext) => onChange({ autoNext })} />
        <Switch label={t("read.hideBars")} hint={t("read.hideBars.hint")} on={settings.controls === "minimal"}
                onChange={(on) => onChange({ controls: on ? "minimal" : "smart" })} />
      </div>
      {strip ? (
        <label className="choices">
          <span className="choices__label">{t("read.gap")}</span>
          <span className="choices__range">
            <input type="range" min={0} max={20} step={1} value={settings.gap} onChange={(event) => onChange({ gap: Number(event.target.value) })} />
            <span aria-hidden="true">{number(settings.gap)}</span>
          </span>
        </label>
      ) : (
        <div className="choices">
          <h3 className="choices__label">{t("read.turn")}</h3>
          <Toggles label={t("read.turn")}>
            {TURNS.map((transition) => <Toggle key={transition} on={settings.transition === transition} onClick={() => onChange({ transition })}>{t(`read.turn.${transition}` as const)}</Toggle>)}
          </Toggles>
        </div>
      )}
    </>
  );
}
