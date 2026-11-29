import type { NextConfig } from "next";

const apiPort = process.env.API_PORT ?? "3001";

const nextConfig: NextConfig = {
  agentRules: false,
  experimental: {
    // Dev only: Turbopack's on-disk dev cache (.next/dev/cache) once kept
    // serving a globals.css from before the status tokens were added, so the
    // status glyphs and timeline dots vanished on every screen while the
    // source was correct. Compile from source on each dev start instead.
    turbopackFileSystemCacheForDev: false,
  },
  // Dev only: Next.js 16 blocks dev-server requests (HMR, dev assets) from
  // origins other than localhost. The workspace is always opened through its
  // Replit dev URL, so allow exactly that hostname.
  allowedDevOrigins: process.env.REPLIT_DEV_DOMAIN
    ? [process.env.REPLIT_DEV_DOMAIN]
    : [],
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async rewrites() {
    return [
      {
        source: "/api/:path*",
        destination: `http://localhost:${apiPort}/api/:path*`,
      },
    ];
  },
};

export default nextConfig;
