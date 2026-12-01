import { chmod, mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"

// A stand-in for libsecret's `secret-tool`, so no test reaches the user's keyring: `store` keeps what it reads from
// stdin in `<directory>/vault/<last attribute>` (the profile hash of `linux-secret-service.ts`), `lookup` prints it
// back or exits 1 without output, as `secret-tool` does for a missing item. Put `bin` first on PATH and give
// DBUS_SESSION_BUS_ADDRESS any value.
export async function secretTool(directory: string) {
  const bin = join(directory, "bin")
  const vault = join(directory, "vault")
  await mkdir(bin, { recursive: true, mode: 0o700 })
  await mkdir(vault, { recursive: true, mode: 0o700 })
  await writeFile(
    join(bin, "secret-tool"),
    [
      "#!/bin/sh",
      'eval "item=\\${$#}"',
      `vault=${JSON.stringify(vault)}`,
      'if [ -f "$vault/locked" ]; then echo "Secret Service is locked" >&2; exit 1; fi',
      'case "$1" in',
      '  lookup) [ ! -f "$vault/quiet-lock" ] && [ -f "$vault/$item" ] || exit 1; cat "$vault/$item" ;;',
      '  search) if [ -f "$vault/$item" ]; then echo "[matching item]"; fi ;;',
      '  store) cat > "$vault/$item" ;;',
      "  *) exit 2 ;;",
      "esac",
      "",
    ].join("\n"),
  )
  await chmod(join(bin, "secret-tool"), 0o700)
  return { bin, vault, environment: { PATH: `${bin}:${process.env.PATH ?? ""}`, DBUS_SESSION_BUS_ADDRESS: "unix:path=/nonexistent/loginom-test-bus" } }
}
