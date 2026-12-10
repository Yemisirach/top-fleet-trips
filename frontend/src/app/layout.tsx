import type { Metadata, Viewport } from "next";
import "./globals.css";
import PwaRegister from "@/components/PwaRegister";
//  // Removed persistent PWA prompt per user request
import FleetSync from "@/components/layout/FleetSync";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export const metadata: Metadata = {
  title: "TOP Fleet",
  description: "Fleet management dashboard — Topwater Ethiopia",
  manifest: "/manifest.webmanifest",
  applicationName: "TOP Fleet",
  appleWebApp: {
    capable: true,
    title: "TOP Fleet",
    statusBarStyle: "black-translucent",
  },
  // Next emits mobile-web-app-capable only. iPhone still needs the Apple tag
  // or Add to Home Screen opens a Safari tab instead of the app.
  other: {
    "apple-mobile-web-app-capable": "yes",
  },
  icons: {
    icon: [
      { url: "/favicon.ico" },
      { url: "/pwa-icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/pwa-icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
};

export const viewport: Viewport = {
  themeColor: "#08101d",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>
        <PwaRegister />
        {/* IosHomeHint permanently removed — PWA prompt no longer appears */}
        <FleetSync />
        {children}
      </body>
    </html>
  );
}
