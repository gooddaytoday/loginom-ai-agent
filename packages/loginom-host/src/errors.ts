import { AcceptedFileConflict } from "./step-state"
import { stepOperationIdPattern } from "./step-operation-id"
import { CopyRollbackPath } from "./package-copy"
import { writeOperationRef, WriteOperationRef } from "./write-operation-ref"
import { Schema } from "effect"

const codes = new Set([
  "DASHBOARD_ORIGIN_MISMATCH",
  "DASHBOARD_STORAGE_UNAVAILABLE",
  "DASHBOARD_ACCESS_DENIED",
  "DASHBOARD_VERSION_EXISTS",
  "DASHBOARD_WRITE_UNKNOWN",
  "DASHBOARD_DELETE_BUSY",
  "DASHBOARD_DELETE_UNKNOWN",
  "DASHBOARD_CANCELLED",
  "LOGINOM_RUNTIME_CLEANUP_FAILED",
  "LOGINOM_NODE_OUTPUT_CLEANUP_UNCONFIRMED",
  "LOGINOM_EXPORT_PLAN_UNAVAILABLE",
  "LOGINOM_EXPORT_PLAN_BUSY",
  "LOGINOM_EXPORT_PLAN_UNREAD",
  "LOGINOM_COPY_ROLLBACK_UNCONFIRMED",
  "LOGINOM_COPY_ROLLBACK_PATH_OCCUPIED",
  "LOGINOM_REPLY_INVALID",
  "DASHBOARD_INPUT_INVALID",
  "LOGINOM_GENERATION_UNAVAILABLE",
  "LOGINOM_SCOPE_DENIED",
  "LOGINOM_RECOVERY_REQUIRED",
  "LOGINOM_CALL_UNCERTAIN",
  "LOGINOM_WRITE_NOT_DISPATCHED",
  "LOGINOM_ACCEPTED_FILE_CHANGED",
  "LOGINOM_ACCEPTED_FILE_UNAVAILABLE",
  "LOGINOM_WRITE_JOURNAL_INVALID",
  "LOGINOM_CALL_BUSY",
  "LOGINOM_PACKAGE_BUSY",
  "LOGINOM_REPEAT_OUTSIDE",
  "LOGINOM_CANDIDATE_INVALID",
  "LOGINOM_SAVE_INVALID",
  "LOGINOM_CANCEL_INVALID",
  "LOGINOM_RECOVERY_INVALID",
  "LOGINOM_CONFIG_REQUIRED",
  "LOGINOM_CONNECTION_NOT_READY",
  "LOGINOM_URL_INVALID",
  "LOGINOM_USERNAME_INVALID",
  "LOGINOM_REVISION_CONFLICT",
  "LOGINOM_APPLICATION_PENDING",
  "LOGINOM_APPLICATION_COMMITTING",
  "LOGINOM_RECOVERY_BUSY",
  "LOGINOM_RECOVERY_CONFLICT",
  "LOGINOM_RECOVERY_UNAVAILABLE",
  "LOGINOM_VALIDATION_EXPIRED",
  "LOGINOM_CONNECTION_CHECK_FAILED",
  "LOGINOM_KNOWLEDGE_AUTH_FAILED",
  "LOGINOM_KNOWLEDGE_UNAVAILABLE",
  "LOGINOM_KNOWLEDGE_FAILED",
  "LOGINOM_KNOWLEDGE_TOOL_DENIED",
  "LOGINOM_KNOWLEDGE_INTERRUPTED",
  "LOGINOM_KNOWLEDGE_REQUEST_INVALID",
  "LOGINOM_KNOWLEDGE_REQUEST_BUSY",
  "LOGINOM_KNOWLEDGE_CATALOG_INVALID",
  "LOGINOM_KNOWLEDGE_CLOSED",
  "LOGINOM_NETWORK_CLOSED",
  "LOGINOM_LOGIN_REJECTED",
  "LOGINOM_SESSION_LIMIT",
  "LOGINOM_PACKAGE_FOLDER_INVALID",
  "LOGINOM_PACKAGE_FOLDER_UNAVAILABLE",
  "LOGINOM_PACKAGE_FOLDER_ACCESS_DENIED",
  "LOGINOM_PACKAGE_FOLDER_CANCELLED",
  "LOGINOM_PACKAGE_INSPECT_FAILED",
  "LOGINOM_PACKAGE_INSPECT_TIMEOUT",
  "LOGINOM_PACKAGE_UPLOAD_UNCONFIRMED",
  "LOGINOM_PACKAGE_UPLOAD_UNCERTAIN",
  "LOGINOM_PACKAGE_UPLOAD_NAME_TAKEN",
  "LOGINOM_LOGOUT_UNCONFIRMED",
  "LOGINOM_PASSWORD_REQUIRED",
  "LOGINOM_ACCOUNT_MISMATCH",
  "LOGINOM_LOGIN_UNAVAILABLE",
  "LOGINOM_BROWSER_START_FAILED",
  "LOGINOM_RUNTIME_START_FAILED",
  "LOGINOM_RUNTIME_TIMEOUT",
  "LOGINOM_RUNTIME_UNAVAILABLE",
  "LOGINOM_STORE_READ_FAILED",
  "LOGINOM_STORE_WRITE_FAILED",
  "LOGINOM_PENDING_CLEAR_FAILED",
  "LOGINOM_PENDING_RESUME_FAILED",
  "LOGINOM_PENDING_NOT_APPLIED",
  "LOGINOM_CREDENTIAL_PROTECTION_UNAVAILABLE",
  "LOGINOM_CREDENTIAL_KEY_MISSING",
  "LOGINOM_CREDENTIAL_FORMAT_INVALID",
  "LOGINOM_HOST_CLOSED",
  "LOGINOM_HOST_NOT_READY",
  "LOGINOM_HOST_CLEANUP_FAILED",
  "LOGINOM_HANDSHAKE_INVALID",
  "LOGINOM_METHOD_INVALID",
  "LOGINOM_INPUT_INVALID",
  "LOGINOM_INPUT_IDENTITY_CONFLICT",
  "LOGINOM_FILE_TOO_LARGE",
  "LOGINOM_FILE_NOT_FOUND",
  "LOGINOM_FILE_NOT_REGULAR",
  "LOGINOM_FILE_ACCESS_DENIED",
  "LOGINOM_FILE_CHANGED",
  "LOGINOM_UPLOAD_GRANT_NOT_FOUND",
  "LOGINOM_UPLOAD_CANCELLED",
  "LOGINOM_UPLOAD_UNCERTAIN",
])

