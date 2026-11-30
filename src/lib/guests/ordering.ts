/**
 * Guest Ordering
 *
 * The single definition of how families and members are ordered, shared by the
 * guest list, the names grid and the Excel export. No server dependencies.
 */

// Spanish collation: accents and case do not separate names, while ñ stays a letter after n
const ignoringAccents = new Intl.Collator('es', { sensitivity: 'base', numeric: true });

/** Compare two names so that "Ángela" and "Angela" count as the same name. */
export function compareNames(a: string, b: string): number {
  return ignoringAccents.compare(a.trim(), b.trim());
}

/**
 * Sort families by name, ignoring accents and case. This happens here rather
 * than in the database, whose collation may place "Á" after "Z".
 */
export function sortByName<T extends { id: string; name: string }>(items: T[]): T[] {
  return items.slice().sort((a, b) => compareNames(a.name, b.name) || a.id.localeCompare(b.id));
}

/**
 * Order of the members within a family. The id breaks ties between members
 * that share a creation time, so every screen shows them the same way.
 */
export const MEMBER_ORDER: Array<{ created_at: 'asc' } | { id: 'asc' }> = [
  { created_at: 'asc' },
  { id: 'asc' },
];

/**
 * Creation time for the member at `index` of a batch. Rows inserted together
 * would otherwise share one timestamp and lose the order they were entered in.
 */
export function memberCreatedAt(batchStart: Date, index: number): Date {
  return new Date(batchStart.getTime() + index);
}
