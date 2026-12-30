export const macSigningSkipped = "signing: none (как 0.4.5)"

export function isDeveloperId(identity: string, teamId: string) {
  return (
    /^[A-Z0-9]{10}$/.test(teamId) &&
    /^Developer ID Application: [^"\x00-\x1f\\]+ \([A-Z0-9]{10}\)$/.test(identity) &&
    identity.endsWith(`(${teamId})`)
  )
}
