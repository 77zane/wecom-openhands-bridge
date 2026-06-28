import { createServer, type Server } from "node:http";
import { once } from "node:events";

import { afterEach, describe, expect, it } from "vitest";

import { OpenHandsRuntime } from "../../src/agents/openhands/openhands-runtime.js";

const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map(async (server) => {
    server.close();
    await once(server, "close");
  }));
});

describe("OpenHandsRuntime", () => {
  it("creates a conversation through an async start task", async () => {
    let taskReads = 0;
    const { baseUrl, requests } = await startJsonServer((request) => {
      if (request.method === "POST" && request.path === "/api/v1/app-conversations") {
        return { status: 200, body: { id: "task-1", status: "WORKING" } };
      }
      if (request.path === "/api/v1/app-conversations/start-tasks?ids=task-1") {
        taskReads += 1;
        return {
          status: 200,
          body: [{
            id: "task-1",
            status: taskReads === 1 ? "STARTING_CONVERSATION" : "READY",
            app_conversation_id: taskReads === 1 ? null : "11111111-1111-4111-8111-111111111111",
            sandbox_id: taskReads === 1 ? null : "sandbox-1",
          }],
        };
      }
      if (request.path.startsWith("/api/v1/app-conversations?ids=")) {
        return { status: 200, body: [{
          id: "11111111-1111-4111-8111-111111111111",
          sandbox_id: "sandbox-1",
          sandbox_status: "RUNNING",
          execution_status: "finished",
        }] };
      }
      return { status: 404, body: {} };
    });
    const runtime = new OpenHandsRuntime({ baseUrl, pollIntervalMs: 1, timeoutMs: 1_000 });

    const session = await runtime.createSession({
      sessionKey: "wecom:bot:group:g1",
      preferredSessionId: "11111111-1111-4111-8111-111111111111",
      title: "群聊-group-1-20260625-145000",
    });

    expect(session.ref).toEqual({
      runtimeType: "openhands",
      sessionId: "11111111-1111-4111-8111-111111111111",
      metadata: { sandboxId: "sandbox-1" },
    });
    expect(JSON.parse(requests[0]!.body)).toMatchObject({
      conversation_id: "11111111-1111-4111-8111-111111111111",
      title: "群聊-group-1-20260625-145000",
    });
  });

  it("rejects a READY start task when the created sandbox is already ERROR", async () => {
    const { baseUrl } = await startJsonServer((request) => {
      if (request.method === "POST" && request.path === "/api/v1/app-conversations") {
        return {
          status: 200,
          body: {
            id: "task-error-ready",
            status: "READY",
            app_conversation_id: "99999999-9999-4999-8999-999999999999",
            sandbox_id: "sandbox-error",
          },
        };
      }
      if (request.path.startsWith("/api/v1/app-conversations?ids=")) {
        return { status: 200, body: [{
          id: "99999999-9999-4999-8999-999999999999",
          sandbox_id: "sandbox-error",
          sandbox_status: "ERROR",
          execution_status: null,
        }] };
      }
      return { status: 404, body: {} };
    });
    const runtime = new OpenHandsRuntime({ baseUrl, pollIntervalMs: 1, timeoutMs: 1_000 });

    await expect(runtime.createSession({
      sessionKey: "wecom:bot:single:user:u-error",
    })).rejects.toMatchObject({ code: "OPENHANDS_SESSION_ERROR" });
  });

  it("returns null only when the app conversation does not exist", async () => {
    const { baseUrl } = await startJsonServer(() => ({ status: 200, body: [null] }));
    const runtime = new OpenHandsRuntime({ baseUrl });

    await expect(runtime.getSession({
      runtimeType: "openhands",
      sessionId: "22222222-2222-4222-8222-222222222222",
    })).resolves.toBeNull();
  });

  it("sends text and returns the new assistant MessageEvent", async () => {
    let eventReads = 0;
    const { baseUrl } = await startJsonServer((request) => {
      if (request.path.includes("/events/search")) {
        eventReads += 1;
        return {
          status: 200,
          body: {
            items: eventReads === 1 ? [] : [{
              id: "assistant-new",
              source: "agent",
              kind: "MessageEvent",
              llm_message: {
                role: "assistant",
                content: [{ type: "text", text: "OPENHANDS_OK" }],
              },
            }],
          },
        };
      }
      if (request.path.startsWith("/api/v1/app-conversations?ids=")) {
        return { status: 200, body: [{
          id: "33333333-3333-4333-8333-333333333333",
          sandbox_id: "sandbox-3",
          sandbox_status: "RUNNING",
          execution_status: eventReads > 1 ? "finished" : "running",
        }] };
      }
      if (request.method === "POST" && request.path.endsWith("/send-message")) {
        expect(JSON.parse(request.body)).toEqual({
          role: "user",
          content: [{ type: "text", text: "hello" }],
          run: true,
        });
        return { status: 200, body: { success: true, sandbox_status: "RUNNING" } };
      }
      return { status: 200, body: [] };
    });
    const runtime = new OpenHandsRuntime({ baseUrl, pollIntervalMs: 1, timeoutMs: 1_000 });

    const events = [];
    for await (const event of runtime.run(
      { runtimeType: "openhands", sessionId: "33333333-3333-4333-8333-333333333333" },
      { messageId: "msg-1", text: "hello", attachments: [] },
    )) {
      events.push(event);
    }

    expect(events).toEqual([
      { type: "status_changed", status: "running" },
      { type: "message_completed", text: "OPENHANDS_OK" },
      { type: "status_changed", status: "idle" },
    ]);
  });

  it("fails immediately when send-message reports a sandbox ERROR", async () => {
    const { baseUrl } = await startJsonServer((request) => {
      if (request.path.startsWith("/api/v1/app-conversations?ids=")) {
        return { status: 200, body: [{
          id: "33333333-3333-4333-8333-333333333334",
          sandbox_id: "sandbox-send-error",
          sandbox_status: "RUNNING",
          execution_status: "finished",
          conversation_url: baseUrl,
          session_api_key: "session-key",
        }] };
      }
      if (request.path.includes("/events/search")) {
        return { status: 200, body: { items: [] } };
      }
      if (request.method === "POST" && request.path.endsWith("/send-message")) {
        return { status: 200, body: { success: true, sandbox_status: "ERROR" } };
      }
      return { status: 200, body: [] };
    });
    const runtime = new OpenHandsRuntime({ baseUrl, pollIntervalMs: 1, timeoutMs: 1_000 });

    const events: unknown[] = [];
    await expect(async () => {
      for await (const event of runtime.run(
        { runtimeType: "openhands", sessionId: "33333333-3333-4333-8333-333333333334" },
        { messageId: "msg-send-error", text: "hello", attachments: [] },
      )) {
        events.push(event);
      }
    }).rejects.toMatchObject({ code: "OPENHANDS_SESSION_ERROR" });
    expect(events).toEqual([]);
  });

  it("stops waiting when the sandbox becomes ERROR during polling", async () => {
    let lookupReads = 0;
    const { baseUrl } = await startJsonServer((request) => {
      if (request.path.startsWith("/api/v1/app-conversations?ids=")) {
        lookupReads += 1;
        return { status: 200, body: [{
          id: "33333333-3333-4333-8333-333333333335",
          sandbox_id: "sandbox-poll-error",
          sandbox_status: lookupReads < 3 ? "RUNNING" : "ERROR",
          execution_status: lookupReads < 3 ? "running" : "stuck",
          conversation_url: baseUrl,
          session_api_key: "session-key",
        }] };
      }
      if (request.path.includes("/events/search")) {
        return { status: 200, body: { items: [] } };
      }
      if (request.method === "POST" && request.path.endsWith("/send-message")) {
        return { status: 200, body: { success: true, sandbox_status: "RUNNING" } };
      }
      return { status: 200, body: [] };
    });
    const runtime = new OpenHandsRuntime({ baseUrl, pollIntervalMs: 1, timeoutMs: 1_000 });

    const events: unknown[] = [];
    await expect(async () => {
      for await (const event of runtime.run(
        { runtimeType: "openhands", sessionId: "33333333-3333-4333-8333-333333333335" },
        { messageId: "msg-poll-error", text: "hello", attachments: [] },
      )) {
        events.push(event);
      }
    }).rejects.toMatchObject({ code: "OPENHANDS_SESSION_ERROR" });
    expect(events).toEqual([{ type: "status_changed", status: "running" }]);
  });

  it("recognizes the real OpenHands FinishAction as the completed message", async () => {
    let eventReads = 0;
    const { baseUrl } = await startJsonServer((request) => {
      if (request.path.includes("/events/search")) {
        eventReads += 1;
        return {
          status: 200,
          body: {
            items: eventReads === 1 ? [] : [{
              id: "finish-action-new",
              source: "agent",
              kind: "ActionEvent",
              action: {
                kind: "FinishAction",
                message: "SINGLE_OK acknowledged.",
              },
            }],
          },
        };
      }
      if (request.path.startsWith("/api/v1/app-conversations?ids=")) {
        return { status: 200, body: [{
          id: "77777777-7777-4777-8777-777777777777",
          sandbox_id: "sandbox-real-finish",
          sandbox_status: "RUNNING",
          execution_status: eventReads > 1 ? "finished" : "running",
        }] };
      }
      if (request.method === "POST" && request.path.endsWith("/send-message")) {
        return { status: 200, body: { success: true, sandbox_status: "RUNNING" } };
      }
      return { status: 200, body: [] };
    });
    const runtime = new OpenHandsRuntime({ baseUrl, pollIntervalMs: 1, timeoutMs: 1_000 });

    const events = [];
    for await (const event of runtime.run(
      { runtimeType: "openhands", sessionId: "77777777-7777-4777-8777-777777777777" },
      { messageId: "msg-real-finish", text: "SINGLE_OK", attachments: [] },
    )) {
      events.push(event);
    }

    expect(events).toContainEqual({
      type: "message_completed",
      text: "SINGLE_OK acknowledged.",
    });
  });

  it("surfaces HTTP status and response body for operator diagnostics", async () => {
    const { baseUrl } = await startJsonServer(() => ({
      status: 503,
      body: { detail: "Sandbox is in an error state" },
    }));
    const runtime = new OpenHandsRuntime({ baseUrl });

    await expect(runtime.getSession({
      runtimeType: "openhands",
      sessionId: "44444444-4444-4444-8444-444444444444",
    })).rejects.toMatchObject({
      code: "OPENHANDS_HTTP_ERROR",
      status: 503,
    });
  });

  it("uploads inbound attachments to the live conversation workspace before sending", async () => {
    let base = "";
    let eventReads = 0;
    const server = await startJsonServer((request) => {
      if (request.path.startsWith("/api/v1/app-conversations?ids=")) {
        return { status: 200, body: [{
          id: "55555555-5555-4555-8555-555555555555",
          sandbox_id: "sandbox-5",
          sandbox_status: "RUNNING",
          execution_status: "finished",
          conversation_url: `${base}/api/conversations/55555555-5555-4555-8555-555555555555`,
          session_api_key: "session-key-for-test",
        }] };
      }
      if (request.path.startsWith("/api/file/upload?path=")) {
        expect(decodeURIComponent(request.path))
          .toMatch(/\/workspace\/wecom_uploads\/msg-file\/report_[0-9a-f]{6}\.txt/);
        expect(request.body).toContain("FILE_CONTENT_123");
        expect(request.headers["x-session-api-key"]).toBe("session-key-for-test");
        return { status: 200, body: { success: true } };
      }
      if (request.path.includes("/events/search")) {
        eventReads += 1;
        return { status: 200, body: { items: eventReads === 1 ? [] : [{
          id: "answer-file",
          source: "agent",
          kind: "MessageEvent",
          llm_message: { role: "assistant", content: [{ type: "text", text: "read ok" }] },
        }] } };
      }
      if (request.path.endsWith("/send-message")) {
        expect(JSON.parse(request.body).content[0].text)
          .toMatch(/\/workspace\/wecom_uploads\/msg-file\/report_[0-9a-f]{6}\.txt/);
        return { status: 200, body: { success: true } };
      }
      return { status: 404, body: {} };
    });
    base = server.baseUrl;
    const runtime = new OpenHandsRuntime({ baseUrl: base, pollIntervalMs: 1, timeoutMs: 1_000 });

    const events = [];
    for await (const event of runtime.run(
      { runtimeType: "openhands", sessionId: "55555555-5555-4555-8555-555555555555" },
      {
        messageId: "msg-file",
        text: "read this",
        attachments: [{
          id: "attachment-1",
          filename: "report.txt",
          mimeType: "text/plain",
          source: { type: "buffer", data: Buffer.from("FILE_CONTENT_123") },
        }],
      },
    )) events.push(event);

    expect(events).toContainEqual({ type: "message_completed", text: "read ok" });
  });

  it("preserves readable non-ASCII attachment names and appends a short suffix", async () => {
    let base = "";
    let eventReads = 0;
    let uploadedPath = "";
    const server = await startJsonServer((request) => {
      if (request.path.startsWith("/api/v1/app-conversations?ids=")) {
        return { status: 200, body: [{
          id: "77777777-7777-4777-8777-777777777777",
          sandbox_id: "sandbox-7",
          sandbox_status: "RUNNING",
          execution_status: "finished",
          conversation_url: `${base}/api/conversations/77777777-7777-4777-8777-777777777777`,
          session_api_key: "session-key-for-test",
        }] };
      }
      if (request.path.startsWith("/api/file/upload?path=")) {
        uploadedPath = decodeURIComponent(request.path);
        return { status: 200, body: { success: true } };
      }
      if (request.path.includes("/events/search")) {
        eventReads += 1;
        return { status: 200, body: { items: eventReads === 1 ? [] : [{
          id: "answer-cn-file",
          source: "agent",
          kind: "MessageEvent",
          llm_message: { role: "assistant", content: [{ type: "text", text: "ok" }] },
        }] } };
      }
      if (request.path.endsWith("/send-message")) {
        return { status: 200, body: { success: true } };
      }
      return { status: 404, body: {} };
    });
    base = server.baseUrl;
    const runtime = new OpenHandsRuntime({ baseUrl: base, pollIntervalMs: 1, timeoutMs: 1_000 });

    for await (const _event of runtime.run(
      { runtimeType: "openhands", sessionId: "77777777-7777-4777-8777-777777777777" },
      {
        messageId: "msg-cn-file",
        attachments: [{
          id: "attachment-1",
          filename: "燕之坊 海报.jpeg",
          mimeType: "image/jpeg",
          source: { type: "buffer", data: Buffer.from("JPEG") },
        }],
      },
    )) {
      // drain
    }

    expect(uploadedPath)
      .toMatch(/\/workspace\/wecom_uploads\/msg-cn-file\/燕之坊[ +]海报_[0-9a-f]{6}\.jpeg/);
  });

  it("turns explicit output markers into downloadable artifacts", async () => {
    let base = "";
    let eventReads = 0;
    const server = await startJsonServer((request) => {
      if (request.path.startsWith("/api/v1/app-conversations?ids=")) {
        return { status: 200, body: [{
          id: "66666666-6666-4666-8666-666666666666",
          sandbox_id: "sandbox-6",
          sandbox_status: "RUNNING",
          execution_status: "finished",
          conversation_url: `${base}/api/conversations/66666666-6666-4666-8666-666666666666`,
          session_api_key: "artifact-key",
        }] };
      }
      if (request.path.includes("/events/search")) {
        eventReads += 1;
        return { status: 200, body: { items: eventReads === 1 ? [] : [{
          id: "answer-artifact",
          source: "agent",
          kind: "MessageEvent",
          llm_message: {
            role: "assistant",
            content: [{ type: "text", text: "done\n[[wecom_file:/workspace/output/result.csv]]" }],
          },
        }] } };
      }
      if (request.path.endsWith("/send-message")) {
        return { status: 200, body: { success: true } };
      }
      return { status: 404, body: {} };
    });
    base = server.baseUrl;
    const runtime = new OpenHandsRuntime({ baseUrl: base, pollIntervalMs: 1, timeoutMs: 1_000 });
    const ref = { runtimeType: "openhands", sessionId: "66666666-6666-4666-8666-666666666666" };

    const events = [];
    for await (const event of runtime.run(ref, {
      messageId: "msg-artifact",
      text: "create csv",
      attachments: [],
    })) events.push(event);

    expect(events).toContainEqual({ type: "message_completed", text: "done" });
    expect(events).toContainEqual({
      type: "artifact_created",
      artifactId: "/workspace/output/result.csv",
      filename: "result.csv",
    });
  });
});

interface RecordedRequest {
  method: string;
  path: string;
  body: string;
  headers: Record<string, string | string[] | undefined>;
}

interface JsonResponse {
  status: number;
  body: unknown;
}

async function startJsonServer(
  handler: (request: RecordedRequest) => JsonResponse,
): Promise<{ baseUrl: string; requests: RecordedRequest[] }> {
  const requests: RecordedRequest[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) {
      chunks.push(Buffer.from(chunk));
    }
    const recorded = {
      method: request.method ?? "GET",
      path: request.url ?? "/",
      body: Buffer.concat(chunks).toString("utf8"),
      headers: request.headers,
    };
    requests.push(recorded);
    const result = handler(recorded);
    response.statusCode = result.status;
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(result.body));
  });
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("test server did not expose a TCP port");
  }
  return { baseUrl: `http://127.0.0.1:${address.port}`, requests };
}
