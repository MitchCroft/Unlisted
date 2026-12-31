/**
 * For a test that listens at one port of two addresses. The system chooses a port that is free at the first,
 * and another program can have it at the second. Then this does the work again, which gets another port.
 */
export async function onAFreePort<T>(work: () => Promise<T>): Promise<T> {
  for (let left = 10; ; left -= 1) {
    try {
      return await work();
    } catch (error) {
      const isTaken = error instanceof Error && 'code' in error && error.code === 'EADDRINUSE';
      if (!isTaken || left === 0) throw error;
    }
  }
}
