import type { Metadata, Viewport } from 'next';
import './globals.css';
import './fx.css';
import { body, display } from '@/components/swiggy-ui/fonts';
import { MeProvider } from '@/components/MeProvider';
import { MobileShell } from '@/components/MobileShell';
import { FxLayer } from '@/components/FxLayer';
import { CartBar } from '@/components/cart/CartBar';

export const metadata: Metadata = {
  title: 'Swiggy PocketLoop',
  description: 'Pooled campus food drops and weekend Dineout.',
  manifest: '/manifest.json',
  icons: { icon: '/icons/icon-192.svg', apple: '/icons/icon-192.svg' },
};

export const viewport: Viewport = { themeColor: '#FF5200', width: 'device-width', initialScale: 1, viewportFit: 'cover' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`font-sans ${body.variable} ${display.variable}`}>
      <body className="min-h-dvh antialiased">
        <a href="#main-content" className="skip-link z-skip-link">Skip to content</a>
        <MeProvider>
          <MobileShell>{children}</MobileShell>
          <CartBar />
          <FxLayer />
        </MeProvider>
      </body>
    </html>
  );
}