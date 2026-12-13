export function createKeyedQueue() {
  const tails: Map<string, Promise<void>> = new Map()
  return function run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = tails.get(key) ?? Promise.resolve()
    const next = previous.then(task, task)
    const guard = next.then(
      () => {},
      () => {},
    )
    tails.set(key, guard)
    void guard.then(() => {
      if (tails.get(key) === guard) tails.delete(key)
    })
    return next
  }
}
