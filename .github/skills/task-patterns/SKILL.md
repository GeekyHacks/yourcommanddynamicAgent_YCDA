---
name: task-patterns
description: "Reusable FOCWARE checklists for recurring tasks: new tenant-scoped model + API resource, new Vue SPA screen, migration + rollback, new domain service/action, full domain scaffold, data fixes, and database schema changes. Use when starting one of these tasks. Triggers on 'new model', 'new tenant endpoint', 'new SPA screen', 'migration', 'rollback', 'new domain', 'data fix', 'schema change'."
---

# FOCWARE Recurring Task Patterns

Follow the matching checklist without being asked again; use the `improve` step to add or refine entries here.

### Planning and acceptance criteria

- [ ] Inspect existing behavior, helpers, contracts, and working-tree changes before proposing edits.
- [ ] Separate requirements, assumptions, and unresolved decisions; ask only material questions about correctness, authorization, schema, UX, or reversibility.
- [ ] Use established domain vocabulary; update the existing authoritative reference or ADR when a meaningful decision changes.
- [ ] Define observable success, failure, and relevant tenant/permission acceptance criteria.
- [ ] Prefer small end-to-end slices delivering testable behavior, not separate frontend/backend/test-only phases.
- [ ] Record real blocking dependencies and each slice's verification plus rollback/compatibility approach.
- [ ] Keep planning in the conversation unless a persistent artifact is requested or required by existing project documentation.

### Behavioral testing and verification

- [ ] Write one meaningful failing test through an appropriate public interface; for regressions, demonstrate failure for the original defect when practical.
- [ ] Implement the smallest coherent change, then refactor while tests remain green; avoid assertions coupled to incidental private structure.
- [ ] Keep persistence, tenant-isolation, authorization, and negative-path assertions where they establish correctness.
- [ ] Use Laravel fakes/mocks at appropriate boundaries; do not mock away the behavior under test or prohibit framework fakes categorically.
- [ ] Never weaken assertions, suppress errors, or bypass hooks to make validation pass.
- [ ] Run focused tests first, followed by the required backend/frontend checks for executable changes. Documentation/customization-only changes use applicable format and contract checks.
- [ ] Verify the original failing operation where safe; report actual results, blocked checks, and pre-existing failures separately from regressions.

### New tenant-scoped model + API resource

- [ ] Decide shared/central versus tenant-local storage and authoritative versus derived data; migrations define `down()`.
- [ ] Shared/central tenant-owned tables: explicit ownership FK/predicate and appropriate tenant-leading indexes. Tenant-local tables: correct tenant migration/connection; add ownership columns only when required by the schema.
- [ ] Model with explicit `$fillable`.
- [ ] Form Request for validation.
- [ ] Policy for object-level authorization.
- [ ] Focused Service/Action for logic; controller stays thin.
- [ ] Versioned tenant JSON endpoint under the tenant route boundary (when tenant-facing API).
- [ ] Resource/DTO for output.
- [ ] Tenant-isolation + policy tests; `php artisan test` green.
- [ ] Docs per `docs/reference/code-documentation-standard.md`.

### New Vue SPA screen (tenant-facing)

- [ ] Versioned tenant JSON API contract first; no business logic in Vue.
- [ ] Loading, empty, error, forbidden, expired-session, stale-data, retry, and success states.
- [ ] Respect the Vue/HTMX DOM and URL boundary; no mount in the HTMX panel workspace.
- [ ] Browser + tenant-isolation coverage; rollback path defined.

### Migration + rollback

- [ ] Migration with `down()` rollback.
- [ ] Indexes on real query paths; foreign keys on relationships.
- [ ] Explicit decision: tenant schema, authoritative vs derived, retention.
- [ ] `php artisan test` green; rollback tested.

### New domain service / action

- [ ] Thin controller; logic in `app/Services` or `app/Actions`.
- [ ] Form Request + Policy + Resource/DTO.
- [ ] Lifecycle/state model defined; side effects via Events/Listeners or Jobs.
- [ ] N+1 and index review; tenant context re-established in jobs/mail.
- [ ] C4/ERD/ADR traceability per the documentation standard.

### New domain (full scaffold)

- [ ] Migration with `down()` rollback; tenant scope + ownership column decided and indexed.
- [ ] Model with typed properties and explicit `$fillable`.
- [ ] Form Request (validation) + Policy (authorization).
- [ ] Service/Action for business logic; thin controller.
- [ ] Resource for raw output + Presenter/DTO for derived fields (no HTML).
- [ ] Observer/Listener for lifecycle side effects, registered in a provider.
- [ ] Seeder-per-concern.
- [ ] Versioned tenant JSON route boundary + API contract + tests.
- [ ] Docs per `docs/reference/code-documentation-standard.md`.

### Data fix / corrective change

- [ ] Versioned corrective script or one-off command (never edit a run migration).
- [ ] Rollback path documented.
- [ ] Tenant context re-established if the script touches tenant data.
- [ ] `php artisan test` green after applying.

### Database schema change / review

- [ ] Read `.github/skills/database-design/SKILL.md`; state the target engine first.
- [ ] Apply the five phases (`model → constrain → index → query → operate`); for audits use the "Reviewing existing code" lens.
- [ ] Tenancy: shared/central tenant-owned queries enforce ownership with appropriate tenant-leading indexes; tenant-local queries use the initialized tenant connection, without assuming a `tenant_id` column.
- [ ] Migration has `down()`; data fixes via a versioned corrective script (never edit a run migration).
- [ ] Run `dbstan` analysis (dev-only) to catch missing indexes, nullable overuse, and charset/collation issues.
- [ ] `php artisan test` green; docs updated.
