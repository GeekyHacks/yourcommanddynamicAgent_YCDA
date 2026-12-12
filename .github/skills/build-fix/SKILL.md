---
name: build-fix
description: "Evidence-driven diagnosis of bugs, runtime errors, failing tests, PHP errors, composer conflicts, migration errors, and frontend build failures. Use when investigating unexpected behavior or a failed build/test. Triggers on 'diagnose a bug', 'runtime error', 'build failed', 'test failed', 'fix the error', 'composer conflict', 'migration error', 'php artisan test failing', 'Vite error'."
---

# FOCWARE Build Fix

Work through errors systematically. Fix root causes; don't suppress checks.

## Process

1. **Capture the signal** — record the exact command/request, relevant runtime/configuration, expected behavior, actual behavior, and sufficient error output. Redact credentials and sensitive tenant data; never dump `.env`, full request/session data, or unrelated logs.
2. **Reproduce and narrow** — find the smallest safe reproduction. Separate application defects from runtime, dependency, configuration, and infrastructure failures. If reproduction is blocked, state the gap and gather safe evidence rather than inventing a cause.
3. **Test hypotheses** — separate observed facts from explanations. Choose the smallest check that distinguishes plausible causes; compare working and failing environments where useful. Avoid speculative edits and change one causal factor at a time.
4. **Protect against regression** — add a meaningful failing behavior test before an application fix when practical. For environment-only failures, use a repeatable diagnostic instead of unrelated application tests. Preserve tenant-isolation, authorization, persistence, and negative-path coverage.
5. **Fix the root cause:**
    - Type/syntax → fix the code; no suppression without a documented reason.
    - Test failure → fix implementation if behavior is wrong; fix the test only if the test is wrong.
    - Composer conflict → reconcile versions; never delete `composer.lock` blindly.
    - Migration error → fix or add a corrective migration; never edit an already-run production migration.
    - Frontend → run the relevant Vite/Vitest check; don't delete `node_modules` first.
6. **Verify the actual failure** — rerun the original command/request and the focused regression check, then required broader checks for executable changes. Confirm the intended outcome, not merely successful process startup. State when the original operation is unsafe or unavailable and what remains unverified.
7. **Check coupled behavior and clean up** — inspect other symptoms explained by the same cause without expanding into unrelated repairs. Remove task-created diagnostics, restore temporary environment changes, and stop temporary processes by their recorded IDs.
8. **Report evidence** — state the cause supported by observations, the change made, checks actually run, and results. Distinguish pre-existing failures, newly introduced failures, hypotheses, and unresolved verification gaps.

## Rules

- Never skip tests or hooks to "get it green".
- Don't commit commented-out failing code.
- Use read-only diagnostics first on shared/production systems; obtain authorization for destructive operations or infrastructure changes. A debugging request does not authorize commits, pushes, deployments, or tracker mutations.
- Do not install dependencies, clear caches, reset databases, or rewrite configuration merely as a speculative first step.
