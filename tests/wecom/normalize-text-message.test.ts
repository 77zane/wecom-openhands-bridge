import { MessageType, type TextMessage, type WsFrame } from "@wecom/aibot-node-sdk";
import { describe, expect, it } from "vitest";

import { normalizeWeComTextMessage } from "../../src/wecom/normalize-text-message.js";

describe("normalizeWeComTextMessage", () => {
  it("normalizes a group message using the group chat id", () => {
    expect(normalizeWeComTextMessage(frame({
      msgid: "msg-g1",
      aibotid: "bot-1",
      chattype: "group",
      chatid: "group-1",
      from: { userid: "user-a" },
      msgtype: MessageType.Text,
      text: { content: "hello group" },
    }))).toMatchObject({
      messageId: "msg-g1",
      sessionKey: "wecom:bot-1:group:group-1",
      text: "hello group",
    });
  });

  it("normalizes a single message using the sender user id", () => {
    expect(normalizeWeComTextMessage(frame({
      msgid: "msg-s1",
      aibotid: "bot-1",
      chattype: "single",
      from: { userid: "user-a" },
      msgtype: MessageType.Text,
      text: { content: "hello" },
    }))).toMatchObject({
      sessionKey: "wecom:bot-1:single:user:user-a",
    });
  });

  it("rejects an invalid callback instead of inventing identity fields", () => {
    expect(() => normalizeWeComTextMessage({ headers: { req_id: "req-bad" } }))
      .toThrow("missing body");
  });
});

function frame(body: TextMessage): WsFrame<TextMessage> {
  return { headers: { req_id: `req-${body.msgid}` }, body };
}
