import type { ReactNode } from "react";

/** Nothing here yet: what this place is for, and the one thing to do. Never a joke, never a drawing. */
export function Empty({ title, children, action, level = 2 }: { title: string; children?: ReactNode; action?: ReactNode; level?: 1 | 2 }) {
  const Title = level === 1 ? "h1" : "h2";
  return (
    <div className="empty">
      <Title className="empty__title">{title}</Title>
      {children && <p className="empty__body">{children}</p>}
      {action && <div className="empty__actions">{action}</div>}
    </div>
  );
}
