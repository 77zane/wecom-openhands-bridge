import type { WsFrame, WsFrameHeaders } from "@wecom/aibot-node-sdk";
import { describe, expect, it, vi } from "vitest";

import { SdkWeComTextResponder } from "../../src/wecom/wecom-text-responder.js";

describe("SdkWeComTextResponder", () => {
  it("starts and completes a stream with the original req_id frame", async () => {
    const replyStream = vi.fn(async (
      _frame: WsFrameHeaders,
      _streamId: string,
      _content: string,
      _finish: boolean,
    ): Promise<WsFrame> => ({
      headers: { req_id: "ack" },
      errcode: 0,
    }));
    const sendMessage = vi.fn();
    const responder = new SdkWeComTextResponder({ replyStream, sendMessage });
    const frame: WsFrameHeaders = { headers: { req_id: "req-original" } };

    const stream = await responder.beginTextStream(frame, "working");
    await stream.complete("agent answer");

    expect(replyStream).toHaveBeenCalledTimes(2);
    expect(replyStream.mock.calls[0]?.[0]).toBe(frame);
    expect(replyStream.mock.calls[0]?.[1]).toMatch(/^stream_/);
    expect(replyStream.mock.calls[0]?.slice(2)).toEqual(["working", false]);
    expect(replyStream.mock.calls[1]?.[0]).toBe(frame);
    expect(replyStream.mock.calls[1]?.[1]).toBe(replyStream.mock.calls[0]?.[1]);
    expect(replyStream.mock.calls[1]?.slice(2)).toEqual(["agent answer", true]);
  });

  it("actively sends markdown text to a target conversation", async () => {
    const replyStream = vi.fn();
    const sendMessage = vi.fn(async (): Promise<WsFrame> => ({
      headers: { req_id: "ack" },
      errcode: 0,
    }));
    const responder = new SdkWeComTextResponder({ replyStream, sendMessage });

    await responder.sendText("group-chatid", "agent answer");

    expect(sendMessage).toHaveBeenCalledWith("group-chatid", {
      msgtype: "markdown",
      markdown: { content: "agent answer" },
    });
    expect(replyStream).not.toHaveBeenCalled();
  });

  it("times out when the SDK never acknowledges the initial stream frame", async () => {
    const replyStream = vi.fn((
      _frame: WsFrameHeaders,
      _streamId: string,
      _content: string,
      _finish: boolean,
    ): Promise<WsFrame> => new Promise(() => {}));
    const responder = new SdkWeComTextResponder(
      { replyStream, sendMessage: vi.fn() },
      { replyTimeoutMs: 5 },
    );

    await expect(
      responder.beginTextStream({ headers: { req_id: "req-hanging" } }, "working"),
    ).rejects.toThrow("WeCom replyStream timed out after 5ms");
  });
});
