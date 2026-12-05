import type { packageList as russianPackageList, repeatQuestion as russianRepeatQuestion } from "./ru"

export const packageList = {
  sessionLimit: "All Loginom sessions in your organization are in use.",
  notConnected: "Connect to Loginom to choose a package.",
  recovering: "The Loginom connection is being restored. Try again later.",
  connecting: "Connecting to Loginom. Try again later.",
  connectionFailed: "Could not connect to Loginom. Open the connection settings.",
  cleanupFailed: "Could not finish reading the Loginom folder. Try again.",
  cancelled: "Reading the folder was cancelled.",
  connectionChanged: "The connection changed. Reload it before trying again.",
  unavailable: "Could not read the Loginom folder. Check the connection and access permissions.",
  searchExpired: "The search ended or the connection changed. Start a new search.",
} satisfies Record<keyof typeof russianPackageList, string>

export const repeatQuestion = {
  title: "Repeated action",
  summary: "The agent ran {{action}} twice with the same settings",
  message: "The agent is about to run {{action}} for the third time with the same settings.",
  continue: "Continue",
  stop: "Stop",
  hint: "Give the agent a hint",
  hintTitle: "Give the agent a hint (optional)",
} satisfies Record<keyof typeof russianRepeatQuestion, string>
