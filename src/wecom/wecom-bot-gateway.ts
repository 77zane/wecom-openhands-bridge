import type {
  FileMessage,
  ImageMessage,
  MixedMessage,
  TextMessage,
  VideoMessage,
  VoiceMessage,
  WsFrame,
} from "@wecom/aibot-node-sdk";

export interface WeComTextEventClient {
  on(
    event: "message.text",
    handler: (frame: WsFrame<TextMessage>) => void,
  ): unknown;
  on(
    event: "message.file",
    handler: (frame: WsFrame<FileMessage>) => void,
  ): unknown;
  on(
    event: "message.image",
    handler: (frame: WsFrame<ImageMessage>) => void,
  ): unknown;
  on(
    event: "message.mixed",
    handler: (frame: WsFrame<MixedMessage>) => void,
  ): unknown;
  on(
    event: "message.voice",
    handler: (frame: WsFrame<VoiceMessage>) => void,
  ): unknown;
  on(
    event: "message.video",
    handler: (frame: WsFrame<VideoMessage>) => void,
  ): unknown;
  connect(): unknown;
  disconnect(): void;
}

export interface WeComTextFrameHandler {
  handle(frame: WsFrame<TextMessage>): Promise<void>;
  handleFile?(frame: WsFrame<FileMessage>): Promise<void>;
  handleImage?(frame: WsFrame<ImageMessage>): Promise<void>;
  handleMixed?(frame: WsFrame<MixedMessage>): Promise<void>;
  handleVoice?(frame: WsFrame<VoiceMessage>): Promise<void>;
  handleVideo?(frame: WsFrame<VideoMessage>): Promise<void>;
}

export class WeComBotGateway {
  #started = false;

  constructor(
    private readonly client: WeComTextEventClient,
    private readonly handler: WeComTextFrameHandler,
    private readonly onError: (error: unknown) => void = console.error,
  ) {}

  start(): void {
    if (this.#started) {
      return;
    }
    this.#started = true;
    this.client.on("message.text", (frame) => {
      void this.handler.handle(frame).catch(this.onError);
    });
    if (this.handler.handleFile) {
      this.client.on("message.file", (frame) => {
        void this.handler.handleFile!(frame).catch(this.onError);
      });
    }
    if (this.handler.handleImage) {
      this.client.on("message.image", (frame) => {
        void this.handler.handleImage!(frame).catch(this.onError);
      });
    }
    if (this.handler.handleMixed) {
      this.client.on("message.mixed", (frame) => {
        void this.handler.handleMixed!(frame).catch(this.onError);
      });
    }
    if (this.handler.handleVoice) {
      this.client.on("message.voice", (frame) => {
        void this.handler.handleVoice!(frame).catch(this.onError);
      });
    }
    if (this.handler.handleVideo) {
      this.client.on("message.video", (frame) => {
        void this.handler.handleVideo!(frame).catch(this.onError);
      });
    }
    this.client.connect();
  }

  stop(): void {
    if (!this.#started) {
      return;
    }
    this.#started = false;
    this.client.disconnect();
  }
}
