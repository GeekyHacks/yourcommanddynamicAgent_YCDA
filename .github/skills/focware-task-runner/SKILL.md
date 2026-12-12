---
name: focware-task-runner
description: "Use when asked to execute a single FOCWARE V1 master-plan task by ID, verify its dependencies, or record its per-task implementation and acceptance evidence."
---

# FOCWARE V1 Task Runner

Follow the [repository instructions](../../copilot-instructions.md) and the [V1 Master Implementation Plan](../../../docs/product-roadmap/master-implementation-plan-v1.md), especially [Section 1: How a coding agent executes one task](../../../docs/product-roadmap/master-implementation-plan-v1.md#how-a-coding-agent-executes-one-task) and [Section 10.1: Per-task minimum evidence](../../../docs/product-roadmap/master-implementation-plan-v1.md#101-per-task-minimum-evidence).

## Execute one task

1. **Confirm scope.** Take exactly one task ID, its applicable decisions and contracts, and its dependency evidence. Read the task's Dependencies, Targets, Implementation spec, and Acceptance criteria. The plan specifies intended behavior; it does not authorize implementation or prove acceptance. Do not execute the rest of the roadmap.
2. **Verify prerequisites.** Verify that every dependency is accepted and inspect the listed existing owners and the working tree before editing. Treat `(new)` targets as proposed paths, not as existing files. Use repository-relative Windows paths when naming targets. Record architecture changes in a new ADR before changing accepted architecture.
3. **Prove the gap.** Write and run the smallest meaningful failing test for the specified behavior. Run PHP tests sequentially. Do not run any database-backed PHPUnit test or suite, including through Artisan, or invoke a harness that creates or drops test databases without explicit authorization in the current user message. Use only approved disposable databases.
4. **Implement only the task.** Extend the existing implementation. Laravel owns validation, permission checks, state changes, calculations, file access, tenant context, and side effects. Vue does not supply authoritative totals or readiness. Use explicit fillable fields, typed contracts, Form Requests, Policies, and Resources. Keep first-party files at or below 400 lines; extract a focused collaborator rather than growing a controller trait indefinitely.
5. **Verify honestly.** Run focused tests first, then the relevant shared checks in Section 10, using Windows command entrypoints and respecting all approval gates. Do not remove, weaken, or suppress failing assertions, exclude tests to pass, suppress TypeScript errors, cast to `any`, or substitute mock-success fallbacks. Report skipped or blocked checks as unverified.
6. **Update the owning references and evidence.** Update the applicable API, ERD, code-flow, and C4 references. Record the evidence below. A task can be independently reviewable without being safe to release independently.

At any step, stop immediately on an unspecified business rule, missing approval, incompatible dependency, or unexpected user edit. State the exact blocker and propose a narrowly scoped follow-up with an owner and the decision or approval needed. Do not invent values, bypass gates, or overwrite user work.

## Per-task minimum evidence

Record the following for every implementation task in the existing tracker or evidence index. Do not create a parallel tracker or record acceptance without an actual decision.

```text
Task ID:
Owner / reviewer:
Approved dependency evidence:
Source commit and runtime versions:
Files changed:
Failing test / intended behavior:
Commands and complete results:
Tenant/role/object authorization evidence:
Money/source/evidence/idempotency checks, where relevant:
Documentation references updated:
Outstanding findings / blocker owner:
Acceptance decision and date:
```

For each check, include the exact command, runtime, dataset, and actual outcome. Record remaining risks and identify the reviewer. Keep secrets, live customer documents, raw private messages, and real crew or passenger data out of fixtures and evidence.
