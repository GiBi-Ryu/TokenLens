// Centralized social profile configuration. Replace any placeholder URLs before public release.

export type SocialPlatform = "GitHub" | "Instagram" | "LinkedIn" | "YouTube";

export interface SocialLink {
  platform: SocialPlatform;
  href: string;
  isPlaceholder: boolean;
}

/**
 * Existing repository URL from launchers/install.sh and launchers/tokenlens.sh
 * is preserved for GitHub. The remaining platforms are explicit placeholders
 * until real profile URLs are provided.
 */
export const SOCIAL_LINKS: readonly SocialLink[] = [
  {
    platform: "GitHub",
    href: "https://github.com/GiBi-Ryu/TokenLens",
    isPlaceholder: false,
  },
  {
    platform: "Instagram",
    href: "https://instagram.com/YOUR_INSTAGRAM_HANDLE",
    isPlaceholder: true,
  },
  {
    platform: "LinkedIn",
    href: "https://linkedin.com/in/YOUR_LINKEDIN_HANDLE",
    isPlaceholder: true,
  },
  {
    platform: "YouTube",
    href: "https://youtube.com/@YOUR_YOUTUBE_CHANNEL",
    isPlaceholder: true,
  },
] as const;
