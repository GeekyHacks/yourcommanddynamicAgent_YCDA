# Schema Design

Modeling, normalization, keys, data types, and constraints. Defaults target PostgreSQL 16+ and MySQL 8.0+ (InnoDB).

## 1. Model the domain first

Before any DDL, write down entities and relationships in plain language:

- **Entity** → a table. One concept per table. "A user," "an order," "an order line."
- **Attribute** → a column. One fact per column. No comma-separated lists, no `phone1/phone2/phone3`.
- **Relationship** → a foreign key.
  - One-to-many: FK on the "many" side (`orders.user_id → users.id`).
  - Many-to-many: a junction table (`order_items` with `order_id` + `product_id`).
  - One-to-one: FK with a unique constraint, or merge into one table if always co-accessed.

A clean conceptual model prevents 80% of later pain. If you can't name the entity, you don't yet understand the data.

## 2. Normalization (default target: 3NF)

Normalization eliminates redundancy and the update/insert/delete anomalies it causes.

- **1NF** — atomic values; no repeating groups or arrays-as-columns. Each cell holds one value.
- **2NF** — 1NF + every non-key column depends on the *whole* primary key (matters for composite keys).
- **3NF** — 2NF + no non-key column depends on another non-key column (no transitive dependencies). Store `zip_code` on the address, don't also store `city` derived from it in the same row unless it's a deliberate, maintained cache.

Mnemonic: *every non-key column depends on the key, the whole key, and nothing but the key.*

**Denormalize only deliberately.** When a measured, named query can't be served fast enough by the normalized model, you may duplicate data (a counter cache, a materialized view, a precomputed column). When you do:
- Write down which query forced it.
- Keep the duplicate in sync via trigger, application transaction, or scheduled refresh — and accept that responsibility.
- Prefer a **materialized view** (Postgres) or summary table refreshed on a schedule over hand-maintained duplication when possible.

## 3. Keys

### Primary keys

Every table gets one. Choose:

- **Surrogate key (default):** a synthetic, immutable identifier.
  - Postgres: `id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY` (preferred over legacy `serial`).
  - MySQL: `id BIGINT AUTO_INCREMENT PRIMARY KEY`.
  - **UUID:** use **UUIDv7** (time-ordered) when you need client-side or distributed ID generation. Avoid random UUIDv4 as a clustered/primary key in MySQL InnoDB — random inserts fragment the clustered index and bloat secondary indexes. Postgres B-tree handles random UUIDs better but still loses locality.
- **Natural key:** only when a column is genuinely unique, stable, and immutable (rare). ISO country code is fine; an email is not (users change them).

Never key on user-editable data. Changing a PK that's referenced by FKs is a migration, not an update.

### Foreign keys

Declare every relationship as a real FK constraint. This is the cheapest referential integrity you can buy:

```sql
-- Postgres / MySQL (InnoDB)
ALTER TABLE order_items
  ADD CONSTRAINT fk_order_items_order
  FOREIGN KEY (order_id) REFERENCES orders (id)
  ON DELETE CASCADE;
```

Choose `ON DELETE` on purpose:
- `RESTRICT` / `NO ACTION` (default) — block deleting a parent that has children. Safe default.
- `CASCADE` — delete children with the parent. Use for true ownership (order → order_items).
- `SET NULL` — orphan the children. Only if the FK column is nullable and "no parent" is valid.

**Index your FK columns.** MySQL InnoDB auto-creates an index for each FK; **Postgres does not** — an unindexed FK makes joins and parent deletes slow and can cause lock contention.

## 4. Data types — the type is your first constraint

