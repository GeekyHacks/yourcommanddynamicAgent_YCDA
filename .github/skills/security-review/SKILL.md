---
name: security-review
description: "FOCWARE Laravel + tenancy security checklist. Use before shipping sensitive changes, during code review, or when asked to review code for security. Triggers on 'security review', 'is this secure', 'check for vulnerabilities', 'mass assignment', 'injection', 'XSS', 'CSRF', 'tenancy isolation', 'data exposure'."
---

# FOCWARE Security Review

Analyze the selected code or branch changes for security defects.

## Checklist

### Tenancy isolation (FOCWARE-critical)

- Tenant-local queries use the initialized tenant connection; shared/central tenant-owned queries enforce explicit ownership predicates. No cross-tenant reads/writes; do not assume every tenant-local table has `tenant_id`.
- Jobs, mail, caches, files, and reports re-establish tenant context before touching tenant data.
- Object-level authorization (Policies) enforced, not just authentication.

### Secrets & configuration

- No hardcoded keys/tokens/passwords; secrets from `.env` or a secret manager.
- `.env` excluded from version control.

### Mass assignment & models

- New or modified model assignment rules use explicit `$fillable`, not a broad `$guarded`; existing exceptions are findings, not permission for unrelated rewrites.
- Mass assignment accepts only validated Form Request input and explicitly permitted attributes; no unguarded bulk assignment of request data.

### Injection

- DB access via Eloquent/query builder; no raw SQL string interpolation.
- `DB::raw` / `whereRaw` arguments verified against known-safe input.

### XSS & output

- Blade `{{ }}` for output; `{!! !!}` only for already-sanitized/trusted content.

### AuthN / AuthZ / CSRF

- Sensitive routes behind auth and tenant middleware; state-changing routes CSRF-protected.
- Authorization via Policies/gates, never client-supplied IDs/roles alone.

### Data exposure

- Error responses scrub stack traces, paths, and internal data.
- Logs contain no PII, tokens, or passwords.
- API Resources exclude sensitive fields.
- Exception messages are never returned to clients; raw error text is logged server-side only.

### Dependencies

- `composer audit` and `npm audit` clean; versions pinned/locked.

## Response protocol

CRITICAL found → stop, report, do not ship, rotate exposed secrets, scan for similar patterns.
