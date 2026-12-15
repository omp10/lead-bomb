import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { Providers } from '@/components/providers';
import { BrandingProvider } from '@/lib/branding';
import { getBranding } from '@/lib/server/branding';
import './globals.css';

// The name and logo come from the API at run time, so no page may be prerendered without them.
export const dynamic = 'force-dynamic';

const BUILT_IN_LOGO = '/brand/appzeto-logo.png';

export async function generateMetadata(): Promise<Metadata> {
  const { name, logoUrl } = await getBranding();
  return {
    title: { default: `${name} AI`, template: `%s · ${name} AI` },
    description: `${name} AI sales and business development console`,
    robots: { index: false, follow: false },
    icons: logoUrl === BUILT_IN_LOGO ? { icon: '/brand/appzeto-icon.png', apple: '/brand/appzeto-apple-icon.png' } : logoUrl ? { icon: logoUrl } : undefined,
  };
}

// Applies the saved theme before first paint, so dark mode never flashes white.
const themeScript = `try{var t=localStorage.getItem('az-theme');if(t==='dark'||(!t&&matchMedia('(prefers-color-scheme: dark)').matches))document.documentElement.classList.add('dark')}catch(e){}`;

export default async function RootLayout({ children }: { children: ReactNode }) {
  const branding = await getBranding();
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body className="min-h-dvh font-sans">
        <BrandingProvider value={branding}>
          <Providers>{children}</Providers>
        </BrandingProvider>
      </body>
    </html>
  );
}
