import { Product } from "@loginom-ai-agent/product"
import { NetworkMode } from "@loginom-ai-agent/product/network-mode"
import { ServiceHost } from "./host"

// The forms «Loginom» and «Свой сервер» while the administrator's file closes the network: only the addresses of that
// file. Without the file an employee may enter any address; once saved, it joins the list of the contour.
const locked = (network: NetworkMode.Snapshot | undefined) =>
  network?.managed && network.mode === "closed" ? network : undefined

/** The list of the closed network when a form may not use `address`. */
export async function refusedAddress(address: string) {
  const network = await ServiceHost.network()?.snapshot()
  return network && !NetworkMode.accepts(network, address) ? network.allowed : undefined
}

/** Loginom the administrator connects for everybody. */
export const administratorLoginom = () => ServiceHost.network()?.current()?.connections?.loginom

/** Whether `address` is Loginom named by `named`. A server may open it deeper than its name says, usually on /app/. */
export function opensAt(named: string, address: string) {
  const [at, url] = [new URL(named), new URL(address)]
  if (at.origin !== url.origin) return false
  // The public stand has one Loginom, saved with or without its path.
  if (at.hostname === new URL(Product.connection.url).hostname) return true
  return `${url.pathname}/`.startsWith(at.pathname.replace(/\/*$/u, "/"))
}

export const administratorAddresses = () => locked(ServiceHost.network()?.current())?.allowed
