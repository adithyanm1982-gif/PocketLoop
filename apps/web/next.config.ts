import type { NextConfig } from 'next';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';
// NEXT_PUBLIC_* is inlined at build time: on Render an unset value would silently bake localhost into the bundle.
if (process.env.RENDER && !process.env.NEXT_PUBLIC_API_URL) throw new Error('NEXT_PUBLIC_API_URL must be set on the Render web service (its build-time value is baked in)');
const workspaceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const config: NextConfig = {
  reactStrictMode: true,
  outputFileTracingRoot: workspaceRoot,
  turbopack: { root: workspaceRoot },
  // Hide the floating Next.js "N" dev badge during demos.
  devIndicators: false,
  transpilePackages: ['@pocketloop/shared'],
  // OAUTH_REDIRECT_URI points at the web origin; the API handles the callback and sets the session cookie.
  async rewrites() {
    return [{ source: '/callback', destination: `${apiUrl}/callback` }];
  },
};

export default config;
