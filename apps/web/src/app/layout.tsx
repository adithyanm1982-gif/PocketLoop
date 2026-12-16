import type { Metadata, Viewport } from 'next';
import './globals.css';
import { MeProvider } from '@/components/MeProvider';
import { MobileShell } from '@/components/MobileShell';

export const metadata: Metadata = {
  title: 'Swiggy PocketLoop',
  description: 'Pooled campus food drops and weekend Dineout.',
  manifest: '/manifest.json',
  icons: { icon: '/icons/icon-192.svg', apple: '/icons/icon-192.svg' },
};

export const viewport: Viewport = { themeColor: '#FC8019', width: 'device-width', initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="font-sans">
      <body className="min-h-dvh antialiased bg-[#E9EAF0] text-[#02060C]">
        <MeProvider>
          <MobileShell>{children}</MobileShell>
        </MeProvider>
      </body>
    </html>
  );
}
