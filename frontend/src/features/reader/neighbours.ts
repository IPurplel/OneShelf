import type { Unit } from "@/api/types";

/** The next unit is the next one in Source Track order: a Special or an Extra, if that is what follows (INV-24). */
export function neighbours(units: readonly Unit[], currentId: string): { next: Unit | null; previous: Unit | null } {
  const ordered = [...units].sort((a, b) => a.order - b.order);
  const position = ordered.findIndex((unit) => unit.id === currentId);
  if (position < 0) return { next: null, previous: null };
  return { next: ordered[position + 1] ?? null, previous: ordered[position - 1] ?? null };
}
