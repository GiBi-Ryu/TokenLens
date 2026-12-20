// Centralized social profile configuration.

export type SocialPlatform = "GitHub" | "Instagram" | "LinkedIn" | "YouTube";

export interface SocialLink {
  platform: SocialPlatform;
  href: string;
  isPlaceholder: boolean;
}

/** Canonical public profile URLs for the social Connect links. */
export const SOCIAL_LINKS: readonly SocialLink[] = [
  {
    platform: "GitHub",
    href: "https://github.com/GiBi-Ryu",
    isPlaceholder: false,
  },
  {
    platform: "Instagram",
    href: "https://www.instagram.com/gibi.ryu/",
    isPlaceholder: false,
  },
  {
    platform: "LinkedIn",
    href: "https://www.linkedin.com/in/chiranjibi-neupane-70abb0456/",
    isPlaceholder: false,
  },
  {
    platform: "YouTube",
    href: "https://www.youtube.com/@GiBi-Ryu",
    isPlaceholder: false,
  },
] as const;
