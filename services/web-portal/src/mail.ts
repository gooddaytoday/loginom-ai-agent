import { randomUUID } from "node:crypto"
import { createTransport } from "nodemailer"

export type Letter = { to: string; subject: string; text: string }

/** Sends through the SMTP server of `PORTAL_SMTP_URL`, or puts letters into `PORTAL_MAIL_DIR` for a check by hand. */
export function createMail(env: Record<string, string | undefined>): (letter: Letter) => Promise<void> {
  const directory = env.PORTAL_MAIL_DIR
  if (directory)
    return async (letter) => void (await Bun.write(`${directory}/${Date.now()}-${randomUUID()}.json`, JSON.stringify(letter)))

  if (!env.PORTAL_SMTP_URL || !env.PORTAL_MAIL_FROM) throw new Error("PORTAL_SMTP_URL and PORTAL_MAIL_FROM are required")
  const from = env.PORTAL_MAIL_FROM
  const transport = createTransport(env.PORTAL_SMTP_URL)
  return async (letter) => void (await transport.sendMail({ from, ...letter }))
}
