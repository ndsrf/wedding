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

/** "Ana (5), Luis (7)": names with their table number, readable in any language. */
export function describeSeated(members: SeatedMember[]): string {
  return members.map((m) => (m.tableNumber === null ? m.name : `${m.name} (${m.tableNumber})`)).join(', ');
}

export class SeatedRsvpError extends Error {
  constructor(readonly members: SeatedMember[]) {
    super(`Remove from their table before changing the RSVP: ${describeSeated(members)}`);
    this.name = 'SeatedRsvpError';
  }
}
