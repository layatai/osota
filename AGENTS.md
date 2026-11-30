# Agent guide

Osota is a private browser desktop: a Go service (`cmd/`, `internal/`) serving a TypeScript web desktop (`web/`) over Tailscale. See `README.md` for setup and `docs/` for design specs.

## Skills

Project skills live in `.claude/skills/`. Claude Code loads them automatically; other agents should read the matching `SKILL.md` before starting.

| Skill | Read it when |
|---|---|
| [`osota-ui-app`](.claude/skills/osota-ui-app/SKILL.md) | Building or changing an app, a view, a menu command or a shortcut in `web/src` (Osota UI SDK, global menu bar, styling, data access) |
| [`osota-preview`](.claude/skills/osota-preview/SKILL.md) | Running, testing or visually checking the web desktop locally: unit tests, type check, Bun build, the mock API in `scripts/mock_server.py`, and browser checks |

## Quick commands

```bash
cd web && npx -y bun@1.3.3 test
```
```bash
cd web && npx -y -p typescript@5.9 tsc --noEmit -p .
```
```bash
cd web && npx -y bun@1.3.3 run build.ts
```

## Reference docs

- `docs/swiftui-sdk.md`: the Osota UI API, design, components and migration status.
- `docs/ui-sizing-spacing.md`: sizing, spacing and type tokens.
