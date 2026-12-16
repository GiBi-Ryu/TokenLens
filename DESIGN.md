---
name: 'TokenLens'
description: 'Unified Obsidian design tokens for TokenLens. Canonical palette lock for all /web edits.'
title: 'TokenLens'
version: 2.0.0
colors:
  canvas: '#09090B'
  sidebar: '#0B0B0D'
  well: '#0C0C0E'
  card: '#111113'
  hover: '#18181B'
  line: '#222226'
  line-strong: '#2E2E34'
  text-primary: '#FAFAFA'
  text-secondary: '#A1A1AA'
  text-muted: '#71717A'
  ok: '#10B981'
  warn: '#F59E0B'
  err: '#F43F5E'
  agent-opencode: '#38BDF8'
  agent-claude: '#F97316'
  agent-codex: '#A78BFA'
  agent-gemini: '#34D399'
  agent-terminal: '#38BDF8'
  agent-ide: '#A78BFA'
  agent-desktop: '#34D399'
  agent-autonomous: '#F59E0B'
  agent-cloud: '#71717A'
  agent-framework: '#F43F5E'
  series-input: '#52525B'
  series-cache: '#10B981'
  series-output: '#38BDF8'
  series-reasoning: '#F59E0B'
typography:
  sans: 'Inter, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif'
  mono: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
rounded:
  sm: 2px
  DEFAULT: 4px
  md: 6px
  lg: 8px
  xl: 12px
  full: 9999px
---

# TokenLens Design Tokens (Unified Obsidian)

Canonical source for every color, font, and radius used under `/web`.
Never invent values outside this file. These overrides supersede the
green-tinted Material surfaces in the Stitch reference screens.

## Surfaces and Borders

- Main canvas `canvas` `#09090B` — page background, center replay pane.
- Sidebar `sidebar` `#0B0B0D` — left session list, right inspector.
- Recessed well `well` `#0C0C0E` — table headers, search wells, scope bar, tool wells.
- Elevated card `card` `#111113` — cards, modal. Navbar `#09090B` with 1px bottom border `#222226`.
- Hover/active `hover` `#18181B` — hover and active rows, pills, palette selection.
- Hairline `line` `#222226` — default borders. Hairline strong `line-strong` `#2E2E34` — active/modal/focus.

## Text

- Primary `text-primary` `#FAFAFA`; secondary `text-secondary` `#A1A1AA`; muted `text-muted` `#71717A`.

## Semantic Accents

- Emerald `ok` `#10B981` — cache hits, ok status, heatmap intensity.
- Amber `warn` `#F59E0B` — context spikes, hot files, warnings.
- Rose `err` `#F43F5E` — failed tool calls.

## Agent Dots (6px circles in neutral bordered pills)

- OpenCode `#38BDF8` · Claude `#F97316` · Codex `#A78BFA` · Gemini `#34D399`.
- All other recognized agents reuse their category token (no new hues):
  terminal `#38BDF8` · ide `#A78BFA` · desktop `#34D399` ·
  autonomous `#F59E0B` · cloud `#71717A` · framework `#F43F5E`.
  The four agents above keep their exact original colors as overrides.
- Agent status badges use only `ok`/`warn`/`err`/line tokens:
  Active = emerald dot, Detected–unavailable = muted text + tooltip reason,
  Not installed = muted, Cloud-only = muted with `cloud` category color.

## Chart Series (legend colors must match bars 1:1)

Input `#52525B` · Cache Read `#10B981` · Output `#38BDF8` · Reasoning `#F59E0B`

## Typography and Icons

- Load Inter (UI) and JetBrains Mono (numbers/paths/code) with clean system fallbacks for offline use.
- `font-variant-numeric: tabular-nums` on every token count, cost, percentage, turn number, and timestamp.
- Icons: `lucide-react` at 1.5px stroke, fully offline. Never the Material Symbols CDN.
- Charts: Recharts only, never hardcoded inline SVGs. Radii 2/4/6/8/12/9999px; 8px spacing grid.
