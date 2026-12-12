---
name: pr-preparation
description: "Prepare an evidence-based FOCWARE pull request description. Use when explicitly asked to draft a PR description, prepare a pull request summary, document before/after behavior, or summarize validation, tenant impact, rollout, and rollback. Preparation only: no automatic commits, pushes, PR publication, or issue/tracker changes."
argument-hint: "Specify the branch, commit, or working-tree scope and any related issue or acceptance criteria."
user-invocable: true
disable-model-invocation: true
---

# FOCWARE PR Preparation

Prepare a concise, factual description using existing project evidence. Follow
[project instructions](../../copilot-instructions.md) and preserve unrelated work.
This is a manual-only workflow, not an implementation or publication command.

## Procedure

1. Establish the requested scope: branch/base, commit, staged changes, or working
   tree. Inspect the relevant comparison. Include staged, unstaged, and relevant
   untracked files when working-tree scope is requested; ask if a material
   ambiguity prevents an accurate description.
2. Read the requirement, acceptance criteria, changed behavior, tests, and current
   authoritative documentation. Identify the problem, user-visible outcome, and
   important compatibility boundaries without inventing intent.
3. Gather existing before/after evidence and validation results. Label supplied
   evidence as supplied. If additional checks are authorized and safe, use existing
   project commands; otherwise mark them not run. Do not rerun destructive setup
   or migrations merely to complete the description.
4. Describe central/shared versus tenant-local data impact, initialization and
   authorization changes, API contracts, migrations, queues/mail, and Vue SPA
   boundaries where relevant. Identify affected users and operational blast radius.
5. Explain rollout, compatibility, and rollback. Distinguish code rollback from
   database/data recovery; never claim irreversible changes are safely reversible.
6. Return the draft in the conversation unless a file or PR update was explicitly
   requested. Include only relevant sections from the template below.

## Suggested Description

### Problem and outcome

- What was wrong or missing, and what observable behavior changes?
- Which acceptance criteria are satisfied?

### Scope and evidence

- Main changes and affected users/workflows.
- Before/after observations, screenshots, or measurements when available.
- Relevant issue and authoritative documentation links, if provided or verified.

### Validation

- Exact checks actually run and their results; distinguish supplied results.
- Checks not run, blocked verification, and pre-existing failures.
- Relevant regression, authorization, tenant-isolation, and negative-path coverage.

### Tenant, API, and data impact

- Shared/central ownership or tenant-local connection effects.
- API/schema/migration, background-work, and documentation changes.
- Use "not applicable" only when supported by the reviewed scope.

### Rollout and rollback

- Flags, configuration, compatibility, and deployment ordering where relevant.
- Rollback steps, data recovery limits, and residual risks.

## Boundaries

- Never fabricate successful checks, screenshots, measurements, issue links, or
  rollback guarantees. Separate facts, assumptions, and verification gaps.
- Redact credentials, tokens, private messages, and sensitive tenant/customer data.
- Do not create commits, push, publish/edit a PR, or mutate issues/labels without
  explicit authorization for that action and scope.
- Do not add packages, hooks, agents, or report files as part of drafting.
