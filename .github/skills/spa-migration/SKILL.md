---
name: spa-migration
description: "FOCWARE SPA migration governance: rules for adding tenant-facing UX in the Vue SPA via versioned tenant JSON APIs, keeping Laravel authoritative. Use when creating or changing tenant-facing UI/endpoints, SPA screens, or deciding Blade vs Vue. Triggers on 'tenant UX', 'SPA screen', 'Vue', 'tenant endpoint', 'tenant JSON API', 'Blade vs Vue', 'new tenant UI', 'SPA migration', 'HTMX vs Vue'."
---

# FOCWARE SPA Migration Governance

Apply when planning or building tenant-facing UX. Laravel stays authoritative; Vue owns presentation and interaction only.

## Strict future UX rule

- All future tenant-facing UX must be implemented in the Vue SPA and its versioned tenant JSON API.
- Do not create new Blade UX, HTMX panels, HTMX interactions, or Blade-only workflow screens for future features.
- Existing Blade and HTMX surfaces are legacy compatibility surfaces; preserve them when required, but do not extend them for new UX unless the user explicitly requests a legacy implementation.
- Keep Laravel authoritative for tenancy, authentication, authorization, validation, lifecycle transitions, queues, mail, polling, audit history, and commercial calculations; Vue owns presentation and interaction only.
- Every new SPA workflow must include loading, empty, error, forbidden, expired-session, stale-data, retry, and success states where relevant, plus focused API, tenant-isolation, and browser coverage.

## Boundary rules

- Follow `docs/explanation/spa-migration-roadmap.md` before changing a migrated or transitional domain.
- Laravel remains the authority for tenancy, authentication, authorization, validation, lifecycle transitions, queues, mail, polling, audit history, and commercial calculations.
- The initial SPA uses the tenant `tenant_user` cookie session, existing tenant middleware, and CSRF protection. Do not place tenant business endpoints in the central `routes/api.php` group without equivalent tenancy tests.
- New tenant JSON endpoints belong under the domain-initialized tenant route boundary and should use versioned contracts, Form Requests, Policies, focused Services/Actions, and Resources/DTOs.
- Do not duplicate business truth in Vue, Blade, or JavaScript. Existing quotation, RFQ, operations, finance, queue, mail, and polling services remain authoritative.

## Ownership and pilots

- Vue and HTMX must own separate DOM subtrees and URL/history boundaries. Do not mount Vue in the existing HTMX panel workspace or add pilot Vue code to the global legacy entry without an explicit migration decision.
- The first SPA pilot is Quotations/RFQ through a dedicated route and mount root, with the existing Blade workflow retained as a fallback.
- Every SPA action must handle loading, empty, error, forbidden, expired-session, stale-data, and retry states where relevant.

## Verification and schema

- Require tenant isolation, object-level authorization, API contract, browser workflow, and rollback tests for migrated behavior.
- New API support tables require an explicit decision about tenant schema, authoritative versus derived data, indexes, retention, and rollback. Do not duplicate existing business tables for API convenience.
- Record unresolved findings and phase gates in the roadmap rather than silently bypassing them.
