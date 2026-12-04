import type { NextConfig } from "next";
import { withSentryConfig } from "@sentry/nextjs";
import bundleAnalyzer from "@next/bundle-analyzer";
import { env } from "./src/lib/config/env";

const withBundleAnalyzer = bundleAnalyzer({
  enabled: process.env.ANALYZE === "true" || process.env.ANALYZE === "client" || process.env.ANALYZE === "server",
});

function buildImageRemotePatterns(): NonNullable<NonNullable<NextConfig["images"]>["remotePatterns"]> {
  const patterns: NonNullable<NonNullable<NextConfig["images"]>["remotePatterns"]> = [
    { protocol: "https", hostname: "*.supabase.co" },
    { protocol: "https", hostname: "*.r2.dev" },
    { protocol: "http", hostname: "localhost" },
    { protocol: "https", hostname: "localhost" },
  ];

  const configuredUrls = [env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_R2_PUBLIC_URL];
  for (const rawUrl of configuredUrls) {
    if (!rawUrl) continue;
    try {
      const parsed = new URL(rawUrl);
      const protocol = parsed.protocol === "http:" ? "http" : "https";
      const alreadyPresent = patterns.some(
        (p) => !(p instanceof URL) && p.hostname === parsed.hostname && p.protocol === protocol
      );
      if (!alreadyPresent) {
        patterns.push({
          protocol,
          hostname: parsed.hostname,
          ...(parsed.port ? { port: parsed.port } : {}),
        });
      }
    } catch {
      // Ignore invalid optional URL
    }
  }

  return patterns;
}

const nextConfig: NextConfig = {
  images: {
    remotePatterns: buildImageRemotePatterns(),
    formats: ["image/avif", "image/webp"],
  },
  outputFileTracingRoot: process.cwd(),

  compiler: {
    removeConsole: process.env.NODE_ENV === 'production' ? { exclude: ['error', 'warn'] } : false,
  },

  experimental: {
    serverActions: {
      bodySizeLimit: '25mb',
    },
  },

  poweredByHeader: false,
  compress: true,
  turbopack: {},

  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          {
            key: 'X-Content-Type-Options',
            value: 'nosniff',
          },
          {
            key: 'X-Frame-Options',
            value: 'DENY',
          },
          {
            key: 'Strict-Transport-Security',
            value: 'max-age=31536000; includeSubDomains',
          },
          {
            key: 'Referrer-Policy',
            value: 'strict-origin-when-cross-origin',
          },
          {
            key: 'Permissions-Policy',
            value: 'camera=(), microphone=(), geolocation=()',
          },
        ],
      },
    ];
  },

  ...(env.NODE_ENV === 'production' && process.platform !== 'win32' && {
    output: 'standalone',
  }),
};

const hasSentryAuthToken = Boolean(process.env.SENTRY_AUTH_TOKEN);

export default withSentryConfig(withBundleAnalyzer(nextConfig), {
  org: process.env.SENTRY_ORG,
  project: process.env.SENTRY_PROJECT,
  authToken: process.env.SENTRY_AUTH_TOKEN,
  silent: !process.env.CI,
  telemetry: false,
  sourcemaps: {
    disable: !hasSentryAuthToken,
    deleteSourcemapsAfterUpload: true,
  },
  release: {
    create: hasSentryAuthToken,
  },
  bundleSizeOptimizations: {
    excludeDebugStatements: true,
  },
});
