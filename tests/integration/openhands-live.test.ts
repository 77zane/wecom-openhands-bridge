import { describe, expect, it } from "vitest";

import { OpenHandsRuntime } from "../../src/agents/openhands/openhands-runtime.js";

const conversationId = process.env.OPENHANDS_TEST_CONVERSATION_ID;
const liveTest = conversationId ? it : it.skip;

describe("OpenHands live HTTP integration", () => {
  liveTest("connects to an existing conversation and completes a text turn", async () => {
    const runtime = new OpenHandsRuntime({
      baseUrl: process.env.OPENHANDS_BASE_URL ?? "http://localhost:4000",
      timeoutMs: 120_000,
      pollIntervalMs: 250,
    });
    const ref = { runtimeType: "openhands", sessionId: conversationId! };

    await expect(runtime.getSession(ref)).resolves.toMatchObject({
      ref: { runtimeType: "openhands", sessionId: conversationId },
    });

    const replies: string[] = [];
    for await (const event of runtime.run(ref, {
      messageId: `live-${Date.now()}`,
      text: "Reply with exactly BRIDGE_LIVE_HTTP_OK and nothing else.",
      attachments: [],
    })) {
      if (event.type === "message_completed") {
        replies.push(event.text);
      }
    }
    expect(replies).toEqual(["BRIDGE_LIVE_HTTP_OK"]);
  }, 130_000);

  liveTest("uploads, lets the agent read, and downloads a workspace file", async () => {
    const runtime = new OpenHandsRuntime({
      baseUrl: process.env.OPENHANDS_BASE_URL ?? "http://localhost:4000",
      timeoutMs: 120_000,
      pollIntervalMs: 250,
    });
    const ref = { runtimeType: "openhands", sessionId: conversationId! };
    const messageId = `live-file-${Date.now()}`;
    const expected = `BRIDGE_FILE_HTTP_OK_${Date.now()}`;

    const replies: string[] = [];
    for await (const event of runtime.run(ref, {
      messageId,
      text: "Read the uploaded probe.txt and reply with exactly its content and nothing else.",
      attachments: [{
        id: "probe",
        filename: "probe.txt",
        mimeType: "text/plain",
        source: { type: "buffer", data: Buffer.from(expected) },
      }],
    })) {
      if (event.type === "message_completed") replies.push(event.text);
    }
    expect(replies).toEqual([expected]);

    const artifact = await runtime.downloadArtifact(
      ref,
      `/workspace/wecom_uploads/${messageId}/probe.txt`,
    );
    expect(Buffer.from(artifact.data).toString()).toBe(expected);
  }, 130_000);
});
