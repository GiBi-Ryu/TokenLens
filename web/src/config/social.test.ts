import { describe, expect, it } from "vitest";
import { SOCIAL_LINKS } from "./social";

describe("SOCIAL_LINKS", () => {
  it("contains all four required platforms in order with valid https URLs", () => {
    expect(SOCIAL_LINKS.map((link) => link.platform)).toEqual([
      "GitHub",
      "Instagram",
      "LinkedIn",
      "YouTube",
    ]);
    for (const link of SOCIAL_LINKS) {
      expect(link.href.startsWith("https://")).toBe(true);
      expect(() => new URL(link.href)).not.toThrow();
    }
  });

  it("uses the configured profile URLs with no placeholders", () => {
    const byPlatform = Object.fromEntries(
      SOCIAL_LINKS.map((link) => [link.platform, link]),
    );

    expect(byPlatform).toEqual({
      GitHub: {
        platform: "GitHub",
        href: "https://github.com/GiBi-Ryu",
        isPlaceholder: false,
      },
      Instagram: {
        platform: "Instagram",
        href: "https://www.instagram.com/gibi.ryu/",
        isPlaceholder: false,
      },
      LinkedIn: {
        platform: "LinkedIn",
        href: "https://www.linkedin.com/in/chiranjibi-neupane-70abb0456/",
        isPlaceholder: false,
      },
      YouTube: {
        platform: "YouTube",
        href: "https://www.youtube.com/@GiBi-Ryu",
        isPlaceholder: false,
      },
    });

    for (const link of SOCIAL_LINKS) {
      expect(link.isPlaceholder).toBe(false);
      expect(link.href).not.toContain("YOUR_");
    }
  });
});
