import type { TextMessage, WsFrame, WsFrameHeaders } from "@wecom/aibot-node-sdk";
import { describe, expect, it, vi } from "vitest";

import type { AgentRuntime, AgentSessionRef } from "../../src/agents/agent-runtime.js";
import { MockAgentRuntime } from "../../src/agents/mock/mock-agent-runtime.js";
import { EnsureAgentSessionService } from "../../src/core/session/ensure-agent-session.js";
import { InMemorySessionBindingRepository } from "../../src/core/session/in-memory-session-binding-repository.js";
import { SessionScheduler } from "../../src/core/session/session-scheduler.js";
import { SqliteProcessedMessageRepository } from "../../src/infrastructure/sqlite/sqlite-processed-message-repository.js";
import type { WeComTextResponder } from "../../src/wecom/wecom-text-responder.js";
import { WeComTextMessageHandler } from "../../src/wecom/wecom-text-message-handler.js";

describe("WeComTextMessageHandler", () => {
  it("runs the agent and actively sends single-chat replies to the originating user", async () => {
    const runtime = new CountingRuntime();
    const responder = new RecordingResponder();
    const processed = new SqliteProcessedMessageRepository(":memory:");
    const handler = createHandler(runtime, responder, processed);
    const original = textFrame("msg-1", "single", "hello");

    await handler.handle(original);

    expect(responder.started).toEqual([]);
    expect(responder.completed).toEqual([]);
    expect(responder.sent).toEqual([{ targetId: "user-1", content: "mock:hello" }]);
    expect(runtime.createdOptions[0]?.title).toMatch(/^单聊-user-1-\d{8}-\d{6}$/);
    await expect(processed.findByMessageId("msg-1")).resolves.toMatchObject({
      status: "COMPLETED",
      sessionKey: "wecom:bot-1:single:user:user-1",
    });
    processed.close();
  });

  it("does not execute or reply twice when WeCom redelivers the same msgid", async () => {
    const runtime = new CountingRuntime();
    const responder = new RecordingResponder();
    const processed = new SqliteProcessedMessageRepository(":memory:");
    const handler = createHandler(runtime, responder, processed);
    const callback = textFrame("msg-duplicate", "group", "once");

    await handler.handle(callback);
    await handler.handle(callback);

    expect(runtime.runCount).toBe(1);
    expect(responder.started).toHaveLength(0);
    expect(responder.completed).toHaveLength(0);
    expect(responder.sent).toEqual([{ targetId: "group-1", content: "@user-1 mock:once" }]);
    processed.close();
  });

  it("uses active sendMessage for group text replies", async () => {
    const runtime = new CountingRuntime();
    const responder = new RecordingResponder();
    const processed = new SqliteProcessedMessageRepository(":memory:");
    const handler = createHandler(runtime, responder, processed);

    await handler.handle(textFrame("msg-group", "group", "hello group"));

    expect(responder.started).toHaveLength(0);
    expect(responder.completed).toHaveLength(0);
    expect(responder.sent).toEqual([{ targetId: "group-1", content: "@user-1 mock:hello group" }]);
    expect(runtime.createdOptions[0]?.title).toMatch(/^群聊-group-1-\d{8}-\d{6}$/);
    await expect(processed.findByMessageId("msg-group")).resolves.toMatchObject({
      status: "COMPLETED",
      sessionKey: "wecom:bot-1:group:group-1",
    });
    processed.close();
  });

  it("recreates a lost backend binding, sends a recovery notice, then runs the agent", async () => {
    const runtime = new CountingRuntime();
    const responder = new RecordingResponder();
    const processed = new SqliteProcessedMessageRepository(":memory:");
    const bindings = new InMemorySessionBindingRepository();
    await bindings.claimCreating({
      sessionKey: "wecom:bot-1:group:group-1",
      runtimeType: "mock",
      proposedRuntimeSessionId: "missing-agent-session",
    });
    await bindings.markActive("wecom:bot-1:group:group-1", {
      runtimeType: "mock",
      sessionId: "missing-agent-session",
    });
    const handler = createHandler(runtime, responder, processed, bindings);

    await handler.handle(textFrame("msg-lost", "group", "hello"));

    expect(runtime.createCount).toBe(1);
    expect(runtime.runCount).toBe(1);
    expect(responder.sent).toHaveLength(2);
    expect(responder.sent[0]?.content).toContain("@user-1");
    expect(responder.sent[0]?.content).toContain("已有会话记录");
    expect(responder.sent[0]?.content).toContain("后端 Agent 已不存在");
    expect(responder.sent[0]?.content).toContain("旧 Agent：missing-agent-session");
    expect(responder.sent[0]?.content).toContain("新 Agent：");
    expect(responder.sent[1]).toEqual({ targetId: "group-1", content: "@user-1 mock:hello" });
    await expect(bindings.findBySessionKey("wecom:bot-1:group:group-1")).resolves.toMatchObject({
      status: "ACTIVE",
    });
    await expect(processed.findByMessageId("msg-lost")).resolves.toMatchObject({
      status: "COMPLETED",
    });
    processed.close();
  });

  it("uses a callback nickname for group reply text mentions when WeCom includes one", async () => {
    const runtime = new MockAgentRuntime();
    const responder = new RecordingResponder();
    const processed = new SqliteProcessedMessageRepository(":memory:");
    const handler = createHandler(runtime, responder, processed);
    const frame = textFrame("msg-group-name", "group", "hello name") as WsFrame<TextMessage & {
      from: { userid: string; nickname: string };
    }>;
    frame.body!.from.nickname = "张三";

    await handler.handle(frame);

    expect(responder.sent).toEqual([{ targetId: "group-1", content: "@张三 mock:hello name" }]);
    processed.close();
  });

  it("uses a top-level sender name for group reply text mentions when WeCom includes one", async () => {
    const runtime = new MockAgentRuntime();
    const responder = new RecordingResponder();
    const processed = new SqliteProcessedMessageRepository(":memory:");
    const handler = createHandler(runtime, responder, processed);
    const frame = textFrame("msg-group-sender-name", "group", "hello sender") as WsFrame<TextMessage & {
      sender_name: string;
    }>;
    frame.body!.sender_name = "王震";

    await handler.handle(frame);

    expect(responder.sent).toEqual([{ targetId: "group-1", content: "@王震 mock:hello sender" }]);
    processed.close();
  });
});

