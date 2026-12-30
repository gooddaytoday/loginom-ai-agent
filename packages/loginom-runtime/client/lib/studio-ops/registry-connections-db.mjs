import {connectionCardOp} from './connection-card.mjs';
import {connectionManageOp} from './connection-manage.mjs';
import {connectionUiOp} from './connection-ui.mjs';
import {connectionSelectionOp} from './connection-selection.mjs';
import {connectionDialogOp} from './connection-dialog.mjs';
import {connectionSqliteOp} from './connection-sqlite-ops.mjs';
import {connectionSqliteManageOp} from './connection-sqlite-manage.mjs';
import {connectionMsSqlConsumerOp} from './connection-mssql-consumer.mjs';
import {connectionMsSqlOp} from './connection-mssql.mjs';
import {connectionPostgresOp} from './connection-postgres.mjs';
import {connectionPostgresManageOp} from './connection-postgres-manage.mjs';
import {connectionWarehouseManageOp} from './connection-warehouse-manage.mjs';
import {connectionWarehouseOp} from './connection-warehouse.mjs';
import {connectionClickHouseOp} from './connection-clickhouse.mjs';

export const CONNECTIONS_DB_STUDIO_OPS = Object.freeze([
  connectionCardOp,
  connectionManageOp,
  connectionUiOp,
  connectionSelectionOp,
  connectionDialogOp,
  connectionSqliteOp,
  connectionSqliteManageOp,
  connectionMsSqlOp,
  connectionMsSqlConsumerOp,
  connectionPostgresOp,
  connectionPostgresManageOp,
  connectionWarehouseManageOp,
  connectionWarehouseOp,
  connectionClickHouseOp,
]);
