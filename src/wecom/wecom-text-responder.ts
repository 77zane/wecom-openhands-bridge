import { generateReqId } from "@wecom/aibot-node-sdk";
import type { WsFrame, WsFrameHeaders } from "@wecom/aibot-node-sdk";

export interface WeComTextResponder {
  beginTextStream(frame: WsFrameHeaders, content: string): Promise<WeComTextReplyStream>;
  replyText(frame: WsFrameHeaders, content: string): Promise<void>;
  sendText(targetId: string, content: string): Promise<void>;
}

export interface WeComTextReplyStream {
  complete(content: string): Promise<void>;
}

export interface WeComReplyStreamClient {
  replyStream(
    frame: WsFrameHeaders,
    streamId: string,
    content: string,
    finish: boolean,
  ): Promise<WsFrame>;
  sendMessage(
    chatid: string,
    body: { msgtype: "markdown"; markdown: { content: string } },
  ): Promise<WsFrame>;
}

export interface SdkWeComTextResponderOptions {
  replyTimeoutMs?: number;
}

export class SdkWeComTextResponder implements WeComTextResponder {
  readonly #replyTimeoutMs: number;

  constructor(
    private readonly client: WeComReplyStreamClient,
    options: SdkWeComTextResponderOptions = {},
  ) {
    this.#replyTimeoutMs = options.replyTimeoutMs ?? 15_000;
  }

  async beginTextStream(frame: WsFrameHeaders, content: string): Promise<WeComTextReplyStream> {
    const streamId = generateReqId("stream");
    await withTimeout(
      this.client.replyStream(
        frame,
        streamId,
        limitUtf8(content, 20_480),
        false,
      ),
      this.#replyTimeoutMs,
    );
    return {
      complete: async (finalContent) => {
        await withTimeout(
          this.client.replyStream(
            frame,
            streamId,
            limitUtf8(finalContent, 20_480),
            true,
          ),
          this.#replyTimeoutMs,
        );
      },
    };
  }

  async replyText(frame: WsFrameHeaders, content: string): Promise<void> {
    const stream = await this.beginTextStream(frame, content);
    await stream.complete(content);
  }

  async sendText(targetId: string, content: string): Promise<void> {
    await withTimeout(
      this.client.sendMessage(targetId, {
        msgtype: "markdown",
        markdown: { content: limitUtf8(content, 20_480) },
      }),
      this.#replyTimeoutMs,
    );
  }
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => {
          reject(new Error(`WeCom replyStream timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timeout) {
      clearTimeout(timeout);
    }
  }
}

function limitUtf8(content: string, maxBytes: number): string {
  const encoded = Buffer.from(content, "utf8");
  if (encoded.byteLength <= maxBytes) {
    return content;
  }
  return encoded.subarray(0, maxBytes).toString("utf8").replace(/\uFFFD$/, "");
}
