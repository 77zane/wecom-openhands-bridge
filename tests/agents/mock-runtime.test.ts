import { describe, expect, it } from "vitest";

import { MockAgentRuntime } from "../../src/agents/mock/mock-agent-runtime.js";

describe("MockAgentRuntime contract", () => {
  it("创建会话后可以查询并继续运行", async () => {
    const runtime = new MockAgentRuntime();
    const created = await runtime.createSession({ sessionKey: "session-a" });

    expect(await runtime.getSession(created.ref)).toEqual(created);

    const events = [];
    for await (const event of runtime.run(created.ref, {
      messageId: "message-1",
      text: "hello",
      attachments: [],
    })) {
      events.push(event);
    }

    expect(events).toEqual([
      { type: "status_changed", status: "running" },
      { type: "message_completed", text: "mock:hello" },
      { type: "status_changed", status: "idle" },
    ]);
  });

  it("查询不存在的会话时返回null", async () => {
    const runtime = new MockAgentRuntime();

    await expect(
      runtime.getSession({ runtimeType: "mock", sessionId: "missing" }),
    ).resolves.toBeNull();
  });
});
