import { isCopyQuestion, settingRules } from "@loginom-ai-agent/product/permissions"
import type { PermissionRequest } from "@opencode/client/promise"

type Request = Pick<PermissionRequest, "action" | "resources" | "metadata">

export function conversationScope(request: Request) {
  if (settingRules("read").some((rule) => rule.action === request.action)) return "scopeRead"

  switch (request.action) {
    case "edit":
      return "scopeWrite"
    case "loginom_dock_action_run":
    case "dashboard_publish":
      return "scopeSave"
    case "loginom_dock_prepare":
      return isLocalPackagePreparation(request) && isCopyQuestion(request.metadata) ? "scopeCopy" : undefined
    case "loginom_dock_node_apply":
      return request.resources.every((resource) => resource.startsWith("exports.")) ? "scopeExport" : undefined
    case "webfetch":
    case "websearch":
      return "scopeWeb"
  }
}

const productDescriptions = {
  loginom_dock_artifact_deliver: "permissionUploadData",
  loginom_file_admit: "permissionRead",
  loginom_file_profile: "permissionRead",
  loginom_file_scan: "permissionRead",
  loginom_file_sample: "permissionRead",
  dashboard_publish: "permissionPublish",
  dashboard_delete: "permissionDelete",
  shell: "permissionShell",
} as const

const coreActions: readonly string[] = ["read", "glob", "grep", "edit", "external_directory", "webfetch", "websearch"]

function isLocalPackagePreparation(request: Request) {
  return request.action === "loginom_dock_prepare" && request.resources.length === 1 && request.resources[0] === "local_package"
}

export function isPackageUpload(request: Request) {
  return isLocalPackagePreparation(request) && !isCopyQuestion(request.metadata)
}

export function permissionDescription(request: Request) {
  if (isPackageUpload(request)) return "permissionUploadData"

  if (Object.hasOwn(productDescriptions, request.action)) {
    // SAFETY: The own-key check above rules out inherited and missing properties.
    return productDescriptions[request.action as keyof typeof productDescriptions]
  }

  switch (conversationScope(request)) {
    case "scopeCopy":
      return "permissionCopy"
    case "scopeSave":
      return "permissionSave"
    case "scopeExport":
      return "permissionExport"
  }

  if (coreActions.includes(request.action)) return "permissionAction"
}

export function packageLocation(path: string | undefined) {
  if (!path) return {}
  const separator = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"))
  const root = separator === 0 || (separator === 2 && path[1] === ":")

  return {
    name: path.slice(separator + 1),
    folder: separator < 0 ? undefined : path.slice(0, separator + Number(root)),
  }
}
