/**
 * A seated guest must be removed from their table before an admin, a planner or
 * NupciBot changes their RSVP. Free of server imports, so the UI can use it too.
 */

export interface SeatedMember {
  name: string;
  tableNumber: number | null;
}

/** `next === undefined` means the update does not touch the RSVP. */
export function isSeatedRsvpChange(
  member: { table_id?: string | null; attending?: boolean | null },
  next: boolean | null | undefined,
): boolean {
  return Boolean(member.table_id) && next !== undefined && next !== (member.attending ?? null);
}

/** Each channel says in its own language that the number is a table. */
export function describeSeated(members: SeatedMember[], format: (member: SeatedMember) => string): string {
  return members.map(format).join(', ');
}

export class SeatedRsvpError extends Error {
  constructor(readonly members: SeatedMember[]) {
    const names = describeSeated(members, (m) => `${m.name} (table ${m.tableNumber ?? '?'})`);
    super(`Remove from their table before changing the RSVP: ${names}`);
    this.name = 'SeatedRsvpError';
  }
}
