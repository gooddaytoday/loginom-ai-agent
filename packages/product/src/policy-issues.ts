/** What can be wrong with the administrator's file. Apart from its reader, for the screens that name the fault. */
export const policyIssues = [
  "syntax",
  "unreadable",
  "permissions",
  "unchecked",
  "document",
  "unknown",
  "network",
  "allowed",
  "loginom",
  "models",
  "updates",
  "channel",
  "feedUrl",
] as const
export type PolicyIssue = (typeof policyIssues)[number]
