import {connectionCardOp} from './connection-card.mjs';
import {connectionOdbcOp, connectionOdbcReadOp} from './connection-odbc.mjs';
import {connectionManageOp} from './connection-manage.mjs';
import {connectionUiOp} from './connection-ui.mjs';
import {connectionSelectionOp} from './connection-selection.mjs';
import {connectionDialogOp} from './connection-dialog.mjs';
import {connectionSqliteOp} from './connection-sqlite-ops.mjs';
import {connectionOracleScenarioOp} from './connection-oracle-scenario.mjs';
import {connectionOracleOp} from './connection-oracle.mjs';
import {connectionSqliteManageOp} from './connection-sqlite-manage.mjs';
import {connectionPostgresOp} from './connection-postgres.mjs';
import {connectionPostgresManageOp} from './connection-postgres-manage.mjs';
import {connectionMySqlOp} from './connection-mysql.mjs';
import {connectionWarehouseManageOp} from './connection-warehouse-manage.mjs';
import {connectionWarehouseOp} from './connection-warehouse.mjs';
import {connectionClickHouseOp} from './connection-clickhouse.mjs';
import {connectionFirebirdOp} from './connection-firebird.mjs';

export const CONNECTIONS_DB_STUDIO_OPS = Object.freeze([
  connectionCardOp,
  connectionManageOp,
  connectionOdbcOp,
  connectionOdbcReadOp,
  connectionUiOp,
  connectionSelectionOp,
  connectionDialogOp,
  connectionSqliteOp,
  connectionOracleOp,
  connectionOracleScenarioOp,
  connectionSqliteManageOp,
  connectionPostgresOp,
  connectionPostgresManageOp,
  connectionMySqlOp,
  connectionWarehouseManageOp,
  connectionWarehouseOp,
  connectionClickHouseOp,
  connectionFirebirdOp,
]);
