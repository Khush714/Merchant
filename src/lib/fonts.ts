import { DM_Sans, Manrope } from "next/font/google";

/**
 * Self-hosted fonts. next/font inlines the @font-face and serves the font
 * files from _next/static, removing the render-blocking cross-origin
 * Google Fonts stylesheet that blocked first paint.
 */
export const dmSans = DM_Sans({
  variable: "--font-dm-sans",
  weight: ["400", "500", "600", "700"],
  subsets: ["latin"],
  display: "swap",
});

export const manrope = Manrope({
  variable: "--font-manrope",
  weight: ["400", "500", "600", "700", "800"],
  subsets: ["latin"],
  display: "swap",
});
