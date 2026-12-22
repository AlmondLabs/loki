export const LATER_MAX_DAYS = 31;
export const MORNING_HOUR = 9;
export const LATER_TODAY_MS = 3 * 3_600_000;

export interface ReturnChoice {
  id: "today" | "tomorrow" | "days" | "week";
  label: string;
  at: Date;
}

export const morningAt = (now: Date, days: number): Date => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, MORNING_HOUR, 0, 0, 0);

export const dateValue = (d: Date): string => `${String(d.getFullYear())}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export function returnChoices(now: Date): ReturnChoice[] {
  const soon = new Date(now.getTime() + LATER_TODAY_MS);
  const today: ReturnChoice[] = soon.getDate() === now.getDate() ? [{ id: "today", label: "Later Today", at: soon }] : [];
  return [
    ...today,
    { id: "tomorrow", label: "Tomorrow", at: morningAt(now, 1) },
    { id: "days", label: "In 3 Days", at: morningAt(now, 3) },
    { id: "week", label: "Next Week", at: morningAt(now, 7) },
  ];
}

export function dateChoice(value: string, now: Date): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return null;
  const at = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), MORNING_HOUR, 0, 0, 0);
  if (Number.isNaN(at.getTime())) return null;
  if (at.getTime() < morningAt(now, 1).getTime() || at.getTime() > morningAt(now, LATER_MAX_DAYS).getTime()) return null;
  return at;
}
