export class SessionScheduler {
  readonly #tails = new Map<string, Promise<void>>();

  run<T>(sessionKey: string, task: () => Promise<T>): Promise<T> {
    const previous = this.#tails.get(sessionKey);
    let result: Promise<T>;
    if (previous) {
      result = previous.then(task);
    } else {
      try {
        result = task();
      } catch (error) {
        result = Promise.reject(error);
      }
    }
    const tail = result.then(
      () => undefined,
      () => undefined,
    );

    this.#tails.set(sessionKey, tail);
    void tail.finally(() => {
      if (this.#tails.get(sessionKey) === tail) {
        this.#tails.delete(sessionKey);
      }
    });

    return result;
  }

  hasPending(sessionKey: string): boolean {
    return this.#tails.has(sessionKey);
  }
}
