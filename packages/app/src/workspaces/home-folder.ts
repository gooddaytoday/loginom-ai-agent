import { pathKey } from "./path-key"

/**
 * The person's home folder is never a project of theirs: the app's server runs there, so any request that names no
 * directory registers it. False while the home folder is unknown.
 */
export function isHomeFolder(directory: string | undefined, home: string) {
  return !!home && !!directory && pathKey(directory) === pathKey(home)
}
