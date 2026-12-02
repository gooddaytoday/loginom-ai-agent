import { createRedactor } from "../../loginom-runtime/client/lib/redact.mjs"
import type { SkillDraft, SkillExportLocation } from "./own-skills-contract"

const redactor = createRedactor([], { logQueries: true })
const fileUri = /\bfile:[\\/]+/iu
const unixPath = /(?<![\p{L}\p{N}_.~$%@\\/<-])\/(?=[\p{L}\p{N}_.%+~-])/u
const homePath = /(?<![\p{L}\p{N}_.~$%@\\/<-])~[\p{L}\p{N}_.-]*[\\/]/u
const windowsDrive = /(?<![\p{L}\p{N}_.~$%@\\/-])[a-z]:[\\/]/iu
const windowsShare = /(?<![\p{L}\p{N}_.~$%@\\/:-])(?:\\{2,}|\/\/|\\(?:users|documents and settings)[\\/])(?=[^\s\\/])/iu
const localPaths = [fileUri, unixPath, homePath, windowsDrive, windowsShare]
const secret = /\[redacted\]|\[credential operation omitted\]/

function sensitive(text: string) {
  // The native diagnostic formatter also trims text and hides parts of ordinary URLs.
  return (
    localPaths.some((pattern) => pattern.test(text)) ||
    redactor.text(text, true) !== text ||
    redactor.nativeIntervals(text).some((edit) => secret.test(edit.replacement))
  )
}

export function skillExportFindings(draft: SkillDraft) {
  const locations: SkillExportLocation[] = []
  for (const part of ["name", "description", "instructions"] as const) {
    if (sensitive(draft[part])) locations.push({ part })
  }
  for (const [index, file] of draft.files.entries()) {
    if (sensitive(file.path) || sensitive(file.text)) locations.push({ part: "reference", number: index + 1 })
  }
  return locations
}
