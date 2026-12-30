import { open, readFile, rename, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"

export function validationPhasesPath(directory, chat) {
  return join(directory, `startup-phases-${chat}.jsonl`)
}

export async function publishValidationPhases(directory, chat, checked = false) {
  const pending = validationPhasesPath(directory, chat)
  const filtered = pending + ".tmp"
  try {
    const text = await readFile(pending, "utf8")
    // A killed writer can leave a partial last line.
    let rows = text.slice(0, text.lastIndexOf("\n") + 1)
    if (checked) {
      rows = rows.split("\n").filter(line => !line || JSON.parse(line).phase !== "login.navigation").join("\n")
      // Remove navigation from the pending file even if publishing fails.
      await writeFile(filtered, rows, { mode: 0o600 })
      await rename(filtered, pending)
    }
    if (rows) {
      const bytes = Buffer.from(rows)
      const journal = await open(join(directory, "startup-phases.jsonl"), "a", 0o600)
      try {
        // Append the block with one write alongside other validation processes.
        if ((await journal.write(bytes)).bytesWritten !== bytes.length) return
      } finally {
        await journal.close()
      }
    }
    await rm(pending, { force: true })
  } catch {
    // Keep any unpublished phases without changing the validation result.
  } finally {
    await rm(filtered, { force: true }).catch(() => undefined)
  }
}