| Need | Use | Avoid / why |
|---|---|---|
| Money / exact decimal | `numeric(p,s)` / `DECIMAL(p,s)` | `float`/`double` (rounding); Postgres `money` (locale-bound, low precision) |
| Real-world instant | `timestamptz` (PG) / `TIMESTAMP` UTC (MySQL) | `timestamp without time zone` for instants; storing local time without offset |
| Date only | `date` | timestamp truncated by hand |
| Variable text | `text` / `varchar` (no cap unless domain needs it) | `char(n)` (pads with spaces); arbitrary `varchar(255)` cargo-culting |
| Boolean | `boolean` | `'Y'/'N'`, `0/1` integers, nullable flags |
| Whole numbers | `int` / `bigint` (size to the range) | undersized `int` that overflows at 2.1B (use `bigint` for IDs/counters) |
| Enumerated set | lookup table + FK, or native `enum` | free-text status strings |
| Structured/semi-structured | `jsonb` (PG) / `JSON` (MySQL) for genuinely schemaless data | JSON as a dumping ground to dodge modeling; querying inside it is slower and weaker than columns |
| IP / network (PG) | `inet`/`cidr` | text |
| UUID | `uuid` (PG) / `BINARY(16)` or `CHAR(36)` (MySQL) | storing UUIDs as unindexed text in hot paths |

**Lookup table vs native enum:** a lookup table (`statuses(id, name)`) is portable, queryable, and easy to extend with metadata; a native `enum` is compact but altering the value set is a schema change (and historically painful in MySQL). Prefer the lookup table unless the set is tiny and frozen.

## 5. NULL discipline

- Default every column to `NOT NULL`. Allow `NULL` only when "unknown / not applicable" is a genuine, distinct state.
- `NULL` is not equal to anything, including `NULL`. `NULL = NULL` is `unknown`, not `true`.
- Consequences that bite: `WHERE x NOT IN (subquery returning a NULL)` yields no rows; `COUNT(col)` skips NULLs; `col = NULL` never matches (use `IS NULL`).
- A nullable boolean is three-valued (`true`/`false`/`unknown`) — usually a modeling smell.

## 6. Constraints catalog

Push every invariant you can into the schema:

```sql
-- Domain rule
ALTER TABLE products ADD CONSTRAINT chk_price_nonneg CHECK (price >= 0);

-- Cross-column rule
ALTER TABLE events ADD CONSTRAINT chk_time_order CHECK (end_at > start_at);

-- Real-world uniqueness
ALTER TABLE users ADD CONSTRAINT uq_users_email UNIQUE (email);

-- Enumerated domain without a lookup table
ALTER TABLE orders ADD CONSTRAINT chk_status
  CHECK (status IN ('pending','paid','shipped','cancelled'));
```

- **Generated columns** keep derived values correct automatically:
  - Postgres: `total numeric GENERATED ALWAYS AS (qty * unit_price) STORED`.
  - MySQL: `total DECIMAL(10,2) AS (qty * unit_price) STORED` (and you can index a generated column).
- **Partial uniqueness** (Postgres): `CREATE UNIQUE INDEX ON users (email) WHERE deleted_at IS NULL;` lets soft-deleted rows reuse a value.
- For multi-row invariants a single constraint can't express, enforce them in a transaction at the right isolation level (see `transactions-and-concurrency.md`), not in optimistic application code.

## 7. Naming conventions

Pick a convention and hold it:

- `snake_case` for tables and columns (avoids cross-database case-folding surprises).
- Foreign keys: `<referenced_table_singular>_id` (`user_id`, `order_id`).
- Booleans read as predicates: `is_active`, `has_shipped`.
- Timestamps: `created_at`, `updated_at`, `<verb>_at`.
- Indexes/constraints: prefix by kind (`uq_`, `fk_`, `chk_`, `idx_`) for greppability.
- Avoid reserved words and quoted mixed-case identifiers — Postgres folds unquoted identifiers to lowercase, so `"User"` and `user` are different tables and a perpetual footgun.

## 8. Quick checklist

- [ ] One concept per table; relationships are real FKs.
- [ ] 3NF unless a measured query forced a documented denormalization.
- [ ] Every table has a primary key; surrogate by default.
- [ ] Every column has the tightest correct type; money is `numeric`, instants are `timestamptz`.
- [ ] `NOT NULL` is the default; `NULL` only for genuine unknowns.
- [ ] FKs declared with deliberate `ON DELETE`; FK columns indexed (especially Postgres).
- [ ] Unique + check constraints encode every real-world rule.
- [ ] Consistent `snake_case` naming.