export function hostError(value: unknown) {
  const code =
    value instanceof Error
      ? value.message
      : value && typeof value === "object" && "error" in value
        ? value.error
        : value
  return typeof code === "string" && codes.has(code) ? code : "LOGINOM_HOST_REQUEST_FAILED"
}

const reasons: Record<string, string> = {
  LOGINOM_NETWORK_CLOSED: "Окно Loginom в закрытом контуре не открывается. Повтор не поможет: список задают в «Настройки → Сеть» или администратор.",
  LOGINOM_PACKAGE_BUSY: "С этим пакетом прямо сейчас работает другое действие Loginom. Этот вызов не выполнялся: подождите и повторите его.",
  LOGINOM_REPEAT_OUTSIDE: "Прошлый запуск этого узла мог уже отправить данные. Повторный запуск требует согласия пользователя; этот вызов не выполнялся.",
  LOGINOM_EXPORT_PLAN_UNAVAILABLE:
    "Схема не показывает, какие узлы выполнятся вместе с выбранным. Обнови схему через dock_workspace_observe и прочитай узел, который меняла правка.",
  LOGINOM_EXPORT_PLAN_BUSY:
    "Предыдущая операция ещё не закончена, поэтому узел не запускался. Дождись её через dock_node_wait и повтори чтение с новым operation_id.",
  LOGINOM_EXPORT_PLAN_UNREAD:
    "Loginom ещё перерисовывает схему, поэтому узел не запускался. Вызови dock_workspace_observe и повтори чтение с новым operation_id.",
  LOGINOM_NODE_OUTPUT_CLEANUP_UNCONFIRMED: "Освобождение источника образца ещё не подтверждено. Повторите вызов для проверки. Не закрывайте браузер, не сохранив пакет.",
  LOGINOM_COPY_ROLLBACK_UNCONFIRMED: "Не удалось подтвердить удаление временного файла копии. Следующая операция записи снова проверит состояние файла.",
  LOGINOM_COPY_ROLLBACK_PATH_OCCUPIED: "Исходный путь временного файла копии занят. Оба файла сохранены.",
  DASHBOARD_CANCELLED: "Операция dashboard отменена.",
  DASHBOARD_WRITE_UNKNOWN: "Результат публикации неизвестен. Проверьте версию на стенде; повторная запись автоматически не выполняется.",
  DASHBOARD_DELETE_BUSY: "Этот дашборд уже удаляется. Повторите запрос после завершения операции.",
  DASHBOARD_DELETE_UNKNOWN: "Не удалось подтвердить результат удаления версий. Повторная команда начнётся с проверки стенда.",
  DASHBOARD_STORAGE_UNAVAILABLE: "Не удалось прочитать хранилище публикаций или установить принадлежность версий.",
  DASHBOARD_VERSION_EXISTS: "Имя публикации уже занято. Существующая версия сохранена.",
  DASHBOARD_ACCESS_DENIED: "Недостаточно прав для чтения или записи публикации в Loginom.",
  DASHBOARD_ORIGIN_MISMATCH: "Подключение относится к другому стенду. Откройте dashboard заново из Studio.",
  LOGINOM_GENERATION_UNAVAILABLE: "Подключение изменилось. Откройте dashboard заново из Studio.",
  LOGINOM_FILE_TOO_LARGE: "Файл превышает лимит этого способа передачи.",
  LOGINOM_FILE_NOT_FOUND: "Файл не найден. Укажите существующий путь.",
  LOGINOM_FILE_NOT_REGULAR: "Нужен обычный файл, а не каталог или специальный файл.",
  LOGINOM_FILE_ACCESS_DENIED: "Доступ к файлу запрещён. Не повторяйте чтение обходным путём.",
  LOGINOM_ACCEPTED_FILE_CHANGED: "Файл изменился после принятия. Снова примите текущее содержимое в карточке операции.",
  LOGINOM_ACCEPTED_FILE_UNAVAILABLE: "Не удалось сверить текущее содержимое файла. Проверьте доступ к файлу и повторите действие.",
  LOGINOM_FILE_CHANGED: "Файл изменился. Заново выберите и подтвердите актуальный файл.",
  LOGINOM_UPLOAD_GRANT_NOT_FOUND: "Вызовите dock_action_describe и скопируйте из одной записи input_artifacts точные значения artifact_id и upload.grant_id. Передайте их как artifact_id и upload_grant_id.",
  LOGINOM_UPLOAD_CANCELLED: "Загрузка отменена.",
  LOGINOM_UPLOAD_UNCERTAIN: "Остановка или уборка загрузки не подтверждена. Не отправляйте файл повторно.",
}

