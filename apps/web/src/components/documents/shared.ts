import { DOCUMENT_CATEGORIES, DOCUMENT_ORIGINS } from "@pip/contracts";

export { DOCUMENT_CATEGORIES, DOCUMENT_ORIGINS };

export const label = (value: string) => value.replaceAll("_", " ");

export const documentKey = (projectId: string, documentId: string) =>
  ["project", projectId, "document", documentId] as const;

const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

/** "4 days ago" style, for list rows. */
export function ago(iso: string): string {
  const seconds = (Date.parse(iso) - Date.now()) / 1000;
  const steps: [number, Intl.RelativeTimeFormatUnit][] = [
    [60, "second"],
    [60, "minute"],
    [24, "hour"],
    [30, "day"],
    [12, "month"],
  ];
  let value = seconds;
  for (const [size, unit] of steps) {
    if (Math.abs(value) < size) return relative.format(Math.round(value), unit);
    value /= size;
  }
  return relative.format(Math.round(value), "year");
}
