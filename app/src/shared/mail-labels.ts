import type { AccountLabel } from "../../../core/frame-types.ts";

export const SYSTEM_MAIL_LABELS = new Set(["STARRED", "IMPORTANT"]);

export function pickableLabels(labels: readonly AccountLabel[], opts: { includeSystem?: boolean } = {}): AccountLabel[] {
  const keep = (l: AccountLabel) => l.type === "user" || (opts.includeSystem === true && SYSTEM_MAIL_LABELS.has(l.id));
  return labels.filter(keep).sort((a, b) => a.name.localeCompare(b.name));
}
