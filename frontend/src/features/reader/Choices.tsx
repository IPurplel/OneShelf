import { useId, type ReactNode } from "react";

import "./choices.css";

export type Choice<Value extends string> = { value: Value; label: string; picture: ReactNode };

/** One of several ways to read, each shown as a small picture of what it does to the page. */
export function Choices<Value extends string>({ label, choices, value, onChange }: {
  label: string; choices: readonly Choice<Value>[]; /** Undefined: nobody has chosen yet. */ value: Value | undefined; onChange: (value: Value) => void;
}) {
  const id = useId();
  return (
    <div className="choices" role="radiogroup" aria-labelledby={id}>
      <h3 className="choices__label" id={id}>{label}</h3>
      <div className="choices__row">
        {choices.map((choice) => (
          <label key={choice.value} className="pictured">
            <input type="radio" name={id} value={choice.value} checked={value === choice.value} onChange={() => onChange(choice.value)} />
            <span className="pictured__picture" aria-hidden="true">{choice.picture}</span>
            <span className="pictured__label">{choice.label}</span>
          </label>
        ))}
      </div>
    </div>
  );
}

const Drawing = ({ children }: { children: ReactNode }) => <svg viewBox="0 0 64 48" width="64" height="48">{children}</svg>;
/** A page of a comic: an edge, and three panels. */
const Page = ({ x, y, width, height }: { x: number; y: number; width: number; height: number }) => <g>
  <rect className="draw__page" x={x} y={y} width={width} height={height} rx="1.5" />
  <path className="draw__ink" d={`M${x + 2.5} ${y + 2.5}h${width - 5}v${height * 0.36}h${-(width - 5)}z
    M${x + 2.5} ${y + height * 0.36 + 5}h${width * 0.36}v${height * 0.64 - 7.5}h${-width * 0.36}z
    M${x + width * 0.36 + 5} ${y + height * 0.36 + 5}h${width * 0.64 - 7.5}v${height * 0.64 - 7.5}h${-(width * 0.64 - 7.5)}z`} />
</g>;
const Screen = () => <rect className="draw__screen" x="17" y="3" width="30" height="42" rx="3" />;
const Numbered = ({ x, y, at }: { x: number; y: number; at: number }) => <g>
  <rect className="draw__page" x={x} y={y} width="20" height="27" rx="1.5" />
  <text className="draw__number" x={x + 10} y={y + 18.5} textAnchor="middle">{at}</text>
</g>;

export const LAYOUT_PICTURES = {
  single: <Drawing><Page x={19} y={4} width={26} height={40} /></Drawing>,
  double: <Drawing><Page x={6} y={6} width={25} height={36} /><Page x={33} y={6} width={25} height={36} /></Drawing>,
  long_strip: <Drawing><Page x={19} y={-16} width={26} height={27} /><Page x={19} y={13} width={26} height={27} /><Page x={19} y={42} width={26} height={27} /></Drawing>,
};
export const DIRECTION_PICTURES = {
  rtl: <Drawing><Numbered x={35} y={4} at={1} /><Numbered x={9} y={4} at={2} /><path className="draw__arrow" d="M48 40H17M23 35l-6 5 6 5" /></Drawing>,
  ltr: <Drawing><Numbered x={9} y={4} at={1} /><Numbered x={35} y={4} at={2} /><path className="draw__arrow" d="M16 40h31M41 35l6 5-6 5" /></Drawing>,
  vertical: <Drawing><rect className="draw__page" x="14" y="2" width="26" height="20" rx="1.5" /><rect className="draw__page" x="14" y="26" width="26" height="20" rx="1.5" />
    <text className="draw__number" x="27" y="17" textAnchor="middle">1</text><text className="draw__number" x="27" y="41" textAnchor="middle">2</text>
    <path className="draw__arrow" d="M50 7v33M45 34l5 6 5-6" /></Drawing>,
};
export const FIT_PICTURES = {
  smart: <Drawing><Screen /><Page x={20} y={7} width={24} height={34} /></Drawing>,
  width: <Drawing><Page x={17} y={3} width={30} height={60} /><Screen /></Drawing>,
  height: <Drawing><Page x={10} y={3} width={44} height={42} /><Screen /></Drawing>,
  original: <Drawing><Page x={23} y={12} width={18} height={24} /><Screen /></Drawing>,
};
export const PDF_FIT_PICTURES = { width: FIT_PICTURES.width, page: FIT_PICTURES.smart };

/** What lies around the page, with a page on it. */
export const Around = ({ colour }: { colour: string }) => <svg viewBox="0 0 64 48" width="64" height="48">
  <rect className="draw__around" x="0.5" y="0.5" width="63" height="47" rx="4" style={{ fill: colour }} /><Page x={21} y={6} width={22} height={36} />
</svg>;
/** Lines of text, as far apart and as wide as the choice makes them. */
export const Lines = ({ gap = 7, side = 10, height = 2.4 }: { gap?: number; side?: number; height?: number }) => <Drawing>
  {Array.from({ length: Math.floor(40 / gap) }, (_, line) => <rect key={line} className="draw__line" x={side} y={5 + line * gap} height={height} rx="1.2"
    width={(64 - 2 * side) * (line % 4 === 3 ? 0.6 : 1)} />)}
</Drawing>;
