import type { ComponentProps, MouseEvent, ReactNode, Ref } from "react";
import { Link } from "react-router-dom";

import { Icon, type IconName } from "./Icon";

type Look = {
  /** `primary` leads, once on a screen; `danger` takes something away for good; `ghost` is for the least important. */
  variant?: "quiet" | "primary" | "danger" | "ghost";
  large?: boolean;
  wide?: boolean;
  icon?: IconName;
  children: ReactNode;
};

const look = ({ variant = "quiet", large, wide }: Look, extra?: string) => ["button", variant !== "quiet" && `button--${variant}`,
  large && "button--large", wide && "button--wide", extra].filter(Boolean).join(" ");

/**
 * A button says what it does, in the same words everywhere ("Download" gives "Downloaded").
 * While `busy` it keeps its words, its size and the focus, and does not answer a second press.
 */
export function Button({ variant, large, wide, icon, busy = false, className, children, onClick, ...rest }: Look
  & Omit<ComponentProps<"button">, "children"> & { busy?: boolean }) {
  return (
    <button type="button" {...rest} className={look({ variant, large, wide, children }, className)}
            aria-busy={busy || undefined} aria-disabled={busy || rest["aria-disabled"]}
            onClick={(event) => { if (busy) event.preventDefault(); else onClick?.(event); }}>
      {icon && <Icon name={icon} size={20} />}{children}
    </button>
  );
}

/** Going somewhere is a link, also when it looks like a button. */
export function LinkButton({ variant, large, wide, icon, className, children, ...rest }: Look & Omit<ComponentProps<typeof Link>, "children">) {
  return <Link {...rest} className={look({ variant, large, wide, children }, className)}>{icon && <Icon name={icon} size={20} />}{children}</Link>;
}

/** A drawing alone, so it must have a name: `label` is read out and shown as its tooltip. */
export function IconButton({ icon, label, size = 22, count, busy = false, className, onClick, ...rest }: {
  icon: IconName; label: string; size?: number; busy?: boolean; ref?: Ref<HTMLButtonElement>;
  /** A small number on the corner. Put it into the label too: the number itself is not read out. */
  count?: number;
} & Omit<ComponentProps<"button">, "children" | "aria-label">) {
  return (
    <button type="button" title={label} {...rest} className={className ? `iconbutton ${className}` : "iconbutton"} aria-label={label}
            aria-busy={busy || undefined} aria-disabled={busy || rest["aria-disabled"]}
            onClick={(event: MouseEvent<HTMLButtonElement>) => { if (!busy) onClick?.(event); }}>
      <Icon name={icon} size={size} />
      {count !== undefined && count > 0 && <span className="iconbutton__count" aria-hidden="true"><bdi dir="ltr">{count > 99 ? "99+" : count}</bdi></span>}
    </button>
  );
}
