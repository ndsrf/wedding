/**
 * Helpers for the configurable RSVP question fields stored on the Wedding.
 *
 * Question texts/labels are JSON maps keyed by lowercase language
 * ({ es: "...", en: "..." }); dropdown options are maps of string arrays where
 * each option may be "label||value" (the value is what gets stored as answer).
 *
 * Pure functions with no server dependencies — safe to use in client components.
 */

export type LocalizedText = Record<string, string> | string | null | undefined;
export type LocalizedOptions = Record<string, string[]> | null | undefined;

/** Resolve a localized label, falling back to en, then es. Plain strings are returned as-is. */
export function resolveLabel(json: unknown, locale: string): string {
  if (!json) return "";
  if (typeof json === "string") return json;
  if (typeof json !== "object" || Array.isArray(json)) return "";
  const map = json as Record<string, string>;
  return map[locale.toLowerCase()] || map.en || map.es || "";
}

/** Resolve localized dropdown options, falling back to en, then es. */
export function resolveOptions(json: unknown, locale: string): string[] {
  if (!json || typeof json !== "object" || Array.isArray(json)) return [];
  const map = json as Record<string, string[]>;
  return map[locale.toLowerCase()] || map.en || map.es || [];
}

/** Split a raw dropdown option "label||value" into its parts (both equal when no "||"). */
export function parseOption(raw: string): { label: string; value: string } {
  const idx = raw.indexOf("||");
  return idx === -1 ? { label: raw, value: raw } : { label: raw.slice(0, idx), value: raw.slice(idx + 2) };
}

/** Label of the option whose value matches the stored answer; the answer itself if none matches. */
export function optionLabel(answer: string, options: string[]): string {
  for (const raw of options) {
    const { label, value } = parseOption(raw);
    if (value === answer) return label;
  }
  return answer;
}
