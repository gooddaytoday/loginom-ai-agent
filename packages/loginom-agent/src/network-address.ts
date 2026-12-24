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

export const administratorAddresses = () => locked(ServiceHost.network()?.current())?.allowed
