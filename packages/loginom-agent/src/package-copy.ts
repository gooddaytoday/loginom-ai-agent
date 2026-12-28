import {
  CopyAccessDenied,
  CopyBusy,
  CopyCompareRequest,
  CopyComparison,
  CopySaveCheckRequest,
  CopyEmpty,
  CopyExists,
  CopyReplacement,
  CopyReply,
  CopyRestore,
  RestoreSelection,
  CopyReviewSelection,
  CopySaveCheck,
  CopySaveRequest,
  CopyRollbackPath,
  CopyStatus,
  CopyStatusRequest,
  CopyUndoTarget,
  CopyVersion,
  ReplacementSelection,
  type CopyRequest,
} from "@loginom-ai-agent/loginom-host/package-copy"
import type { Plugin } from "@opencode/plugin"
import type { RpcCallContext } from "@opencode/plugin/promise/rpc"
import { SessionID } from "@opencode/schema/session-id"
import { Option, Schema } from "effect"
import { PackagePath } from "@loginom-ai-agent/loginom-host/package-access"
import { showWindow } from "./browser-window"
import { ServiceHost } from "./host"
import { visiblePackageAccess } from "./package-access"

const standard = Schema.toStandardSchemaV1
const empty = standard(CopyEmpty)
const target = { sessionID: SessionID }
const errors = {
  package_busy: standard(CopyBusy),
  path_exists: standard(CopyExists),
  rollback_path_occupied: standard(CopyRollbackPath),
  access_denied: standard(CopyAccessDenied),
  copy_missing: empty,
  copy_changed: empty,
  package_identity_mismatch: empty,
  original_recovered: empty,
  not_applied: empty,
  package_too_large: empty,
  state_check_required: empty,
}
const rpc = {
  id: "loginom.package-copy",
  methods: {
    status: { input: standard(CopyStatusRequest), output: standard(CopyStatus), errors },
    compare: { input: standard(CopyCompareRequest), output: standard(CopyComparison), errors },
    "check-save": { input: standard(CopySaveCheckRequest), output: standard(CopySaveCheck), errors },
    "save-version": { input: standard(CopySaveRequest), output: standard(CopyVersion), errors },
    open: { input: standard(Schema.Struct({ ...target, path: PackagePath })), output: standard(CopyRestore), errors },
    "undo-save": { input: standard(Schema.Struct({ ...target, ...CopyUndoTarget })), output: empty, errors },
    "replace-original": {
      input: standard(Schema.Struct({ sessionID: SessionID, confirmed: Schema.Literal(true), ...ReplacementSelection })),
      output: standard(CopyReplacement),
      errors,
    },
    "restore-previous": {
      input: standard(Schema.Struct({ ...target, ...RestoreSelection })),
      output: standard(CopyRestore),
      errors,
    },
    discard: { input: standard(Schema.Struct({ ...target, ...CopyReviewSelection })), output: empty, errors },
  },
  events: {},
} as const

const unknownState = "Не удалось подтвердить состояние пакета. Проверьте пакет в Loginom."

