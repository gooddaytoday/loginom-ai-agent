/** The managed window answers one schema read at a time, so the reads of one conversation wait for each other. */
export function createReadQueue() {
  const pending = new Map<string, Promise<void>>()

  return function queued<Result>(key: string, run: () => Promise<Result>) {
    const result = (pending.get(key) ?? Promise.resolve()).then(run)

    const settled: Promise<void> = result.then(
      () => done(),
      () => done(),
    )

    function done() {
      if (pending.get(key) === settled) pending.delete(key)
    }

    pending.set(key, settled)

    return result
  }
}

/** A window busy at the end of a turn gives no answer; `wait` says whether asking once more still makes sense. */
export async function askAgain<Result>(
  read: () => Promise<Result>,
  answered: (result: Result) => boolean,
  wait: () => Promise<boolean>,
) {
  const first = await read()

  if (answered(first) || !(await wait())) return first

  return read()
}
