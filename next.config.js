const createNextIntlPlugin = require('next-intl/plugin');

/**
 * jsdom, which sanitizes HTML on the server, loads lru-cache through packages
 * where Node 22+ picks its ESM build. The file tracer only sees the CommonJS one
 * and leaves the ESM file out of Vercel and standalone bundles, so name it here.
 */
function lruCacheFilesOfJsdom() {
  const { createRequire } = require('module');
  const path = require('path');
  const fromJsdom = createRequire(require.resolve('jsdom'));
  return ['cssstyle', '@asamuzakjp/dom-selector'].map((name) => {
    const file = createRequire(fromJsdom.resolve(name)).resolve('lru-cache');
    return `./${path.relative(__dirname, file)}`;
  });
}

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Enable standalone output for Docker/self-hosted deployment only.
  // Vercel handles its own bundling; setting this on Vercel breaks routing.
  ...(process.env.DEPLOYMENT_TARGET === 'docker' ? { output: 'standalone' } : {}),
  // Security and performance
  poweredByHeader: false,
  // Disable compression if behind Cloudflare (let Cloudflare handle it)
  compress: process.env.PLATFORM_OPTIMIZATION !== 'cloudflare',
  compiler: {
    // Remove console logs in production for performance, except for important system logs
    removeConsole: process.env.NODE_ENV === 'production' ? {
      exclude: ['error', 'warn', 'log'], // We actually want to see [Migration] and [Server] logs
    } : false,
  },
  experimental: {
    serverActions: {
      bodySizeLimit: '5mb',
    },
    // Automatically optimize imports from these packages
    optimizePackageImports: ['lucide-react', 'xlsx', 'zod'],
  },
  // Exclude packages from server-side bundling to avoid ESM/CJS conflicts
  serverExternalPackages: ['@exodus/bytes', 'pdf-parse', 'pdfjs-dist', '@napi-rs/canvas', 'twilio', 'sharp'],
  outputFileTracingIncludes: { '/**': lruCacheFilesOfJsdom() },
  // Optional: Ignore OpenTelemetry warnings in webpack
  webpack: (config, { isServer }) => {
    if (isServer) {
      config.ignoreWarnings = [{ module: /opentelemetry/ }];
    }
    // unzipper (via exceljs) requires the AWS SDK only to open zips stored in S3,
    // which we never do. It is not installed, so stub it out for the bundler.
    config.resolve.alias['@aws-sdk/client-s3'] = false;
    return config;
  },
  env: {
    // Automatically enable Facebook login if credentials are provided
    // Can be manually overridden by setting NEXT_PUBLIC_FACEBOOK_ENABLED in .env
    NEXT_PUBLIC_FACEBOOK_ENABLED: process.env.NEXT_PUBLIC_FACEBOOK_ENABLED || (process.env.FACEBOOK_CLIENT_ID && process.env.FACEBOOK_CLIENT_SECRET ? 'true' : 'false'),
  },
  images: {
    minimumCacheTTL: 60,
    remotePatterns: [
      {
        protocol: 'https',
        hostname: '**',
      },
    ],
  },
  async headers() {
    // Build Content-Security-Policy directives
    // - unsafe-inline required for Next.js hydration scripts and Tailwind inline styles
    // - unsafe-eval required for Next.js dev mode source maps (omitted in production)
    const scriptSrcDirectives = [
      "'self'",
      "'unsafe-inline'",
      // Google OAuth, reCAPTCHA
      'https://accounts.google.com',
      'https://www.google.com',
      'https://www.gstatic.com',
      // Facebook OAuth
      'https://connect.facebook.net',
      // AMP runtime
      'https://cdn.ampproject.org',
      // Vercel Analytics / Speed Insights
      'https://va.vercel-scripts.com',
      'https://vitals.vercel-insights.com',
      // Arcade & Vimeo
      'https://demo.arcade.software',
      'https://player.vimeo.com',
      'https://f.vimeocdn.com',
      // Crisp live chat
      'https://client.crisp.chat',
      // Spotify embed iframe API
      'https://open.spotify.com',
      'https://embed-cdn.spotifycdn.com',
    ];
    if (process.env.NODE_ENV !== 'production') {
      scriptSrcDirectives.push("'unsafe-eval'");
    }

    const cspDirectives = [
      "default-src 'self'",
      `script-src ${scriptSrcDirectives.join(' ')}`,
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://client.crisp.chat",
      "font-src 'self' https://fonts.gstatic.com data: https://client.crisp.chat",
      "img-src 'self' data: blob: https: https://demo.arcade.software https://*.vimeo.com https://*.vimeocdn.com https://*.vercel-storage.com https://image.crisp.chat https://storage.crisp.chat",
      "connect-src 'self' https: wss://api.liveblocks.io wss://client.relay.crisp.chat https://demo.arcade.software https://*.vimeo.com https://*.vercel-storage.com https://client.crisp.chat https://storage.crisp.chat",
      "media-src 'self' https://*.vercel-storage.com https://cdn.nupci.com",
      "frame-src 'self' https://accounts.google.com https://www.facebook.com https://www.google.com https://demo.arcade.software https://player.vimeo.com https://vimeo.com https://open.spotify.com",
      "frame-ancestors 'self'",
      "form-action 'self' https://accounts.google.com https://www.facebook.com",
      "base-uri 'self'",
      "object-src 'none'",
      "worker-src 'self' blob:",
    ].join('; ');

    const headers = [
      {
        // Every route except the TresCorcheas provider page (see below)
        source: '/:path((?!providers/TresCorcheas(?:/|$)).*)',
        headers: [
          {
            key: 'Content-Security-Policy',
            value: cspDirectives,
          },
          {
            key: 'X-DNS-Prefetch-Control',
            value: 'on',
          },
          {
            key: 'X-Content-Type-Options',
            value: 'nosniff',
          },
          {
            key: 'X-XSS-Protection',
            value: '1; mode=block',
          },
          {
            key: 'Referrer-Policy',
            value: 'strict-origin-when-cross-origin',
          },
        ],
      },
    ];

    // Add HSTS and other production headers
    if (process.env.NODE_ENV === 'production') {
      headers[0].headers.push({
        key: 'Strict-Transport-Security',
        value: 'max-age=31536000; includeSubDomains; preload',
      });
    }

    // Platform-specific headers
    if (process.env.PLATFORM_OPTIMIZATION === 'cloudflare') {
      // Optimizations for Cloudflare Zero Trust
      headers[0].headers.push({
        key: 'Cache-Control',
        value: 'public, s-maxage=31536000, stale-while-revalidate=59',
      });
      // NupciBot approvals belong to one signed-in person. The last match wins.
      for (const source of ['/nupcibot/approvals/:path*', '/api/nupcibot/:path*']) {
        headers.push({ source, headers: [{ key: 'Cache-Control', value: 'private, no-store' }] });
      }
    }

    if (process.env.PLATFORM_OPTIMIZATION === 'vercel') {
      // Vercel CDN caching for the two guest-facing hot paths.
      //
      // /inv/  – short URL resolver.  Codes are permanent so we cache for the
      //          full SHORT_URL_CACHE_TTL_HOURS window (default 24 h).
      //          stale-while-revalidate lets Vercel serve the cached page
      //          while silently regenerating it in the background, so guests
      //          never wait for a cold render after the TTL expires.
      const shortUrlTtlSeconds = (Number(process.env.SHORT_URL_CACHE_TTL_HOURS) || 24) * 3600;
      headers.push({
        source: '/inv/:initials/:shortCode',
        headers: [
          {
            key: 'Cache-Control',
            value: `public, s-maxage=${shortUrlTtlSeconds}, stale-while-revalidate=${shortUrlTtlSeconds}`,
          },
        ],
      });

      // /rsvp/ – RSVP page.  Cached for RSVP_CACHE_TTL_HOURS (default 1 h).
      //          On-demand revalidation via revalidatePath() keeps the cache
      //          fresh whenever an admin updates the template or wedding data.
      const rsvpTtlSeconds = (Number(process.env.RSVP_CACHE_TTL_HOURS) || 1) * 3600;
      headers.push({
        source: '/rsvp/:token',
        headers: [
          {
            key: 'Cache-Control',
            value: `public, s-maxage=${rsvpTtlSeconds}, stale-while-revalidate=${rsvpTtlSeconds}`,
          },
        ],
      });
    }

    // The TresCorcheas provider page embeds Spotify's IFrame API, whose script
    // (embed-cdn.spotifycdn.com) calls eval(). Allow 'unsafe-eval' on that
    // single static page only; every other route keeps the strict policy.
    const evalCspDirectives = cspDirectives.replace(
      /script-src [^;]*/,
      (m) => (m.includes("'unsafe-eval'") ? m : `${m} 'unsafe-eval'`),
    );
    headers.push({
      source: '/providers/TresCorcheas/:path*',
      headers: headers[0].headers.map((h) =>
        h.key === 'Content-Security-Policy' ? { ...h, value: evalCspDirectives } : h,
      ),
    });

    return headers;
  },
  async rewrites() {
    return {
      beforeFiles: [
        {
          source: '/uploads/:path*',
          destination: '/api/uploads/:path*',
        },
      ],
    };
  },
}

module.exports = withNextIntl(nextConfig);