function createHandler(
  runtime: AgentRuntime,
  responder: WeComTextResponder,
  processed: SqliteProcessedMessageRepository,
  bindings = new InMemorySessionBindingRepository(),
): WeComTextMessageHandler {
  const ensureSession = new EnsureAgentSessionService(bindings, () => runtime);
  return new WeComTextMessageHandler({
    runtime,
    ensureSession,
    processedMessages: processed,
    scheduler: new SessionScheduler(),
    responder,
  });
}

class RecordingResponder implements WeComTextResponder {
  readonly started: Array<{ frame: WsFrameHeaders; content: string }> = [];
  readonly completed: string[] = [];
  readonly sent: Array<{ targetId: string; content: string }> = [];

  async beginTextStream(frame: WsFrameHeaders, content: string) {
    this.started.push({ frame, content });
    return {
      complete: async (finalContent: string) => {
        this.completed.push(finalContent);
      },
    };
  }

  async replyText(frame: WsFrameHeaders, content: string): Promise<void> {
    const stream = await this.beginTextStream(frame, content);
    await stream.complete(content);
  }

  async sendText(targetId: string, content: string): Promise<void> {
    this.sent.push({ targetId, content });
  }
}

class CountingRuntime extends MockAgentRuntime {
  createCount = 0;
  runCount = 0;
  readonly createdOptions: Array<{ sessionKey: string; preferredSessionId?: string; title?: string }> = [];

  override async createSession(options: { sessionKey: string; preferredSessionId?: string; title?: string }) {
    this.createCount += 1;
    this.createdOptions.push(options);
    return super.createSession(options);
  }

  override async *run(ref: AgentSessionRef, input: Parameters<AgentRuntime["run"]>[1]) {
    this.runCount += 1;
    yield* super.run(ref, input);
  }
}

function textFrame(
  msgid: string,
  chattype: "single" | "group",
  content: string,
): WsFrame<TextMessage> {
  return {
    headers: { req_id: `req-${msgid}` },
    body: {
      msgid,
      aibotid: "bot-1",
      ...(chattype === "group" ? { chatid: "group-1" } : {}),
      chattype,
      from: { userid: "user-1" },
      msgtype: "text" as TextMessage["msgtype"],
      text: { content },
    },
  };
}
