export function bundledNodeRelativePath() {
  return process.platform === "win32" ? "bin/node.exe" : "bin/node"
}
