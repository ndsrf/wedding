/**
 * Prisma's own error log prints the arguments of the failed query, i.e. guest
 * names, emails and phones. Outside development both clients use this instead.
 */

/** Which call failed and why, without argument values or the database's message, which can quote them. */
export function describePrismaError(message: string): string {
  const paragraphs = message.replace(/Message: [\s\S]*/, '').trim().split(/\n\s*\n/);
  const call = paragraphs[0].split('\n')[0];
  const reason = paragraphs.length > 1 ? paragraphs[paragraphs.length - 1] : '';
  return `${call} ${reason}`.replace(/"[^"]*"/g, '"…"').replace(/\s+/g, ' ').trim();
}

export function logPrismaError(event: { message: string }): void {
  console.error('prisma:error', describePrismaError(event.message));
}
