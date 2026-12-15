# TokenLens Project Rules

## Frontend Design

- Always read `DESIGN.md` before editing anything under `/web`.
- Never invent colors, fonts, or radii outside `DESIGN.md`.
- Use Recharts for all charts. Never hardcode inline SVGs.

## Data Access and Safety

- All database and file adapters must stay strictly read-only. Never write to, migrate, or mutate source session databases, logs, or transcript files.
- Never mix mock-data logic into production parsers. Mock data must stay isolated from the real OpenCode, Claude Code, Codex CLI, and Gemini CLI adapters.

## Workspace Conventions

- Import shared data shapes from `/shared` instead of redefining them.
- Run `npm run typecheck` after changing TypeScript code.
