import { net, type AuthInfo, type Session } from "electron"

export function updateRequest(
  url: string,
  session: Session,
  login: (auth: AuthInfo, callback: (username: string, password: string) => void) => void,
  origin?: string,
) {
  const request = net.request({ url, session, redirect: "manual" })
  request.on("login", login)
  let redirects = 0
  request.on("redirect", (_status, _method, location) => {
    const target = URL.parse(location)

    if (++redirects > 5 || target?.protocol !== "https:" || (origin && target.origin !== origin)) {
      request.emit("error", Error("LOGINOM_UPDATE_REDIRECT_INVALID"))

      return
    }

    request.followRedirect()
  })

  return request
}
