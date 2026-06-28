import { describe, expect, it } from "vitest";

import { SqliteProcessedMessageRepository } from "../../src/infrastructure/sqlite/sqlite-processed-message-repository.js";

describe("SqliteProcessedMessageRepository", () => {
  it("claims a message id only once and stores completion", async () => {
    const repository = new SqliteProcessedMessageRepository(":memory:");

    await expect(repository.claim("msg-1", "wecom:bot:group:g1")).resolves.toBe(true);
    await expect(repository.claim("msg-1", "wecom:bot:group:g1")).resolves.toBe(false);
    await repository.markCompleted("msg-1");

    await expect(repository.findByMessageId("msg-1")).resolves.toMatchObject({
      status: "COMPLETED",
      sessionKey: "wecom:bot:group:g1",
    });
    repository.close();
  });

  it("keeps failure details so a redelivery does not execute twice", async () => {
    const repository = new SqliteProcessedMessageRepository(":memory:");
    await repository.claim("msg-2", "wecom:bot:single:user:u1");
    await repository.markFailed("msg-2", "agent timed out");

    await expect(repository.claim("msg-2", "wecom:bot:single:user:u1")).resolves.toBe(false);
    await expect(repository.findByMessageId("msg-2")).resolves.toMatchObject({
      status: "FAILED",
      errorMessage: "agent timed out",
    });
    repository.close();
  });
});
