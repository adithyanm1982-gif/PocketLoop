import type { Metadata, Viewport } from 'next';
import { Plus_Jakarta_Sans } from 'next/font/google';
import './globals.css';
import { MeProvider } from '@/components/MeProvider';
import { MobileShell } from '@/components/MobileShell';

const jakarta = Plus_Jakarta_Sans({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700', '800'],
  display: 'swap',
  variable: '--font-jakarta',
});

export const metadata: Metadata = {
  title: 'Swiggy PocketLoop',
  description: 'Pooled campus food drops and weekend Dineout.',
  manifest: '/manifest.json',
  icons: { icon: '/icons/icon-192.svg', apple: '/icons/icon-192.svg' },
};

export const viewport: Viewport = { themeColor: '#FC8019', width: 'device-width', initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${jakarta.variable} ${jakarta.className}`}>
      <body className="antialiased bg-[#F0F0F5] text-[#02060C]">
        <MeProvider>
          <MobileShell>{children}</MobileShell>
        </MeProvider>
      </body>
    </html>
  );
}
