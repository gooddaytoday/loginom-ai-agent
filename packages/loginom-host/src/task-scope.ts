import { Schema } from "effect"
import { SessionV1 } from "./session-v1"

export const Profile = Schema.Literals([
  "default", "loginom-automation", "loginom-dashboard", "package-review", "workflow-refactor",
])
export type Profile = typeof Profile.Type
export const Info = Schema.Struct({ taskMessageID: SessionV1.MessageID, profile: Profile })
export type Info = typeof Info.Type
export const Request = Schema.Struct({ mode: Schema.Literals(["bind", "request", "apply"]), scope: Info })
export type Request = typeof Request.Type

export function isAutomationProfile(profile: Profile | undefined) {
  return profile === "loginom-automation" || profile === "workflow-refactor"
}

export function permits(from: Profile, next: Profile) {
  return from !== "loginom-dashboard" && next !== "loginom-dashboard"
}

export * as HostTaskScope from "./task-scope"
