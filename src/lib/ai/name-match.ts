/**
 * How NupciBot matches the family and member names it is given against the
 * stored ones: case, accents and repeated spaces never matter.
 *
 * Done in memory because the database has no unaccent extension. A wedding has
 * at most a few hundred families, so reading their names is cheap.
 */

export function normalizeName(value: string): string {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/** Substring match, as used for family names. */
export function nameContains(name: string, query: string): boolean {
  const wanted = normalizeName(query);
  return wanted !== '' && normalizeName(name).includes(wanted);
}

/**
 * The members a name may refer to: those with that full name if there are any,
 * otherwise those whose name has it as whole words. More than one result means
 * the name is ambiguous.
 */
export function matchMembers<T extends { name: string }>(members: T[], query: string): T[] {
  const wanted = normalizeName(query);
  if (wanted === '') return [];
  const full = members.filter((m) => normalizeName(m.name) === wanted);
  // Two names may differ only by accents: the one written exactly wins.
  const literal = full.filter((m) => m.name.toLowerCase() === query.toLowerCase());
  if (literal.length === 1) return literal;
  if (full.length > 0) return full;
  return members.filter((m) => ` ${normalizeName(m.name)} `.includes(` ${wanted} `));
}
