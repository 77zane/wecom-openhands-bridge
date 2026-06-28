import { describe, expect, it } from "vitest";

import { SessionScheduler } from "../../src/core/session/session-scheduler.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((innerResolve) => {
    resolve = innerResolve;
  });
  return { promise, resolve };
}

describe("SessionScheduler", () => {
  it("同一个session严格按提交顺序执行", async () => {
    const scheduler = new SessionScheduler();
    const firstGate = deferred<void>();
    const timeline: string[] = [];

    const first = scheduler.run("session-a", async () => {
      timeline.push("first:start");
      await firstGate.promise;
      timeline.push("first:end");
      return 1;
    });
    const second = scheduler.run("session-a", async () => {
      timeline.push("second:start");
      timeline.push("second:end");
      return 2;
    });

    await Promise.resolve();
    expect(timeline).toEqual(["first:start"]);

    firstGate.resolve();
    await expect(Promise.all([first, second])).resolves.toEqual([1, 2]);
    expect(timeline).toEqual([
      "first:start",
      "first:end",
      "second:start",
      "second:end",
    ]);
  });

  it("不同session不设置全局并发上限", async () => {
    const scheduler = new SessionScheduler();
    const gate = deferred<void>();
    const started: string[] = [];

    const first = scheduler.run("session-a", async () => {
      started.push("a");
      await gate.promise;
    });
    const second = scheduler.run("session-b", async () => {
      started.push("b");
      await gate.promise;
    });

    await Promise.resolve();
    expect(started.sort()).toEqual(["a", "b"]);

    gate.resolve();
    await Promise.all([first, second]);
  });

  it("前一个任务失败不会阻塞同session后续任务", async () => {
    const scheduler = new SessionScheduler();

    const failed = scheduler.run("session-a", async () => {
      throw new Error("boom");
    });
    const continued = scheduler.run("session-a", async () => "continued");

    await expect(failed).rejects.toThrow("boom");
    await expect(continued).resolves.toBe("continued");
  });
});
