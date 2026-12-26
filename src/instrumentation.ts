/**
 * Next.js Instrumentation Hook
 * This file is automatically called by Next.js when the server starts.
 * Using @vercel/otel for stable Next.js 15 tracing.
 */

export async function register() {
  console.log('[Server] Registering instrumentation with @vercel/otel...');
  
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { registerOTel, OTLPHttpProtoTraceExporter } = await import('@vercel/otel');
    const { PrismaInstrumentation } = await import('@prisma/instrumentation');
    const { UndiciInstrumentation } = await import('@opentelemetry/instrumentation-undici');
    const { SanitizingSpanProcessor, contentFreeTelemetry, errorClass, traceExportSettings } = await import(
      '@/lib/ai/agent/tracing'
    );

    // Traces go to HyperDX when HYPERDX_API_KEY is set;
    // OTEL_EXPORTER_OTLP_ENDPOINT overrides the destination.
    const { exporter, otlpHeaders } = traceExportSettings(process.env);
    if (otlpHeaders) process.env.OTEL_EXPORTER_OTLP_HEADERS = otlpHeaders;

    registerOTel({
      serviceName: 'wedding-management-app',
      instrumentations: [
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        new PrismaInstrumentation() as any,
        // Tracing the exporter's own requests would feed spans back into it.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        new UndiciInstrumentation({ ignoreRequestHook: (req) => req.path.endsWith('/v1/traces') }) as any,
      ],
      // The sanitizer must stay first: it rewrites spans before "auto" exports them.
      spanProcessors: [new SanitizingSpanProcessor(), 'auto'],
      ...(exporter && { traceExporter: new OTLPHttpProtoTraceExporter(exporter) }),
    });

    console.log('[Server] ✓ @vercel/otel initialized with Prisma and Undici tracing');

    // AI SDK calls emit no spans until an integration is registered.
    try {
      const { registerTelemetry } = await import('ai');
      const { OpenTelemetry } = await import('@ai-sdk/otel');
      registerTelemetry(contentFreeTelemetry(new OpenTelemetry()));
    } catch (error) {
      console.error('[Server] ✗ AI telemetry registration failed:', errorClass(error));
    }

    // Startup migrations
    try {
      const { runStartupMigrations } = await import('@/lib/db/migrationManager');
      console.log('[Server] Initializing application...');
      await runStartupMigrations();
      console.log('[Server] ✓ Application initialization complete');
    } catch (error) {
      console.error('[Server] ✗ Application initialization failed:', error);
    }

    // Flush RSVP page caches and admin wedding caches so any stale Redis entries
    // from before a schema-changing deploy are never served with missing fields.
    try {
      const { flushAllWeddingPageCaches } = await import('@/lib/cache/rsvp-page');
      await flushAllWeddingPageCaches();
    } catch (error) {
      console.error('[RSVP Cache] Failed to flush on startup:', error);
    }
    try {
      const { invalidateCachePattern } = await import('@/lib/cache/redis');
      await invalidateCachePattern('wedding:admin:*');
      console.log('[Admin Cache] ✓ All admin wedding cache entries flushed');
    } catch (error) {
      console.error('[Admin Cache] Failed to flush on startup:', error);
    }

    // Alert processor — non-Vercel environments
    // On Vercel the cron job at /api/cron/alerts fires every minute.
    // On docker/standard/cloudflare we spin up an in-process scheduler instead.
    try {
      const { getPlatformOptimization } = await import('@/lib/platform/config');
      const platform = getPlatformOptimization();

      if (platform !== 'vercel') {
        const { runCronJobs } = await import('@/lib/cron/runner');

        // Run once on startup to flush any pending deliveries from before restart
        runCronJobs().catch((err) =>
          console.error('[Alerts] Startup run error:', err),
        );

        // Then run every 60 seconds
        const INTERVAL_MS = 60_000;
        let running = false;

        setInterval(async () => {
          if (running) return;
          running = true;
          try {
            await runCronJobs();
          } catch (err) {
            console.error('[Alerts] Scheduler error:', err);
          } finally {
            running = false;
          }
        }, INTERVAL_MS);

        console.log(`[Alerts] ✓ In-process scheduler started (platform=${platform}, interval=60s)`);
      } else {
        console.log('[Alerts] ✓ Vercel cron mode — scheduler not started');
      }
    } catch (error) {
      console.error('[Alerts] Failed to start scheduler:', error);
    }

    // Vector DB seeding
    try {
      const { isVectorEnabled, vectorPrisma } = await import('@/lib/db/vector-prisma');
      if (isVectorEnabled() && vectorPrisma) {
        const { PLATFORM_DOCS_ADMIN_TOTAL, PLATFORM_DOCS_PLANNER_TOTAL } = await import('@/lib/ai/nupcibot');
        const { createHash } = await import('crypto');
        const { ingestTextContent } = await import('@/lib/ai/ingestion');

        // Clean up legacy unified docs if they exist
        await vectorPrisma.documentChunk.deleteMany({
          where: { sourceName: 'system-platform-docs' }
        }).catch(() => {});

        const docs = [
          { role: 'admin', text: PLATFORM_DOCS_ADMIN_TOTAL, source: 'system-platform-docs-admin' },
          { role: 'planner', text: PLATFORM_DOCS_PLANNER_TOTAL, source: 'system-platform-docs-planner' },
        ];

        for (const doc of docs) {
          const contentHash = createHash('md5').update(doc.text).digest('hex');

          // Always try to fetch to check existence and metadata
          const rows = await vectorPrisma.$queryRawUnsafe<{ metadata: { contentHash?: string; role?: string } }>(
            `SELECT metadata FROM document_chunks WHERE "sourceName" = $1 LIMIT 1`,
            doc.source,
          );

          const existingHash = rows?.[0]?.metadata?.contentHash;
          const existingRole = rows?.[0]?.metadata?.role;

          if (existingHash === contentHash && existingRole === doc.role) {
            console.log(`[VectorDB] ${doc.source} already up to date`);
          } else {
            console.log(`[VectorDB] Seeding/Updating ${doc.source}...`);
            // Explicitly delete existing for this source to ensure clean role-metadata replacement
            await vectorPrisma.documentChunk.deleteMany({ where: { sourceName: doc.source } });
            
            await ingestTextContent({
              text: doc.text,
              sourceName: doc.source,
              docType: 'SYSTEM_MANUAL',
              fullUrl: `${process.env.APP_URL || 'https://nupci.com'}/docs`,
              metadata: { contentHash, role: doc.role },
            });
            console.log(`[VectorDB] ✓ ${doc.source} seeded`);
          }
        }
      }
    } catch (error) {
      console.error('[VectorDB] Failed to seed platform docs:', error);
    }
  }
}
