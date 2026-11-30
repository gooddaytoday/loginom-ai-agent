import { profileDirectory, profileService as loginomServer } from "./profile-service"

export { loginomServer }

export type LoginomServer = NonNullable<ReturnType<typeof loginomServer>>

export async function loginomLocation(server: LoginomServer, signal: AbortSignal) {
  const directory = await profileDirectory(server, signal)

  if (!directory) throw Error("Loginom location unavailable")

  return { directory }
}
