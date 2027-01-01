import { Icon, type IconName } from "./Icon";

export const ACCOUNT_ICONS = ["book", "leaf", "cat", "rocket", "moon", "star", "coffee", "crown"] as const satisfies readonly IconName[];
export const ACCOUNT_COLOURS = ["pine", "sea", "violet", "rose", "amber", "clay", "slate", "sky"] as const;
export type AccountIcon = (typeof ACCOUNT_ICONS)[number];
export type AccountColour = (typeof ACCOUNT_COLOURS)[number];

const DRAWING = { tiny: 14, small: 20, standing: 52 };

/**
 * An account is a book on the shelf: `small` in the bar, `tiny` in a line of text, `standing` where accounts are chosen
 * or made. Only a picture: the name stands beside it, or in the label of the button around it.
 */
export function AccountBook({ icon, color, size = "small", chosen = false, locked = false }: {
  icon: AccountIcon; color: AccountColour; size?: "tiny" | "small" | "standing"; chosen?: boolean;
  /** It asks for a password. Shown on the standing book. */
  locked?: boolean;
}) {
  return (
    <span className={`accountbook accountbook--${size}`} data-color={color} data-chosen={chosen || undefined} aria-hidden="true">
      <Icon name={icon} size={DRAWING[size]} />
      {locked && size === "standing" && <span className="accountbook__lock"><Icon name="lock" size={18} /></span>}
    </span>
  );
}

/** Room for one more. */
export function NewAccountBook() {
  return <span className="accountbook accountbook--standing accountbook--new" aria-hidden="true"><Icon name="plus" size={36} /></span>;
}
