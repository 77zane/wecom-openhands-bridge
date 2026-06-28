export type WeComChatType = "group" | "single";

export interface WeComSessionIdentity {
  aibotId: string;
  chatType: WeComChatType;
  chatId?: string;
  userId: string;
}

export function buildSessionKey(identity: WeComSessionIdentity): string {
  if (!identity.aibotId) {
    throw new Error("message requires aibotId");
  }

  if (identity.chatType === "group") {
    if (!identity.chatId) {
      throw new Error("group message requires chatId");
    }
    return `wecom:${identity.aibotId}:group:${identity.chatId}`;
  }

  if (!identity.userId) {
    throw new Error("single message requires userId");
  }
  return `wecom:${identity.aibotId}:single:user:${identity.userId}`;
}
