import {
  type DefaultError,
  type QueryClient,
  type QueryKey,
  type UndefinedInitialDataOptions,
  createQuery,
} from "@tanstack/solid-query"
import { type Accessor, createMemo, createRoot, onCleanup } from "solid-js"

export function createServerQuery<
  TQueryFnData = unknown,
  TError = DefaultError,
  TData = TQueryFnData,
  TQueryKey extends QueryKey = QueryKey,
>(
  options: UndefinedInitialDataOptions<TQueryFnData, TError, TData, TQueryKey>,
  queryClient: Accessor<QueryClient>,
) {
  // @tanstack/solid-query v5 runs the client subscriber before swapping observers
  // when a dynamic queryClient accessor changes, so isolate each client in its own root.
  return createMemo(() => {
    const client = queryClient()
    let dispose = () => {}
    const query = createRoot((d) => {
      dispose = d
      return createQuery(options, () => client)
    })
    onCleanup(dispose)
    return query
  })
}
