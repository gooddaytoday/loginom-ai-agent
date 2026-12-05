export const artifactDeliveryRequestTimeout = 105_000;

// Bound the caller's wait for work that its owner will drain independently.
export async function awaitDeliveryStep(pending, deadlineAt, now) {
  if (deadlineAt === undefined) {
    await pending;
    return true;
  }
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