// Private IPC carries only allowlisted details.
export function hostFailure(value: unknown) {
  const error = hostError(value)
  const source = value && typeof value === "object" && "details" in value ? value.details : undefined
  if (error === "LOGINOM_CALL_UNCERTAIN" && source && typeof source === "object" &&
    "checkWriteOutcome" in source && source.checkWriteOutcome === true) {
    const operationId = "operationId" in source && typeof source.operationId === "string" &&
      stepOperationIdPattern.test(source.operationId) ? source.operationId : undefined
    const operationRef = "operationRef" in source && Schema.is(WriteOperationRef)(source.operationRef)
      ? source.operationRef : undefined
    const lookAgain = "lookAgain" in source && source.lookAgain === true
    return { error, details: {
      checkWriteOutcome: true,
      reason: lookAgain
        ? "Ответ Loginom на это действие потерян: оно могло выполниться. Работу это не останавливает. Вызовите dock_prepare, посмотрите текущую схему и выполните только то, чего в ней не хватает."
        : "Исход записи в целевой пакет неизвестен. Не повторяйте запись. Прочитайте текущее состояние пакета и запросите проверку исхода исходного вызова.",
      ...(lookAgain ? { lookAgain: true as const } : {}),
      ...(operationId ? { operationId } : {}),
      ...(operationRef ? { operationRef } : {}),
    } }
  }
  const reason = reasons[error]
  if (!reason) return { error }
  if (error === "LOGINOM_ACCEPTED_FILE_CHANGED" && Schema.is(Schema.Struct({ fileConflict: AcceptedFileConflict }))(source)) {
    const { writeID, contents } = source.fileConflict
    return { error, details: { reason, fileConflict: { writeID, contents } } }
  }
  if (error === "LOGINOM_NETWORK_CLOSED") {
    const address = source && typeof source === "object" && "address" in source ? source.address : undefined
    const origin = typeof address === "string" ? URL.parse(address)?.origin : undefined
    if (!origin) return { error, details: { reason } }
    // The address crosses the private IPC with the code: each side names it again.
    return { error, details: { reason: `Закрытый контур: адреса Loginom ${origin} нет в списке разрешённых. ${reason}`, address: origin } }
  }
  if (error === "LOGINOM_COPY_ROLLBACK_PATH_OCCUPIED" && Schema.is(CopyRollbackPath)(source))
    return { error, details: { reason, path: source.path } }
  const details: { reason: string; actual?: number; limit?: number; hint?: string } = { reason }
  if (error === "LOGINOM_FILE_TOO_LARGE") {
    const fields: { actual?: unknown; limit?: unknown } = source && typeof source === "object" ? source : {}
    for (const key of ["actual", "limit"] as const) {
      const number = fields[key]
      if (typeof number === "number" && Number.isSafeInteger(number) && number >= 0) details[key] = number
    }
    details.hint = "Укажите путь; для больших файлов будет профиль и выборка. Сейчас выберите файл меньшего размера."
  }
  return { error, details }
}

