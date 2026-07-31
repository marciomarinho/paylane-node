/** @type {import('next').NextConfig} */
const nextConfig = {
  // Small runtime image for Docker: only the traced dependencies are copied into the final stage.
  output: 'standalone',
  reactStrictMode: true,
  // The dashboard is an operational view — never serve a stale render of the books.
  experimental: {
    staleTimes: { dynamic: 0, static: 0 },
  },
  // Linting is the repo-level `npm run lint` job (one flat config, type-checked rules, run in CI for
  // every workspace). Letting `next build` run a second linter with a different rule set would mean
  // two definitions of "clean" that can disagree.
  eslint: { ignoreDuringBuilds: true },
};

export default nextConfig;
