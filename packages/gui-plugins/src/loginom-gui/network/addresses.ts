/** The administrator's addresses inside a sentence. */
export const allowedAddresses = (
  ctx: { t: (key: "network.mode.addresses.none") => string },
  addresses: readonly string[] = [],
) => addresses.join(", ") || ctx.t("network.mode.addresses.none")
