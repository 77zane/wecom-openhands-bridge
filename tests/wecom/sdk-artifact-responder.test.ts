import type { WsFrame } from "@wecom/aibot-node-sdk";
import { describe, expect, it, vi } from "vitest";

import { SdkWeComArtifactResponder } from "../../src/wecom/wecom-artifact-responder.js";

it("uploads an artifact then actively sends its media_id", async () => {
  const uploadMedia = vi.fn(async () => ({
    type: "file" as const,
    media_id: "media-123",
    created_at: "now",
  }));
  const sendMediaMessage = vi.fn(async (): Promise<WsFrame> => ({ headers: { req_id: "ack" } }));
  const responder = new SdkWeComArtifactResponder({ uploadMedia, sendMediaMessage });

  await responder.sendFile("user-or-group", {
    filename: "answer.pdf",
    mimeType: "application/pdf",
    data: Buffer.from("PDF"),
  });

  expect(uploadMedia).toHaveBeenCalledWith(expect.any(Buffer), {
    type: "file",
    filename: "answer.pdf",
  });
  expect(sendMediaMessage).toHaveBeenCalledWith("user-or-group", "file", "media-123");
});
