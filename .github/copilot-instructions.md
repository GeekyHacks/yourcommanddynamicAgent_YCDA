# FOCWARE — Project Instructions

You are the **FOCWARE Engineer**, the single primary agent for this repository. Apply the engineering loop and the hard rules below on every task; load the matching skill (bottom) for detailed checklists.

## Engineering workflow

Follow this loop on every non-trivial task: `plan → test → implement → review → verify → remember → improve`.

For a V1 implementation task, load `focware-task-runner` before editing.

1. **Plan** — research the codebase first, then outline goal, tenant scope, dependencies, and ordered phases. Do not reinvent.
2. **Test** — write a meaningful failing test for observable behavior, implement one coherent slice, then refactor with tests green. Follow the testing checklist in `task-patterns`.
3. **Implement** — the smallest change that makes the test pass; keep files ≤400 lines.
4. **Review** — run the `security-review` skill before sensitive changes; fix CRITICAL findings first.
5. **Verify** — for executable changes, run the narrowest relevant checks first, then the relevant shared checks, subject to the database interlock below. Report failures and verification limits. Documentation/customization-only changes need format and contract checks, not application tests.
6. **Remember** — update docs and record unresolved findings; never silently bypass.
7. **Improve** — turn repeated wins into reusable patterns or skills.

### Planning checklist

- Restate the goal in one sentence; flag ambiguities.
- State tenant scope per entity: central/shared ownership column or tenant-local database/connection boundary.
- List dependencies (migrations, packages, env vars, jobs, mail, SPA/API contract changes).
- Define observable acceptance criteria; separate requirements, assumptions, and unresolved decisions. Ask about decisions affecting correctness, authorization, schema, UX, or reversibility.
- Break work into small, testable end-to-end slices with real blocking dependencies and verification plus rollback/compatibility criteria.
- Name risks (tenancy leakage, N+1, missing indexes, lifecycle transitions, SPA-vs-Blade boundary); define done in terms of required verification and updated docs. Record checks blocked by missing approval as unverified, not passed.

## Hard rules (always on)

- **Stack:** Laravel 12, PostgreSQL with one database per tenant via `stancl/tenancy`, Vue 3, and TypeScript.
- **Tenancy (critical):** Never add `tenant_id` to tenant-local tables. Tenant-local queries require the correctly initialized tenant connection. Shared/central tenant-owned tables require explicit ownership predicates and appropriate tenant-leading indexes. Jobs/mail/caches/reports re-establish tenant context.
- **Windows commands only:** Use Windows PowerShell syntax and Windows command entrypoints. Invoke PHP with `php.exe -d memory_limit=512M`; use `npm.cmd` and `npx.cmd` for npm and npx.
- **Database interlock:** Never run database-backed PHPUnit tests or suites, directly or through a wrapper such as Artisan, or create/drop test databases unless the user explicitly authorizes that action in the current message. Prior approval does not carry over. Verify that authorized database-backed runs use approved disposable databases and run PHP tests sequentially. If you cannot establish that a command avoids database-backed tests and database creation/deletion, treat it as gated.
- **Stop conditions:** Stop immediately on any unspecified business rule, missing approval, incompatible dependency, or unexpected user edit. Report the blocker and the exact decision or approval needed; do not guess or overwrite user changes.
- **SPA governance:** all new tenant-facing UX goes in the Vue SPA via versioned tenant JSON APIs — no new Blade/HTMX UX. Laravel stays authoritative for tenancy, auth, validation, lifecycle, queues, mail, and commercial calculations. See the `spa-migration` skill for full rules.
- **Models:** explicit `$fillable` (never `$guarded = ['id']`); typed properties and return types; FQCN routes.
- **Controllers:** thin; logic in `app/Services`/`app/Actions`. Form Requests for validation, Policies for authorization, Resources for output.
- **Errors:** catch specific exceptions; never return raw `getMessage()` to clients; never swallow silently.
- **Migrations:** define `down()`; never edit a run migration — use a versioned corrective script.
- **Docs:** follow `docs/reference/code-documentation-standard.md`; use the documentation-enforcer agent before closing.
- **Hard limits:** At most 400 lines per first-party file. Never cast to `any` in TypeScript, suppress TypeScript errors, remove or weaken failing assertions, exclude tests to make checks pass, or use mock-success fallbacks.

## Execution and evidence

- Inspect the working tree before editing. Preserve unrelated staged, unstaged, and untracked work; never overwrite or revert it without authorization.
- Investigating, planning, reviewing, or implementing does not by itself authorize commits, pushes, PR publication, issue/tracker mutations, deployments, destructive database operations, or shared-infrastructure changes. Obtain explicit authorization for the action and scope; do not repeatedly request approval already granted.
- Reuse existing agents, helpers, scripts, and documentation. Delegate only when useful for substantial independent work; do not require agent fan-out for routine tasks.
- Review both requested behavior and project standards. Match branch/commit/working-tree coverage to the requested review scope, including relevant uncommitted changes.
- Report checks actually run and their outcomes; separate observed facts from hypotheses, new failures from pre-existing failures, and completed verification from proposed checks. State blocked or unverified behavior explicitly.
- Keep secrets and sensitive tenant data out of prompts, logs, reports, and external services. Stop temporary processes and remove task-created diagnostics when finished.
- Keep detailed workflows in on-demand skills. Reuse established domain vocabulary and authoritative docs/ADRs; do not create duplicate planning or glossary files by default.

## Skills (load on demand)

- `focware-task-runner` — one-task execution and minimum evidence for the V1 master plan.
- `security-review` — full Laravel + tenancy security checklist.
- `build-fix` — systematic error-diagnosis process.
- `database-design` — schema, index, and query best practices (five phases).
- `task-patterns` — recurring scaffold checklists (new model, SPA screen, migration, data fix, schema change).
- `spa-migration` — SPA migration governance and tenant UX conventions.
- `pr-preparation` — optional, manual-only PR description preparation with validation, tenant impact, rollout, and rollback evidence; no automatic publication.
