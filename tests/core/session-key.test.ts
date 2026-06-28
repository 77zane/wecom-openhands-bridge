import { describe, expect, it } from "vitest";

import { buildSessionKey } from "../../src/core/session/session-key.js";

describe("buildSessionKey", () => {
  it("同一个机器人和群聊中的不同用户共享session key", () => {
    const first = buildSessionKey({
      aibotId: "bot-1",
      chatType: "group",
      chatId: "group-1",
      userId: "user-a",
    });
    const second = buildSessionKey({
      aibotId: "bot-1",
      chatType: "group",
      chatId: "group-1",
      userId: "user-b",
    });

    expect(first).toBe("wecom:bot-1:group:group-1");
    expect(second).toBe(first);
  });

  it("不同群聊使用不同session key", () => {
    expect(
      buildSessionKey({
        aibotId: "bot-1",
        chatType: "group",
        chatId: "group-1",
        userId: "user-a",
      }),
    ).not.toBe(
      buildSessionKey({
        aibotId: "bot-1",
        chatType: "group",
        chatId: "group-2",
        userId: "user-a",
      }),
    );
  });

  it("单聊按用户区分且与群聊隔离", () => {
    expect(
      buildSessionKey({
        aibotId: "bot-1",
        chatType: "single",
        userId: "user-a",
      }),
    ).toBe("wecom:bot-1:single:user:user-a");
  });

  it("群聊缺少chatId时拒绝生成key", () => {
    expect(() =>
      buildSessionKey({
        aibotId: "bot-1",
        chatType: "group",
        userId: "user-a",
      }),
    ).toThrow("group message requires chatId");
  });
});