export function registerPackageCopy(ctx: Plugin.Context, access: {
  owns: (sessionID: SessionID) => Promise<boolean>
  save: (sessionID: SessionID) => Promise<boolean>
}) {
  async function execute<S extends typeof CopyVersion | typeof CopyEmpty | typeof CopyReplacement | typeof CopyRestore | typeof CopySaveCheck>(
    sessionID: SessionID,
    request: CopyRequest,
    schema: S,
    call: RpcCallContext<typeof rpc.methods.discard>,
  ) {
    if (!(await access.owns(sessionID)) || (request.action !== "open" && !(await access.save(sessionID))))
      return call.error("access_denied", "Нет прав для доступа к пакету.", {})
    if (call.signal.aborted) return call.error("not_applied", "Операция отменена до запуска.", {})
    const lease = await ServiceHost.acquire(sessionID).catch(() => undefined)
    if (!lease) return call.error("not_applied", "Окно Loginom недоступно. Операция не запущена.", {})
    const result = await lease
      .packageCopy(request, call.signal)
      .then(Schema.decodeUnknownOption(CopyReply))
      .catch(() => Option.none())
      .finally(() => ServiceHost.release(lease))
    if (Option.isNone(result)) return call.error("state_check_required", unknownState, {})
    if ("output" in result.value) {
      const output = Schema.decodeUnknownOption(schema)(result.value.output)
      if (Option.isNone(output)) return call.error("state_check_required", unknownState, {})
      if (request.action === "open") {
        const shown = await showWindow({ sessionID }).catch(() => "no-window")
        if (shown !== "focused" && shown !== "taskbar")
          return call.error("not_applied", "Видимое окно Loginom недоступно.", {})
      }
      return output.value
    }
    const { code, data } = result.value.failure
    switch (code) {
      case "package_busy": {
        if (data.kind !== "other_conversation") {
          if (request.action === "replace-original" || request.action === "restore-previous")
            return call.error("package_busy", "Исходный пакет занят. Закройте его в Loginom и повторите действие.",
              { ...data, next_step: "close_original_and_retry" })
          return call.error("package_busy", "Пакет занят.", data)
        }
        const access = await visiblePackageAccess(
          { packagePath: data.packagePath, kind: data.kind, sessionId: data.sessionID },
          (id) => ctx.session.get({ sessionID: id }),
        )
        const visible =
          access?.kind === "other_conversation"
            ? data
            : ({ packagePath: data.packagePath, kind: "read_only", lockMarker: "unknown" } as const)
        return call.error("package_busy", "Пакет занят.", visible)
      }
      case "path_exists":
        return call.error(code, "Пакет с таким именем уже существует.", data)
      case "rollback_path_occupied":
        return call.error(code, "Исходный путь временного файла копии занят. Оба файла сохранены.", data)
      case "access_denied":
        return call.error(code, "Нет прав для изменения пакета.", data)
      case "copy_missing":
        return call.error(code, "Копия пакета не найдена.", {})
      case "copy_changed":
        return call.error(code, "Пакет изменился после сверки карточки.", {})
      case "package_identity_mismatch":
        return call.error(code, "Не удалось подтвердить, что версия относится к исходному пакету. Проверьте GUID пакета в XML и BIN.", {})
      case "original_recovered":
        return call.error(code, "Исходный пакет восстановлен после прерванной операции. Для повторной замены нужна актуальная сверка.", {})
      case "not_applied":
        return call.error(code, "Операция не применена. Проверьте доступность пакета и его текущую версию.", {})
      case "package_too_large":
        return call.error(code, "Копирование поддерживает пакеты размером до 32 МиБ.", {})
      case "state_check_required":
        return call.error(code, unknownState, {})
    }
  }
  return ctx.rpc.register(rpc, {
    status: async (input, call) => await access.owns(input.sessionID)
      ? ServiceHost.packageCopyStatus(input, call.signal)
      : call.error("access_denied", "Нет прав для доступа к пакету.", {}),
    compare: async (input, call) => await access.owns(input.sessionID)
      ? ServiceHost.packageCopyCompare(input, call.signal)
      : call.error("access_denied", "Нет прав для доступа к пакету.", {}),
    "check-save": ({ sessionID, ...selection }, call) =>
      execute(sessionID, { action: "check-save", ...selection }, CopySaveCheck, call),
    "save-version": ({ sessionID, ...selection }, call) =>
      execute(sessionID, { action: "save-version", ...selection }, CopyVersion, call),
    open: ({ sessionID, path }, call) => execute(sessionID, { action: "open", path }, CopyRestore, call),
    "undo-save": ({ sessionID, ...target }, call) => execute(sessionID, { action: "undo-save", ...target }, CopyEmpty, call),
    "replace-original": ({ sessionID, ...selection }, call) =>
      execute(
        sessionID,
        {
          action: "replace-original",
          ...selection,
        },
        CopyReplacement,
        call,
      ),
    "restore-previous": ({ sessionID, ...target }, call) =>
      execute(
        sessionID,
        {
          action: "restore-previous",
          ...target,
        },
        CopyRestore,
        call,
      ),
    discard: ({ sessionID, ...selection }, call) => execute(sessionID, { action: "discard", ...selection }, CopyEmpty, call),
  })
}
