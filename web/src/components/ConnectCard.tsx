import { ArrowUpRight } from "lucide-react";
import { SOCIAL_LINKS, type SocialPlatform } from "../config/social";

function BrandIcon({ platform }: { platform: SocialPlatform }) {
  const sharedProps = {
    className: "h-4 w-4 shrink-0",
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.5,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };

  switch (platform) {
    case "GitHub":
      return (
        <svg {...sharedProps}>
          <path d="M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.08-1.25-.27-2.48-1-3.5.28-1.15.28-2.35 0-3.5 0 0-1 0-3 1.5-2.64-.5-5.36-.5-8 0C6 2 5 2 5 2c-.3 1.15-.3 2.35 0 3.5A5.403 5.403 0 0 0 4 9c0 3.5 3 5.5 6 5.5-.39.49-.68 1.05-.85 1.65-.17.6-.22 1.23-.15 1.85v4" />
          <path d="M9 18c-4.51 2-5-2-7-2" />
        </svg>
      );
    case "Instagram":
      return (
        <svg {...sharedProps}>
          <rect width="20" height="20" x="2" y="2" rx="5" ry="5" />
          <path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z" />
          <line x1="17.5" x2="17.51" y1="6.5" y2="6.5" />
        </svg>
      );
    case "LinkedIn":
      return (
        <svg {...sharedProps}>
          <path d="M16 8a6 6 0 0 1 6 6v7h-4v-7a2 2 0 0 0-2-2 2 2 0 0 0-2 2v7h-4v-7a6 6 0 0 1 6-6z" />
          <rect width="4" height="12" x="2" y="9" />
          <circle cx="4" cy="4" r="2" />
        </svg>
      );
    case "YouTube":
      return (
        <svg {...sharedProps}>
          <path d="M2.5 17a24.12 24.12 0 0 1 0-10 2 2 0 0 1 1.4-1.4 49.56 49.56 0 0 1 16.2 0A2 2 0 0 1 21.5 7a24.12 24.12 0 0 1 0 10 2 2 0 0 1-1.4 1.4 49.55 49.55 0 0 1-16.2 0A2 2 0 0 1 2.5 17" />
          <path d="m10 15 5-3-5-3z" />
        </svg>
      );
  }
}

export function ConnectCard() {
  return (
    <section
      aria-label="Connect"
      className="flex h-full min-w-0 flex-col rounded-xl border border-line bg-card p-[var(--tl-card-pad)]"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-medium text-primary-text">Connect</h2>
        <span className="text-[11px] text-muted-text">Links</span>
      </div>
      <ul className="mt-2 flex flex-1 flex-col justify-between gap-1">
        {SOCIAL_LINKS.map((link) => (
          <li key={link.platform}>
            <a
              href={link.href}
              target="_blank"
              rel="noopener noreferrer"
              data-placeholder={link.isPlaceholder ? "true" : "false"}
              title={
                link.isPlaceholder
                  ? `${link.platform} placeholder — update web/src/config/social.ts`
                  : `${link.platform}: ${link.href}`
              }
              aria-label={`${link.platform}${link.isPlaceholder ? " (placeholder link)" : ""} (opens in a new tab)`}
              className="group flex items-center justify-between gap-2 rounded-lg border border-transparent bg-well px-2.5 py-1.5 text-xs text-secondary-text transition-colors duration-150 hover:border-line-strong hover:bg-hover hover:text-primary-text focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-line-strong"
            >
              <span className="flex min-w-0 items-center gap-2">
                <span className="flex shrink-0 items-center text-secondary-text transition-colors duration-150 group-hover:text-primary-text">
                  <BrandIcon platform={link.platform} />
                </span>
                <span className="truncate">{link.platform}</span>
              </span>
              <ArrowUpRight
                size={13}
                strokeWidth={1.5}
                aria-hidden="true"
                className="shrink-0 text-muted-text transition-colors duration-150 group-hover:text-secondary-text"
              />
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
