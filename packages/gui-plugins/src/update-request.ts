import { net, type AuthInfo, type Session } from "electron"
import type { UpdateSource } from "./update-feed"

export function updateRequest(
  url: string,
  session: Session,
  source: UpdateSource,
  login: (auth: AuthInfo, callback: (username: string, password: string) => void) => void,
) {
  const base = source.kind === "policy" ? new URL(source.base) : undefined
  const request = net.request({ url, session, redirect: "manual" })
  request.on("login", login)
  let redirects = 0
  request.on("redirect", (_status, _method, location) => {
    const target = URL.parse(location)

    if (
      ++redirects > 5 ||
      target?.protocol !== "https:" ||
      (base &&
        (target.origin !== base.origin ||
          !target.pathname.startsWith(base.pathname) ||
          target.username ||
          target.password))
    ) {
      request.emit("error", Error("LOGINOM_UPDATE_REDIRECT_INVALID"))

      return
    }

    request.followRedirect()
  })

  return request
}
