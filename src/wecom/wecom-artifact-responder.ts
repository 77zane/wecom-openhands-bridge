import type {
  UploadMediaFinishResult,
  UploadMediaOptions,
  WeComMediaType,
  WsFrame,
} from "@wecom/aibot-node-sdk";

import type { AgentArtifactData } from "../agents/agent-runtime.js";

export interface WeComArtifactResponder {
  sendFile(targetId: string, artifact: AgentArtifactData): Promise<void>;
}

export interface WeComMediaClient {
  uploadMedia(
    fileBuffer: Buffer,
    options: UploadMediaOptions,
  ): Promise<UploadMediaFinishResult>;
  sendMediaMessage(
    chatid: string,
    mediaType: WeComMediaType,
    mediaId: string,
  ): Promise<WsFrame>;
}

export class SdkWeComArtifactResponder implements WeComArtifactResponder {
  constructor(private readonly client: WeComMediaClient) {}

  async sendFile(targetId: string, artifact: AgentArtifactData): Promise<void> {
    const uploaded = await this.client.uploadMedia(Buffer.from(artifact.data), {
      type: "file",
      filename: artifact.filename,
    });
    await this.client.sendMediaMessage(targetId, "file", uploaded.media_id);
  }
}
