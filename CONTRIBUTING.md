# Contributing to `yt-research-local`

Thanks for contributing! Keep changes small, well-tested, and compatible with zero-credit local execution.

## Development Setup

Requirements: **Node.js >= 22.5** (uses built-in `node:sqlite` with FTS5).

```bash
npm install
npm run typecheck
npm run build
npm test
npm run validate
```

## Conventions

- **No stdout logging in MCP paths.** Everything inside `src/` invoked by `mcp` must keep `stdout` strictly reserved for JSON-RPC messages. Use `console.error` for diagnostics.
- **Additive SQLite migrations.** When adding columns, add them to `CREATE TABLE` and call `this.ensureColumn(...)` in `src/db/database.ts` so existing local caches upgrade cleanly.
- **Self-contained skills.** Each skill under `skills/<name>/SKILL.md` stays in one file, passes `npm run validate` with **0 errors and 0 warnings**, and labels heuristic estimates transparently.
- **Conventional Commits.** Use `feat:`, `fix:`, `docs:`, `refactor:`, `test:`, or `chore:`.

## Pull Request Checklist

- [ ] `npm run typecheck` passes
- [ ] `npm run build` succeeds
- [ ] `npm test` passes
- [ ] `npm run validate` reports 0 errors and 0 warnings
- [ ] No hardcoded user paths or API keys
