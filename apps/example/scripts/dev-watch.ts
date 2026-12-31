/**
 * Returns a function that runs `task` shortly after the last call, so that the several events of
 * one save give one run. Runs never overlap: a call during a run starts another one after it.
 */
export function settled(task: () => Promise<void>, delayMs = 150): () => void {
  let timer: NodeJS.Timeout | undefined;
  let last = Promise.resolve();
  return () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      last = last.then(task).catch((error: unknown) => console.error('dev:', error));
    }, delayMs);
  };
}
