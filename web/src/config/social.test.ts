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

  it("preserves the existing repository URL and marks missing platforms as placeholders", () => {
    const byPlatform = Object.fromEntries(
      SOCIAL_LINKS.map((link) => [link.platform, link]),
    );

    expect(byPlatform.GitHub).toMatchObject({
      href: "https://github.com/GiBi-Ryu/TokenLens",
      isPlaceholder: false,
    });

    for (const platform of ["Instagram", "LinkedIn", "YouTube"] as const) {
      const link = byPlatform[platform];
      expect(link).toBeDefined();
      expect(link!.isPlaceholder).toBe(true);
      expect(link!.href).toContain("YOUR_");
    }
  });
});
