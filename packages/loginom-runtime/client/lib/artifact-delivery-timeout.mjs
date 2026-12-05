export const artifactDeliveryRequestTimeout = 105_000;

// Enqueue the original record once, even when the caller can no longer wait
// for its acknowledgement. Later records still follow it in the journal.
export async function awaitDeliveryAudit(write, deadlineAt, now) {
  const pending = write();
  const remaining = deadlineAt - now();
  if (remaining <= 0) {
    void pending.catch(() => {});
    return false;
  }
  let timer;
  try {
    return await Promise.race([
      pending.then(() => true),
      new Promise(resolve => { timer = setTimeout(() => resolve(false), remaining); }),
    ]);
  } finally { clearTimeout(timer); }
}
