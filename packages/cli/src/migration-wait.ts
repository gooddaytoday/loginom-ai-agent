import type { Flock } from "@opencode/util/flock"
import { EOL } from "node:os"

const prefix = "Waiting for the migration lock for "

export function announceMigrationWait({ key, attempt }: Flock.WaitEvent) {
  if (attempt === 1)
    process.stderr.write(`${prefix}${key}. A stale lock is reclaimed after 60 seconds without a heartbeat.${EOL}`)
}

export function forwardMigrationWait(line: string) {
  if (!line.startsWith(prefix)) return false
  process.stderr.write(line + EOL)
  return true
}
