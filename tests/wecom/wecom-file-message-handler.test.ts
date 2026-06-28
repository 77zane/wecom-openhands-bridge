import { MessageType, type FileMessage, type ImageMessage, type MixedMessage, type VideoMessage, type VoiceMessage, type WsFrame, type WsFrameHeaders } from "@wecom/aibot-node-sdk";
import { describe, expect, it } from "vitest";

import type {
  AgentArtifactData,
  AgentEvent,
  AgentInput,
  AgentSessionRef,
} from "../../src/agents/agent-runtime.js";
import { MockAgentRuntime } from "../../src/agents/mock/mock-agent-runtime.js";
import { EnsureAgentSessionService } from "../../src/core/session/ensure-agent-session.js";
import { InMemorySessionBindingRepository } from "../../src/core/session/in-memory-session-binding-repository.js";
import { SessionScheduler } from "../../src/core/session/session-scheduler.js";
import { SqliteProcessedMessageRepository } from "../../src/infrastructure/sqlite/sqlite-processed-message-repository.js";
import type { WeComArtifactResponder } from "../../src/wecom/wecom-artifact-responder.js";
import type { WeComTextResponder } from "../../src/wecom/wecom-text-responder.js";
import { WeComTextMessageHandler } from "../../src/wecom/wecom-text-message-handler.js";

it("decrypts an inbound WeCom file and passes its bytes to the agent", async () => {
  const runtime = new FileRuntime();
  const processed = new SqliteProcessedMessageRepository(":memory:");
  const responder = new RecordingResponder();
  const handler = createHandler(runtime, processed, {
    beginTextStream: responder.beginTextStream.bind(responder),
    replyText: responder.replyText.bind(responder),
    sendText: responder.sendText.bind(responder),
  }, {
    downloadFile: async (url, aesKey) => {
      expect({ url, aesKey }).toEqual({ url: "https://file.example/encrypted", aesKey: "aes-1" });
      return { buffer: Buffer.from("WECOM_FILE_BYTES"), filename: "report.txt" };
    },
  });

  await handler.handleFile(fileFrame());

  expect(runtime.lastInput?.attachments[0]).toMatchObject({
    filename: "report.txt",
    mimeType: "application/octet-stream",
    source: { type: "buffer" },
  });
  const source = runtime.lastInput?.attachments[0]?.source;
  expect(source?.type === "buffer" ? Buffer.from(source.data).toString() : "").toBe("WECOM_FILE_BYTES");
  expect(responder.started).toEqual([]);
  expect(responder.completed).toEqual(["@user-1 file received"]);
  processed.close();
});

it("downloads an OpenHands artifact and actively sends it to the originating group", async () => {
  const runtime = new FileRuntime(true);
  const processed = new SqliteProcessedMessageRepository(":memory:");
  const sent: Array<{ targetId: string; artifact: AgentArtifactData }> = [];
  const mediaResponder: WeComArtifactResponder = {
    sendFile: async (targetId, artifact) => { sent.push({ targetId, artifact }); },
  };
  const handler = createHandler(
    runtime,
    processed,
    new RecordingResponder(),
    { downloadFile: async () => ({ buffer: Buffer.from("IN"), filename: "in.txt" }) },
    mediaResponder,
  );

  await handler.handleFile(fileFrame());

  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({
    targetId: "group-1",
    artifact: { filename: "result.csv", mimeType: "text/csv" },
  });
  expect(Buffer.from(sent[0]!.artifact.data).toString()).toBe("RESULT_DATA");
  processed.close();
});

it("preserves an inbound image as an attachment even if the model cannot see images", async () => {
  const runtime = new FileRuntime();
  const processed = new SqliteProcessedMessageRepository(":memory:");
  const handler = createHandler(
    runtime,
    processed,
    new RecordingResponder(),
    { downloadFile: async () => ({ buffer: Buffer.from("PNG_BYTES"), filename: "photo.png" }) },
  );
  const frame: WsFrame<ImageMessage> = {
    headers: { req_id: "req-image-1" },
    body: {
      msgid: "msg-image-1",
      aibotid: "bot-1",
      chattype: "single",
      from: { userid: "user-image" },
      msgtype: MessageType.Image,
      image: { url: "https://image.example/encrypted", aeskey: "aes-image" },
    },
  };

  await handler.handleImage(frame);

  expect(runtime.lastInput?.attachments[0]).toMatchObject({
    filename: "photo.png",
    mimeType: "image/*",
    source: { type: "buffer" },
  });
  processed.close();
});

it("downloads an inbound MP4 video and passes it to the agent server as an attachment", async () => {
  const runtime = new FileRuntime();
  const processed = new SqliteProcessedMessageRepository(":memory:");
  const handler = createHandler(
    runtime,
    processed,
    new RecordingResponder(),
    {
      downloadFile: async (url, aesKey) => {
        expect({ url, aesKey }).toEqual({
          url: "https://video.example/encrypted",
          aesKey: "aes-video",
        });
        return { buffer: Buffer.from("MP4_BYTES"), filename: "clip.mp4" };
      },
    },
  );
  const frame: WsFrame<VideoMessage> = {
    headers: { req_id: "req-video-1" },
    body: {
      msgid: "msg-video-1",
      aibotid: "bot-1",
      chattype: "single",
      from: { userid: "user-video" },
      msgtype: MessageType.Video,
      video: { url: "https://video.example/encrypted", aeskey: "aes-video" },
    },
  };

  await handler.handleVideo(frame);

  expect(runtime.lastInput?.attachments[0]).toMatchObject({
    filename: "clip.mp4",
    mimeType: "video/*",
    source: { type: "buffer" },
  });
  const source = runtime.lastInput?.attachments[0]?.source;
  expect(source?.type === "buffer" ? Buffer.from(source.data).toString() : "").toBe("MP4_BYTES");
  await expect(processed.findByMessageId("msg-video-1")).resolves.toMatchObject({
    status: "COMPLETED",
    sessionKey: "wecom:bot-1:single:user:user-video",
  });
  processed.close();
});

