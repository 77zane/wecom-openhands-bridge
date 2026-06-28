import type { TextMessage, WsFrame } from "@wecom/aibot-node-sdk";

import { buildSessionKey } from "../core/session/session-key.js";

export interface NormalizedWeComTextMessage {
  messageId: string;
  sessionKey: string;
  botId: string;
  chatType: "single" | "group";
  chatId?: string;
  userId: string;
  text: string;
}

export function normalizeWeComTextMessage(
  frame: WsFrame<TextMessage>,
): NormalizedWeComTextMessage {
  const body = frame.body;
  if (!body) {
    throw new Error("WeCom text callback is missing body");
  }
  if (!body.msgid || !body.aibotid || !body.from?.userid) {
    throw new Error("WeCom text callback is missing message identity");
  }
  if (body.chattype !== "single" && body.chattype !== "group") {
    throw new Error(`unsupported WeCom chat type: ${String(body.chattype)}`);
  }
  if (body.msgtype !== "text" || typeof body.text?.content !== "string") {
    throw new Error("WeCom callback is not a valid text message");
  }

  const sessionKey = buildSessionKey({
    aibotId: body.aibotid,
    chatType: body.chattype,
    ...(body.chatid ? { chatId: body.chatid } : {}),
    userId: body.from.userid,
  });
  return {
    messageId: body.msgid,
    sessionKey,
    botId: body.aibotid,
    chatType: body.chattype,
    ...(body.chatid ? { chatId: body.chatid } : {}),
    userId: body.from.userid,
    text: body.text.content,
  };
}
