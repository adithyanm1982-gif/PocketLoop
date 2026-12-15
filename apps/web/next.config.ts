import type { NextConfig } from 'next';

const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

const config: NextConfig = {
  reactStrictMode: true,
  // Hide the floating Next.js "N" dev badge during demos.
  devIndicators: false,
  transpilePackages: ['@pocketloop/shared'],
  // OAUTH_REDIRECT_URI points at the web origin; the API handles the callback and sets the session cookie.
  async rewrites() {
    return [{ source: '/callback', destination: `${apiUrl}/callback` }];
  },
};

export default config;
