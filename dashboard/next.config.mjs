/** @type {import('next').NextConfig} */
const nextConfig = {
  // Small runtime image for Docker: only the traced dependencies are copied into the final stage.
  output: 'standalone',
  reactStrictMode: true,
  // The dashboard is an operational view — never serve a stale render of the books. Every route is
  // `force-dynamic`, so `dynamic` is the window that matters. (`static` only governs prerendered
  // routes — here, just the 404 — and since Next 16 cannot go below 30s.)
  experimental: {
    staleTimes: { dynamic: 0 },
  },
  // Linting is the repo-level `npm run lint` job (one flat config, type-checked rules, run in CI for
  // every workspace). Since Next 16, `next build` no longer lints at all, so there is nothing to opt
  // out of here.
};

export default nextConfig;
