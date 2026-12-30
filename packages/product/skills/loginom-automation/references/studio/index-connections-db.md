# Studio Operations: Connections — Databases and Inventory

Operations for connection cards, workbench management, SQLite, PostgreSQL, Deductor Warehouse [Firebird], and ClickHouse.

Always use `dock_connection_sqlite_manage(list_cards)` for SQLite-only inventory, including unfiltered lists. Use `dock_connection_manage(list)` for mixed-provider inventory.

Use `UTF8` or `WIN1251` for Cyrillic Deductor Warehouse [Firebird] data even when a test passes with `ASCII` or `NONE`.

| Area | Reference |
| --- | --- |
| Connections | [Manage module connection cards and add a reference to the scenario](connections.md) |
| Connection management | [List, rename, reset labels, clone, set access, test, delete, or deactivate module connections](connections-management.md) |
| Connections workbench | [Inspect the catalog, configure the list, and manage scenario connection nodes](connections-ui.md) |
| Connection selection | [Inspect selection, menus, drafts, and delete confirmation with cancellation](connections-selection.md) |
| Connection wizard dialogs | [Inspect and discard blank wizards, handle active warnings, and edit common fields](connections-dialogs.md) |
| SQLite | [Use the SQLite connection wizard](connections-sqlite.md) |
| Oracle | [Configure Oracle cards, inherited settings, and database consumers](connections-oracle.md) |
| SQLite inventory/references | [Inspect, link, replace or delete SQLite references and cards](connections-sqlite-manage.md) |
| PostgreSQL | [Configure, verify, connect, or disconnect a PostgreSQL card with SSL](connections-postgresql.md) |
| PostgreSQL references/labels | [Inspect references, force-delete cards, replace references, and reset labels in bulk](connections-postgresql-manage.md) |
| MySQL | [Configure, test, activate, disconnect, or delete a MySQL card](connections-mysql.md) |
| Deductor Warehouse [Firebird] | [Configure, test, or activate a Firebird connection](connections-warehouse.md) |
| DW Firebird references | [Inspect or rebind scenario references and activate Import or Export](connections-warehouse-manage.md) |
| ClickHouse | [Configure, test, activate, or disconnect a ClickHouse card](connections-clickhouse.md) |
| Firebird (UniDAC) | [Create, read, configure, cancel, test, or delete a Firebird card](connections-firebird.md) |
| ODBC | [Manage ODBC cards, test settings, and rebind scenario references](connection-odbc.md) |