export function hostException(value: unknown) {
  const failure = hostFailure(value)
  return Object.assign(new Error(failure.error), failure.details ? { details: failure.details } : {})
}

/** The reply to a dispatched write is lost. With `lookAgain` later writes are admitted, so the model looks and goes on. */
export function uncertainCall(operationId?: string, writeID?: string, lookAgain = false) {
  return hostException({
    error: "LOGINOM_CALL_UNCERTAIN",
    details: { checkWriteOutcome: true, operationId, operationRef: writeID && writeOperationRef(writeID), lookAgain },
  })
}

export function hostErrorText(value: unknown) {
  const failure = hostFailure(value)
  const details = failure.details
  if (!details) return failure.error
  if ("operationRef" in details) {
    const { operationRef: _, ...text } = details
    return failure.error + ": " + JSON.stringify(text)
  }
  return failure.error + ": " + JSON.stringify("fileConflict" in details ? { reason: details.reason } : details)
}

export function fileError(value: unknown) {
  const code = value && typeof value === "object" && "code" in value ? value.code : undefined
  const reason = value && typeof value === "object" && "reason" in value ? value.reason : undefined
  const tag = reason && typeof reason === "object" && "_tag" in reason ? reason._tag : undefined
  return hostException(
    ["ENOENT", "ENOTDIR"].includes(String(code)) || tag === "NotFound"
      ? "LOGINOM_FILE_NOT_FOUND"
      : ["EACCES", "EPERM"].includes(String(code)) || tag === "PermissionDenied"
        ? "LOGINOM_FILE_ACCESS_DENIED"
        : code === "EISDIR"
          ? "LOGINOM_FILE_NOT_REGULAR"
          : value,
  )
}
