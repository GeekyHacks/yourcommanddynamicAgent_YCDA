# Canonical Sources

The authoritative references for relational database design, SQL correctness, and PostgreSQL/MySQL best practices. When a question goes beyond this skill, consult these — official docs first.

## Official documentation (source of truth)

- **PostgreSQL official documentation** — the source of truth for Postgres behavior (current: PostgreSQL 18.x as of mid-2026). Focus chapters: Data Definition, Constraints, Data Types, Indexes, Concurrency Control, Performance Tips, Routine Maintenance, Backup and Restore, Monitoring.
  - https://www.postgresql.org/docs/current/
  - Data Definition: https://www.postgresql.org/docs/current/ddl.html
  - Indexes: https://www.postgresql.org/docs/current/indexes.html
  - Performance Tips: https://www.postgresql.org/docs/current/performance-tips.html
- **MySQL official documentation** — source of truth for MySQL behavior (8.0 / 8.4 LTS / 9.x Innovation). Focus: Optimization, Optimization and Indexes, Optimizing Database Structure, Optimizing for InnoDB Tables, InnoDB, InnoDB Locking and Transaction Model, EXPLAIN.
  - https://dev.mysql.com/doc/
  - InnoDB intro: https://dev.mysql.com/doc/refman/8.4/en/innodb-introduction.html
  - InnoDB transaction model: https://dev.mysql.com/doc/refman/8.4/en/innodb-transaction-model.html
- **PostgreSQL Wiki — "Don't Do This"** — practical, expert-community Postgres gotchas (avoid `char(n)`, `money`, `timestamp` for instants, `serial`, uppercase identifiers, `BETWEEN` for timestamp ranges, table inheritance for modeling). Expert guidance, not a formal spec.
  - https://wiki.postgresql.org/wiki/Don%27t_Do_This

## Database design fundamentals

- **Database Design for Mere Mortals** — Michael J. Hernandez. Best practical introduction to relational design: entities, fields, keys, relationships, business rules, logical design. Start here.
- **Database System Concepts** — Silberschatz, Korth, Sudarshan. The formal foundations: relational model, normalization, transactions, recovery, storage, indexing, query processing.
- **Data Modeling Essentials** — Simsion & Witt. Data modeling as a discipline: conceptual/logical modeling, model quality, design trade-offs.

## What not to do / advanced SQL

- **SQL Antipatterns** — Bill Karwin. What *not* to do in schema design, physical design, queries, and application integration. Four parts: logical design, physical design, queries, application development. (Basis for `antipatterns.md`.)
- **Joe Celko's SQL for Smarties** — advanced SQL thinking, relational idioms, query patterns, DDL design flaws.

## PostgreSQL-specific

- **The Art of PostgreSQL** / **Mastering PostgreSQL in Application Development** — Dimitri Fontaine. Idiomatic PostgreSQL for application developers — using the database as more than a dumb store.
- **PostgreSQL: Up and Running** — Obe & Hsu. Applied day-to-day Postgres reference.

## MySQL-specific

- **High Performance MySQL** — Schwartz, Zaitsev, Tkachenko. The classic: schema design, indexes, queries, server/OS/hardware tuning, replication, HA, failover.
- **Efficient MySQL Performance** — Daniel Nichter. Modern, focused on query analysis and operational performance: indexing for common clauses/joins, key metrics, replication, row locking.
- **MySQL Concurrency** — Jesper Wisborg Krogh. Locks, transactions, record/gap locks, troubleshooting lock contention.

## Cross-database performance and systems

- **Use The Index, Luke** (use-the-index-luke.com) — vendor-neutral SQL indexing and performance for developers, with MySQL/Postgres notes. Free online.
- **SQL Performance Explained** — Markus Winand. The ~200-page book counterpart; what developers need to know about indexing across all major databases.
- **Designing Data-Intensive Applications** — Martin Kleppmann (2nd ed. with Chris Riccomini). Where relational DBs fit in larger systems: data models, storage engines, replication, partitioning, transactions, consistency, batch/stream. Read once you're thinking beyond one server.

## Recommended reading order

1. **Database Design for Mere Mortals** — relational modeling basics.
2. **PostgreSQL or MySQL official docs** — for your target engine.
3. **SQL Antipatterns** — avoid common schema/query/app mistakes.
4. **Use The Index, Luke** or **SQL Performance Explained** — indexing and query performance.
5. **High Performance / Efficient MySQL** (MySQL-heavy) or **The Art of PostgreSQL** + docs + wiki (Postgres-heavy).
6. **Designing Data-Intensive Applications** — once you're past one database server: replication, partitioning, caches, consistency, architecture.
