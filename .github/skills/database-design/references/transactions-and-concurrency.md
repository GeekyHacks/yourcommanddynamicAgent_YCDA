# Transactions and Concurrency

Isolation levels, locking, MVCC, deadlocks, and retry patterns. PostgreSQL 16+ / MySQL 8.0+ (InnoDB).

## ACID in one paragraph

A transaction is **Atomic** (all-or-nothing), **Consistent** (constraints hold before and after), **Isolated** (concurrent transactions don't see each other's half-done work, to a degree set by the isolation level), and **Durable** (committed data survives a crash). Wrap every multi-statement unit of work that must succeed or fail together in one transaction.

## Isolation levels

The SQL standard defines four levels by which anomalies they permit:

| Level | Dirty read | Non-repeatable read | Phantom read |
|---|---|---|---|
| READ UNCOMMITTED | possible* | possible | possible |
| READ COMMITTED | no | possible | possible |
| REPEATABLE READ | no | no | possible** |
| SERIALIZABLE | no | no | no |

\* Postgres treats READ UNCOMMITTED as READ COMMITTED — it never shows dirty reads.
\** InnoDB's REPEATABLE READ uses next-key locking that prevents many phantoms in practice; Postgres REPEATABLE READ is true snapshot isolation.

**Engine defaults:**
- **PostgreSQL: READ COMMITTED.** Each statement sees a fresh snapshot of committed data.
- **MySQL InnoDB: REPEATABLE READ.** The whole transaction sees one consistent snapshot (via consistent nonlocking reads).

### Choosing a level
- **READ COMMITTED** — fine for most OLTP. Each query sees the latest committed state.
- **REPEATABLE READ** — when a transaction reads the same rows multiple times and must see a stable snapshot (reports, multi-step calculations).
- **SERIALIZABLE** — when correctness depends on an invariant across rows that no single constraint enforces (e.g. "no more than N bookings for this slot," "balance never goes negative across two accounts"). Postgres uses Serializable Snapshot Isolation (SSI); be ready to **catch serialization failures and retry**.

> If your invariant spans multiple rows and can't be a `UNIQUE`/`CHECK` constraint, the choice is SERIALIZABLE-with-retry or explicit locking. Optimistic application checks (`SELECT` then `INSERT`) race under concurrency.

## MVCC (how readers don't block writers)

Both engines use Multi-Version Concurrency Control: writers create new row versions instead of overwriting, so **readers never block writers and writers never block readers** for ordinary `SELECT`s. Consequences:

- **Postgres** keeps old row versions in the table until `VACUUM` reclaims them — high-churn tables bloat, and long-running transactions hold back the cleanup horizon. Keep transactions short.
- **MySQL InnoDB** keeps old versions in the undo log / rollback segment — long transactions grow the undo history and hurt performance similarly.
- A long-open transaction is harmful in both engines even if it's "just reading."

## Explicit locking

When you must serialize access to specific rows:

```sql
-- Lock the rows you're about to modify so concurrent txns wait
SELECT * FROM accounts WHERE id = $1 FOR UPDATE;

-- Skip rows already locked (work-queue pattern, Postgres + MySQL 8.0+)
SELECT * FROM jobs WHERE state = 'ready'
ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 1;

-- Read lock that allows other readers but blocks writers
SELECT ... FOR SHARE;   -- Postgres / MySQL 8.0+ (FOR SHARE)
```

`FOR UPDATE SKIP LOCKED` is the canonical way to build a concurrent job queue on a relational DB without contention.

### Lock granularity (InnoDB)
- **Record locks** lock an index record.
- **Gap locks** lock the gap between records (prevent phantom inserts under REPEATABLE READ).
- **Next-key locks** = record + gap; the default for many InnoDB scans. This is why InnoDB avoids many phantoms but can lock more than you expect, especially without good indexes — an unindexed `WHERE` can lock far more rows than it returns.

## Deadlocks

A deadlock is a cycle: txn A holds lock 1 and wants lock 2; txn B holds lock 2 and wants lock 1. The engine detects the cycle and kills one transaction (Postgres: error `40P01`; MySQL: error `1213`).

**Prevent:**
- **Acquire locks in a consistent global order.** If every code path locks `accounts` rows in ascending `id` order, no cycle can form. This is the single most effective fix.
- Keep transactions **short** — less time holding locks, smaller window for cycles.
- Touch the **fewest rows** needed; ensure predicates are indexed so InnoDB doesn't escalate to wide next-key locks.
- Don't interleave user think-time / network round-trips inside a transaction holding locks.

**Survive:** deadlocks and serialization failures are *expected* under load. Wrap the transaction in retry logic:

```python
for attempt in range(MAX_RETRIES):
    try:
        with db.transaction():
            do_work()
        break
    except (SerializationFailure, DeadlockDetected):   # PG 40001/40P01, MySQL 1213
        if attempt == MAX_RETRIES - 1:
            raise
        sleep(backoff_with_jitter(attempt))
```

Make the work **idempotent** so a retry is safe.

## Common patterns

### Read-modify-write without lost updates
```sql
-- Atomic: no lost update, no SELECT-then-UPDATE race
UPDATE accounts SET balance = balance - $1 WHERE id = $2 AND balance >= $1;
-- check affected-rows == 1; if 0, insufficient funds
```
Prefer a single conditional `UPDATE` over `SELECT` then `UPDATE` in app code.

### Optimistic concurrency (version column)
```sql
UPDATE docs SET body = $1, version = version + 1
WHERE id = $2 AND version = $3;   -- 0 rows affected ⇒ someone else won; reload & retry
```
Good for low-contention, high-read workloads; no locks held across user think-time.

### Idempotent inserts (upsert)
```sql
-- Postgres
INSERT INTO ... ON CONFLICT (key) DO UPDATE SET ...;
INSERT INTO ... ON CONFLICT (key) DO NOTHING;
-- MySQL
INSERT INTO ... ON DUPLICATE KEY UPDATE ...;
INSERT IGNORE INTO ...;
```

## Anti-patterns

- **Long-running transactions** — hold locks, bloat MVCC, starve autovacuum/undo. Commit promptly; do slow work (HTTP calls, file I/O) *outside* the transaction.
- **SELECT-then-INSERT to enforce uniqueness** — races. Use a `UNIQUE` constraint + `ON CONFLICT`.
- **Wide transactions wrapping unrelated work** — couple failure domains and increase deadlock surface. One unit of work per transaction.
- **Ignoring serialization/deadlock errors** — they're normal at SERIALIZABLE / under contention; retry, don't crash.

## Checklist

- [ ] Each unit of work is one short transaction.
- [ ] Isolation level chosen on purpose; SERIALIZABLE where cross-row invariants matter.
- [ ] Cross-row invariants enforced by constraint, explicit lock, or SERIALIZABLE — not optimistic app checks.
- [ ] Locks acquired in a consistent order; predicates indexed to limit lock scope.
- [ ] Deadlock/serialization retry with backoff + jitter; work is idempotent.
- [ ] Read-modify-write done as a single conditional `UPDATE` or with a version column.