it("passes WeCom voice speech-to-text content to the agent as text input", async () => {
  const runtime = new FileRuntime();
  const processed = new SqliteProcessedMessageRepository(":memory:");
  const handler = createHandler(
    runtime,
    processed,
    new RecordingResponder(),
    { downloadFile: async () => ({ buffer: Buffer.from("unused") }) },
  );
  const frame: WsFrame<VoiceMessage> = {
    headers: { req_id: "req-voice-1" },
    body: {
      msgid: "msg-voice-1",
      aibotid: "bot-1",
      chattype: "single",
      from: { userid: "user-voice" },
      msgtype: MessageType.Voice,
      voice: { content: "hello from voice" },
    },
  };

  await handler.handleVoice(frame);

  expect(runtime.lastInput).toMatchObject({
    messageId: "msg-voice-1",
    text: "语音转文字：hello from voice",
    attachments: [],
  });
  await expect(processed.findByMessageId("msg-voice-1")).resolves.toMatchObject({
    status: "COMPLETED",
    sessionKey: "wecom:bot-1:single:user:user-voice",
  });
  processed.close();
});

it("splits WeCom mixed text and images into agent text plus image attachments", async () => {
  const runtime = new FileRuntime();
  const processed = new SqliteProcessedMessageRepository(":memory:");
  const downloads: Array<{ url: string; aesKey?: string }> = [];
  const handler = createHandler(
    runtime,
    processed,
    new RecordingResponder(),
    {
      downloadFile: async (url, aesKey) => {
        downloads.push(aesKey ? { url, aesKey } : { url });
        return { buffer: Buffer.from(`IMG:${url}`), filename: "mixed.png" };
      },
    },
  );
  const frame: WsFrame<MixedMessage> = {
    headers: { req_id: "req-mixed-1" },
    body: {
      msgid: "msg-mixed-1",
      aibotid: "bot-1",
      chattype: "single",
      from: { userid: "user-mixed" },
      msgtype: MessageType.Mixed,
      mixed: {
        msg_item: [
          { msgtype: "text", text: { content: "first" } },
          { msgtype: "image", image: { url: "https://image.example/mixed", aeskey: "aes-mixed" } },
          { msgtype: "text", text: { content: "second" } },
        ],
      },
    },
  };

  await handler.handleMixed(frame);

  expect(downloads).toEqual([{ url: "https://image.example/mixed", aesKey: "aes-mixed" }]);
  expect(runtime.lastInput?.text).toBe("first\n\nsecond");
  expect(runtime.lastInput?.attachments[0]).toMatchObject({
    id: "msg-mixed-1-1",
    filename: "mixed.png",
    mimeType: "image/*",
    source: { type: "buffer" },
  });
  const source = runtime.lastInput?.attachments[0]?.source;
  expect(source?.type === "buffer" ? Buffer.from(source.data).toString() : "").toBe("IMG:https://image.example/mixed");
  processed.close();
});

function createHandler(
  runtime: FileRuntime,
  processedMessages: SqliteProcessedMessageRepository,
  responder: WeComTextResponder,
  fileDownloader: { downloadFile(url: string, aesKey?: string): Promise<{ buffer: Buffer; filename?: string }> },
  artifactResponder?: WeComArtifactResponder,
): WeComTextMessageHandler {
  const bindings = new InMemorySessionBindingRepository();
  return new WeComTextMessageHandler({
    runtime,
    ensureSession: new EnsureAgentSessionService(bindings, () => runtime),
    processedMessages,
    scheduler: new SessionScheduler(),
    responder,
    fileDownloader,
    ...(artifactResponder ? { artifactResponder } : {}),
  });
}

class FileRuntime extends MockAgentRuntime {
  lastInput?: AgentInput;

  constructor(private readonly createArtifact = false) {
    super();
  }

  override async *run(ref: AgentSessionRef, input: AgentInput): AsyncIterable<AgentEvent> {
    this.lastInput = input;
    yield { type: "message_completed", text: "file received" };
    if (this.createArtifact) {
      yield {
        type: "artifact_created",
        artifactId: "/workspace/result.csv",
        filename: "result.csv",
        mimeType: "text/csv",
      };
    }
  }

  override async downloadArtifact(): Promise<AgentArtifactData> {
    return {
      filename: "result.csv",
      mimeType: "text/csv",
      data: Buffer.from("RESULT_DATA"),
    };
  }
}

class RecordingResponder implements WeComTextResponder {
  readonly started: string[] = [];
  readonly completed: string[] = [];

  async beginTextStream(_frame: WsFrameHeaders, content: string) {
    this.started.push(content);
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

  async sendText(_targetId: string, content: string): Promise<void> {
    this.completed.push(content);
  }
}

function fileFrame(): WsFrame<FileMessage> {
  return {
    headers: { req_id: "req-file-1" },
    body: {
      msgid: "msg-file-1",
      aibotid: "bot-1",
      chatid: "group-1",
      chattype: "group",
      from: { userid: "user-1" },
      msgtype: MessageType.File,
      file: { url: "https://file.example/encrypted", aeskey: "aes-1" },
    },
  };
}
