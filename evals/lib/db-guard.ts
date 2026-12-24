/** The evals write to the database, so they only run against one that is safe to write to. */

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export function assertSafeDatabase(env: Record<string, string | undefined> = process.env): void {
  if (env.NODE_ENV === 'production') {
    throw new Error('The evals refuse to run with NODE_ENV=production.');
  }
  if (!env.DATABASE_URL) {
    throw new Error('The evals need DATABASE_URL to point to a migrated local PostgreSQL database.');
  }
  if (env.EVALS_ALLOW_REMOTE_DB === '1') return;

  let url: URL;
  try {
    url = new URL(env.DATABASE_URL);
  } catch {
    throw new Error('DATABASE_URL is not a valid URL.');
  }
  // node-postgres lets ?host= override the host of the URL.
  const hosts = [url.hostname, ...url.searchParams.getAll('host')];
  if (!hosts.every((host) => LOCAL_HOSTS.has(host))) {
    throw new Error(
      'The evals write test data and DATABASE_URL is not on localhost. ' +
        'Set EVALS_ALLOW_REMOTE_DB=1 only if that database holds nothing of value.',
    );
  }
}
