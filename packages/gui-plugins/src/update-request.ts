import { net, type AuthInfo, type Session } from "electron"
import { updateTargetAllowed, type UpdateSource } from "./update-feed"

export function updateRequest(
  url: string,
  session: Session,
  source: UpdateSource,
  login: (auth: AuthInfo, callback: (username: string, password: string) => void) => void,
) {
  if (!updateTargetAllowed(url, source)) throw Error("LOGINOM_UPDATE_TARGET_INVALID")
  const request = net.request({ url, session, redirect: "manual" })
  request.on("login", login)
  let redirects = 0
  request.on("redirect", (_status, _method, location) => {
    if (++redirects > 5 || URL.parse(location)?.protocol !== "https:" || !updateTargetAllowed(location, source)) {
      request.emit("error", Error("LOGINOM_UPDATE_REDIRECT_INVALID"))
      request.abort()

      return
    }

    request.followRedirect()
  })

  return request
}
