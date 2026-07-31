import './globals.css';
import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { IBM_Plex_Mono, IBM_Plex_Sans } from 'next/font/google';

const sans = IBM_Plex_Sans({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-sans-loaded',
  display: 'swap',
});
const mono = IBM_Plex_Mono({
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  variable: '--font-mono-loaded',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'paylane — merchant ops',
  description:
    'Live payment lifecycle, the outbox→SNS→SQS event pipeline, settlement reconciliation, and the double-entry trial balance.',
};

export default function RootLayout({ children }: { children: ReactNode }): ReactNode {
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable}`}>
      <body
        style={
          {
            '--font-sans': `var(--font-sans-loaded), ui-sans-serif, system-ui, sans-serif`,
            '--font-mono': `var(--font-mono-loaded), ui-monospace, Menlo, monospace`,
          } as React.CSSProperties
        }
      >
        {children}
      </body>
    </html>
  );
}
