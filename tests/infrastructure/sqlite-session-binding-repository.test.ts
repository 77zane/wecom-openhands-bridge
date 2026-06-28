import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { SqliteSessionBindingRepository } from "../../src/infrastructure/sqlite/sqlite-session-binding-repository.js";

const cleanupPaths: string[] = [];

afterEach(async () => {
  await Promise.all(cleanupPaths.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

describe("SqliteSessionBindingRepository", () => {
  it("atomically lets only one caller claim a session key", async () => {
    const repository = new SqliteSessionBindingRepository(":memory:");

    const first = await repository.claimCreating({
      sessionKey: "wecom:bot:group:g1",
      runtimeType: "openhands",
      proposedRuntimeSessionId: "proposed-1",
    });
    const second = await repository.claimCreating({
      sessionKey: "wecom:bot:group:g1",
      runtimeType: "openhands",
      proposedRuntimeSessionId: "proposed-2",
    });

    expect(first.claimed).toBe(true);
    expect(second.claimed).toBe(false);
    expect(second.binding.runtimeSessionId).toBe("proposed-1");
    repository.close();
  });

  it("persists an active binding across repository restarts", async () => {
    const directory = await mkdtemp(join(tmpdir(), "wecom2agent-sqlite-"));
    cleanupPaths.push(directory);
    const databasePath = join(directory, "bridge.sqlite");
    const first = new SqliteSessionBindingRepository(databasePath);
    await first.claimCreating({
      sessionKey: "wecom:bot:single:user:u1",
      runtimeType: "openhands",
      proposedRuntimeSessionId: "conversation-1",
    });
    await first.markActive("wecom:bot:single:user:u1", {
      runtimeType: "openhands",
      sessionId: "conversation-1",
      metadata: { sandboxId: "sandbox-1" },
    });
    first.close();

    const reopened = new SqliteSessionBindingRepository(databasePath);
    await expect(reopened.findBySessionKey("wecom:bot:single:user:u1")).resolves.toMatchObject({
      status: "ACTIVE",
      runtimeSessionId: "conversation-1",
      metadata: { sandboxId: "sandbox-1" },
    });
    reopened.close();
  });

  it("persists backend failure details without deleting the binding", async () => {
    const repository = new SqliteSessionBindingRepository(":memory:");
    await repository.claimCreating({
      sessionKey: "wecom:bot:group:g2",
      runtimeType: "openhands",
      proposedRuntimeSessionId: "conversation-2",
    });

    await repository.markFailure({
      sessionKey: "wecom:bot:group:g2",
      status: "ERROR",
      errorCode: "OPENHANDS_UNAVAILABLE",
      errorMessage: "connection refused",
    });

    await expect(repository.findBySessionKey("wecom:bot:group:g2")).resolves.toMatchObject({
      status: "ERROR",
      lastErrorCode: "OPENHANDS_UNAVAILABLE",
      lastErrorMessage: "connection refused",
    });
    repository.close();
  });
});
