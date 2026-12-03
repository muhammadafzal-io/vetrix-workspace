import path from "node:path";
import type { NextConfig } from "next";

// Basic protections on every response. A full script CSP needs nonces and is
// added with the first deployment; these headers are safe today.
// The microphone may be used by our own pages only (microphone=(self)): never
// by other sites or frames, and the browser still asks the person first.
// It is allowed on every page, not just where it is used (the front-desk
// test console, the booking widget and the pages hosting its frame, and
// dictation on visit records), because the policy is fixed when a document
// loads: moving to a visit page from the schedule or a pet's history is a
// client-side navigation that keeps the first page's policy, so a
// visit-page-only rule blocked dictation (found 1 Dec 2026).
const sharedHeaders = (microphone: boolean) => [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: `camera=(), microphone=${microphone ? "(self)" : "()"}, geolocation=(), payment=()` },
  ...(process.env.NODE_ENV === "production"
    ? [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" }]
    : []),
];
const securityHeaders = (microphone: boolean) => [
  ...sharedHeaders(microphone),
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'" },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  async headers() {
    return [
      // The booking widget (/w/...) can be framed by the clinic's own sites:
      // middleware sets its frame-ancestors from the clinic's settings.
      { source: "/((?!w/|calls/sandbox$|sign-in$|forgot-password$|reset-password$).+)", headers: securityHeaders(true) },
      // Pages that host the widget's frame.
      { source: "/", headers: securityHeaders(true) },
      { source: "/:page(sign-in|forgot-password|reset-password)", headers: securityHeaders(true) },
      { source: "/calls/sandbox", headers: securityHeaders(true) },
      { source: "/w/:path*", headers: sharedHeaders(true) },
    ];
  },
  reactStrictMode: true,
  // No Next.js dev badge: it showed inside the booking widget's frame.
  devIndicators: false,
  // Lets a verification build use its own folder (NEXT_DIST_DIR=.next-verify)
  // so it never overwrites the files of a running `pnpm dev` server.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // Cloud Run runs a self-contained server built from this output.
  output: "standalone",
  // Trace files from the monorepo root so the workspace packages are included.
  outputFileTracingRoot: path.join(import.meta.dirname, "../.."),
  transpilePackages: ["@vetrix/domain", "@vetrix/db", "@vetrix/pack"],
  // The database driver's WebSocket library runs as plain Node code, not bundled.
  serverExternalPackages: ["ws"],
  // The admin Clinics page runs the clinic migrations: ship the SQL files with it.
  outputFileTracingIncludes: { "/admin/clinics": ["../../db/migrations/**/*.sql"] },
  // Uploads (photos, dictation, CSV imports) go through server actions. Vercel
  // caps request bodies at 4.5 MB, so the app keeps them under 4 MB
  // (lib/upload-limits.ts); this matches that cap locally.
  experimental: { serverActions: { bodySizeLimit: "4.5mb" } },
};

export default nextConfig;
