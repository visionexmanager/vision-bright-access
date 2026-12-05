# Visionex AI Development Instructions

These rules apply to every AI coding agent working in this repository.

## Project context

- Product: Visionex, a multilingual global platform.
- Repository: `visionexmanager/vision-bright-access`.
- Default branch: `main`.
- Production site: `https://visionex.app`.
- Stack: Vite, React, TypeScript, Supabase, GitHub Actions, and a VPS deployment webhook.
- The primary user is blind. Preserve keyboard navigation, screen-reader semantics, focus behavior, accessible names, and clear error/status announcements.

## Required workflow

1. In Codex/Work shells, run `source scripts/codex-tools.sh` first. This gives npm a writable cache and installs the pinned, checksum-verified GitHub CLI when the base image does not include it.
2. Start from the latest `origin/main`.
3. Never commit or push directly to `main`.
4. Use a focused branch with an `agent/`, `codex/`, or `claude/` prefix.
5. Keep each change scoped to the user's request. Do not modify unrelated user work.
6. Run the relevant validation before opening a pull request.
7. Open a pull request into `main`; do not merge until required checks pass.
8. Production deployment runs automatically only after CI succeeds on `main`.

## Validation

For application changes, run at minimum:

```bash
npm ci
npx tsc -b --noEmit
npm test
npm run lint
npm run build
```

Use `tsc -b`, not a bare `npx tsc --noEmit`. The root `tsconfig.json` is a solution-style config with `"files": []` and project references, so a bare `tsc --noEmit` type-checks nothing and always passes. `tsc -b` builds the referenced `tsconfig.app.json` and `tsconfig.node.json` and is the only command that actually checks application code.

If a repository check is intentionally narrower, explain why in the pull request. Add or update tests for behavior changes. Do not claim success without reporting the commands actually run and their results.

## Supabase

- Treat `supabase/config.toml`, migrations, Edge Functions, and generated database types as production-sensitive.
- Add schema changes as new timestamped migration files; never rewrite migration history that may already be deployed.
- Make migrations idempotent and preserve existing data.
- Review row-level security, authentication, storage policies, and service-role boundaries for every database change.
- Never expose service-role keys, database passwords, access tokens, webhook secrets, or private credentials in code, logs, commits, issues, or chat.
- Client-side code may use only the public Supabase URL and publishable/anon key.
- Confirm migrations and Edge Functions deploy successfully through GitHub Actions after merge.

## Deployment and CI

- Do not bypass, weaken, or remove the CI gate.
- Do not manually deploy untested commits.
- Preserve manual `workflow_dispatch` as a recovery path.
- Changes to `.github/workflows/`, deployment scripts, VPS hooks, or `infra/stream-proxy/` require explicit validation and a clear pull-request explanation.
- Treat warnings separately from failures, but record important deprecations for follow-up.

## Accessibility and internationalization

- All interactive controls must be reachable and usable with a keyboard.
- Preserve visible focus indicators, logical focus order, semantic HTML, accessible labels, and screen-reader announcements.
- Never rely only on color, icons, hover, drag-and-drop, or pointer interaction.
- Preserve right-to-left behavior and Arabic translations; add English and Arabic copy for new user-facing text unless the feature defines broader language coverage.
- Keep error messages actionable and status changes announced appropriately.

## Security and product integrity

- Prefer legal, licensed, or officially provided content and streams.
- Validate external URLs and untrusted input.
- Do not weaken authorization, billing, KYC, payment, rate-limit, or anti-abuse controls to make a test pass.
- Preserve atomic VX balance operations and safe refund behavior.
- Do not invent production data, credentials, deployment results, or test outcomes.

## Repository specifics

These contracts are enforced by tests but are easy to miss when adding features.

- **Arcade games are registered in four places.** A new game needs an `ARCADE_GAMES` entry in `src/features/arcade/catalog.ts`, a `lazyWithRetry` import and `<Route>` in `src/App.tsx`, a loader in `src/features/arcade/core/gameLoaders.ts`, and a source path in `src/features/arcade/upgrade/gameUpgradeAudit.ts`. The last two are slug-keyed maps, so a missing key yields `undefined` rather than an error — the build and lint stay green and only the unit suites catch it. Cover art needs no registration; `visualRegistry.ts` derives cover, thumbnail, and background from `game.image`.
- **The Service Center is catalog-driven.** Add services to `src/features/servicecenter/catalog.ts`, never to the page JSX.
- **Translations cover 20 locales.** `src/i18n/` holds `ar`, `bn`, `de`, `en`, `es`, `fa`, `fr`, `hi`, `id`, `it`, `ja`, `ko`, `nl`, `pl`, `pt`, `ru`, `tr`, `ur`, `vi`, and `zh`, all at full key parity. Add every new key to all twenty files, not just `en` and `ar`.
- **`LanguageContext` rewrites rendered DOM text by matching English strings.** Substring matches can corrupt unrelated text, so verify user-facing changes in a non-English locale in a browser, not only in the dictionary files.

## Collaboration

- Before editing, inspect the current branch, working tree, relevant files, and recent changes.
- If another agent or the user has overlapping uncommitted work, stop and resolve the overlap instead of overwriting it.
- Use concise commit messages and pull-request descriptions that state what changed, why, user impact, validation, and deployment considerations.
- When handing off, report the branch, commit, pull request, checks, deployment state, and any remaining risk.
