import type { Metadata, Viewport } from 'next'
import localFont from 'next/font/local'
import { Analytics } from '@vercel/analytics/next'
import { Providers } from '@/components/providers'
import { PrivyWalletProvider } from '@/components/providers/privy-provider'
import { PRIVY_APP_ID, PRIVY_CLIENT_ID } from '@/lib/privy/config'
import { SolanaWalletProvider } from '@/lib/solana-provider'
import './globals.css'

/**
 * Fonts are loaded from `app/fonts`, not fetched from Google at build time.
 *
 * These four families used to come from `next/font/google`, which downloads
 * them from `fonts.gstatic.com` during the build. Four families meant four
 * network fetches per build, each able to fail the whole thing with
 * `Module not found: ... internal/font/google/<family>.module.css`. It fired on
 * roughly one build in two, on a different family each time, and took down
 * GitHub Actions runs and a Vercel deployment. Vendoring the files removes the
 * dependency rather than retrying it.
 *
 * Each file is the upstream *variable* font, latin subset — the same subset the
 * previous `subsets: ['latin']` requested. One variable file covers every
 * weight the old config listed (300/400/600/800 and so on), so the declared
 * ranges below are the families' full ranges rather than a fixed list.
 *
 * All four are SIL Open Font License 1.1. Each family's own licence ships
 * beside it in `app/fonts/<Family>-OFL.txt`, verbatim, as the OFL requires.
 *
 * `fallback` is set explicitly because `next/font/local` does not derive one.
 * Without it a slow font swap reflows the page; with it the metrics are close
 * enough that the swap is barely visible.
 */

const inter = localFont({
  src: './fonts/Inter-Variable.woff2',
  variable: '--font-inter',
  weight: '100 900',
  display: 'swap',
  fallback: ['system-ui', '-apple-system', 'Segoe UI', 'Roboto', 'sans-serif'],
})

const jetbrainsMono = localFont({
  src: './fonts/JetBrainsMono-Variable.woff2',
  variable: '--font-jetbrains',
  weight: '100 800',
  display: 'swap',
  fallback: ['ui-monospace', 'SFMono-Regular', 'Menlo', 'Consolas', 'monospace'],
})

const outfit = localFont({
  src: './fonts/Outfit-Variable.woff2',
  variable: '--font-outfit',
  weight: '100 900',
  display: 'swap',
  fallback: ['system-ui', '-apple-system', 'Segoe UI', 'Roboto', 'sans-serif'],
})

const spaceGrotesk = localFont({
  src: './fonts/SpaceGrotesk-Variable.woff2',
  variable: '--font-space-grotesk',
  weight: '300 700',
  display: 'swap',
  fallback: ['system-ui', '-apple-system', 'Segoe UI', 'Roboto', 'sans-serif'],
})

const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? 'https://donate-protocol.example'

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: {
    default: 'Donate Protocol | Trade Smarter. Give Automatically.',
    template: '%s · Donate Protocol',
  },
  description:
    'A Solana-native protocol that transforms trading activity into continuous impact. Automate strategies, copy operators, and route profits to verified causes on-chain.',
  keywords: [
    'Solana', 'DeFi', 'charity', 'donation', 'trading', 'copy trading',
    'TradingView', 'Jupiter', 'agent', 'OpenClaw', 'MCP', 'impact',
  ],
  authors: [{ name: 'Donate Protocol' }],
  category: 'finance',
  openGraph: {
    title: 'Donate Protocol | Trade Smarter. Give Automatically.',
    description:
      'A Solana-native protocol that transforms trading activity into continuous impact.',
    url: siteUrl,
    siteName: 'Donate Protocol',
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Donate Protocol',
    description: 'Trade smarter. Give automatically. Solana-native impact infrastructure.',
  },
  robots: { index: true, follow: true },
}

export const viewport: Viewport = {
  themeColor: '#020617',
  width: 'device-width',
  initialScale: 1,
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  return (
    <html
      lang="en"
      className={`${inter.variable} ${jetbrainsMono.variable} ${outfit.variable} ${spaceGrotesk.variable} bg-background`}
    >
      <body className="antialiased">
        <PrivyWalletProvider appId={PRIVY_APP_ID} clientId={PRIVY_CLIENT_ID}>
          <SolanaWalletProvider>
            <Providers>{children}</Providers>
          </SolanaWalletProvider>
        </PrivyWalletProvider>
        {process.env.NODE_ENV === 'production' && <Analytics />}
      </body>
    </html>
  )
}
