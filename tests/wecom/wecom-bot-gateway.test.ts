import type { MixedMessage, TextMessage, VideoMessage, VoiceMessage, WsFrame } from "@wecom/aibot-node-sdk";
import { describe, expect, it, vi } from "vitest";

import { WeComBotGateway } from "../../src/wecom/wecom-bot-gateway.js";

describe("WeComBotGateway", () => {
  it("registers the official SDK text event before connecting", async () => {
    const order: string[] = [];
    let callback: ((frame: WsFrame<TextMessage>) => void) | undefined;
    const client = {
      on: vi.fn((event: string, handler: (frame: any) => void) => {
        order.push(`on:${event}`);
        callback = handler;
        return client;
      }),
      connect: vi.fn(() => {
        order.push("connect");
        return client;
      }),
      disconnect: vi.fn(),
    };
    const handle = vi.fn(async () => undefined);
    const gateway = new WeComBotGateway(client, { handle });

    gateway.start();
    const frame = { headers: { req_id: "req-1" } } as WsFrame<TextMessage>;
    callback?.(frame);
    await vi.waitFor(() => expect(handle).toHaveBeenCalledWith(frame));

    expect(order).toEqual(["on:message.text", "connect"]);
    gateway.stop();
    expect(client.disconnect).toHaveBeenCalledOnce();
  });

  it("registers the official SDK video event when the handler supports videos", async () => {
    const handlers = new Map<string, (frame: WsFrame<any>) => void>();
    const client = {
      on: vi.fn((event: string, handler: (frame: WsFrame<any>) => void) => {
        handlers.set(event, handler);
        return client;
      }),
      connect: vi.fn(() => client),
      disconnect: vi.fn(),
    };
    const handle = vi.fn(async () => undefined);
    const handleVideo = vi.fn(async () => undefined);
    const gateway = new WeComBotGateway(client, { handle, handleVideo });

    gateway.start();
    const frame = { headers: { req_id: "req-video" } } as WsFrame<VideoMessage>;
    handlers.get("message.video")?.(frame);
    await vi.waitFor(() => expect(handleVideo).toHaveBeenCalledWith(frame));

    expect(client.on).toHaveBeenCalledWith("message.video", expect.any(Function));
  });

  it("registers the official SDK mixed and voice events when the handler supports them", async () => {
    const handlers = new Map<string, (frame: WsFrame<any>) => void>();
    const client = {
      on: vi.fn((event: string, handler: (frame: WsFrame<any>) => void) => {
        handlers.set(event, handler);
        return client;
      }),
      connect: vi.fn(() => client),
      disconnect: vi.fn(),
    };
    const handle = vi.fn(async () => undefined);
    const handleMixed = vi.fn(async () => undefined);
    const handleVoice = vi.fn(async () => undefined);
    const gateway = new WeComBotGateway(client, { handle, handleMixed, handleVoice });

    gateway.start();
    const mixedFrame = { headers: { req_id: "req-mixed" } } as WsFrame<MixedMessage>;
    const voiceFrame = { headers: { req_id: "req-voice" } } as WsFrame<VoiceMessage>;
    handlers.get("message.mixed")?.(mixedFrame);
    handlers.get("message.voice")?.(voiceFrame);
    await vi.waitFor(() => expect(handleMixed).toHaveBeenCalledWith(mixedFrame));
    await vi.waitFor(() => expect(handleVoice).toHaveBeenCalledWith(voiceFrame));

    expect(client.on).toHaveBeenCalledWith("message.mixed", expect.any(Function));
    expect(client.on).toHaveBeenCalledWith("message.voice", expect.any(Function));
  });
});
