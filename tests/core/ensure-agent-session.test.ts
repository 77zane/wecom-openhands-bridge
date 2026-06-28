import { describe, expect, it } from "vitest";

import type {
  AgentRuntime,
  AgentSession,
  AgentSessionRef,
  CreateAgentSessionOptions,
} from "../../src/agents/agent-runtime.js";
import { MockAgentRuntime } from "../../src/agents/mock/mock-agent-runtime.js";
import {
  AgentSessionBindingError,
  EnsureAgentSessionService,
} from "../../src/core/session/ensure-agent-session.js";
import { InMemorySessionBindingRepository } from "../../src/core/session/in-memory-session-binding-repository.js";

describe("EnsureAgentSessionService", () => {
  it("creates and persists a backend session when no binding exists", async () => {
    const repository = new InMemorySessionBindingRepository();
    const runtime = new CountingRuntime();
    const service = createService(repository, runtime);

    const ref = await service.ensure("wecom:bot:single:user:u1", "mock");

    expect(runtime.createCount).toBe(1);
    expect(ref.sessionId).toBeTruthy();
    await expect(repository.findBySessionKey("wecom:bot:single:user:u1")).resolves.toMatchObject({
      status: "ACTIVE",
      runtimeSessionId: ref.sessionId,
    });
  });

  it("connects to an existing binding without creating another session", async () => {
    const repository = new InMemorySessionBindingRepository();
    const runtime = new CountingRuntime();
    const existing = await runtime.createSession({ sessionKey: "seed" });
    await repository.claimCreating({
      sessionKey: "wecom:bot:group:g1",
      runtimeType: "mock",
      proposedRuntimeSessionId: existing.ref.sessionId,
    });
    await repository.markActive("wecom:bot:group:g1", existing.ref);
    runtime.createCount = 0;

    const ref = await createService(repository, runtime).ensure("wecom:bot:group:g1", "mock");

    expect(ref).toEqual(existing.ref);
    expect(runtime.createCount).toBe(0);
  });

  it("deduplicates concurrent first creation for the same session key", async () => {
    const repository = new InMemorySessionBindingRepository();
    const runtime = new CountingRuntime(20);
    const service = createService(repository, runtime);

    const [first, second] = await Promise.all([
      service.ensure("wecom:bot:single:user:u2", "mock"),
      service.ensure("wecom:bot:single:user:u2", "mock"),
    ]);

    expect(runtime.createCount).toBe(1);
    expect(first).toEqual(second);
  });

  it("recreates a missing bound backend session and reports recovery details", async () => {
    const repository = new InMemorySessionBindingRepository();
    const runtime = new CountingRuntime();
    await repository.claimCreating({
      sessionKey: "wecom:bot:group:lost",
      runtimeType: "mock",
      proposedRuntimeSessionId: "gone",
    });
    await repository.markActive("wecom:bot:group:lost", {
      runtimeType: "mock",
      sessionId: "gone",
    });

    const result = await createService(repository, runtime).ensureDetailed("wecom:bot:group:lost", "mock");

    expect(runtime.createCount).toBe(1);
    expect(result.ref.sessionId).not.toBe("gone");
    expect(result.recovery).toEqual({
      reason: "backend_session_lost",
      previousRuntimeSessionId: "gone",
      newRuntimeSessionId: result.ref.sessionId,
    });
    await expect(repository.findBySessionKey("wecom:bot:group:lost")).resolves.toMatchObject({
      status: "ACTIVE",
      runtimeSessionId: result.ref.sessionId,
      lastErrorCode: null,
      lastErrorMessage: null,
    });
  });

  it("recreates a binding that was already marked LOST by an earlier delivery", async () => {
    const repository = new InMemorySessionBindingRepository();
    const runtime = new CountingRuntime();
    await repository.claimCreating({
      sessionKey: "wecom:bot:group:already-lost",
      runtimeType: "mock",
      proposedRuntimeSessionId: "gone-before-restart",
    });
    await repository.markActive("wecom:bot:group:already-lost", {
      runtimeType: "mock",
      sessionId: "gone-before-restart",
    });
    await repository.markFailure({
      sessionKey: "wecom:bot:group:already-lost",
      status: "LOST",
      errorCode: "BACKEND_SESSION_LOST",
      errorMessage: "backend session not found: gone-before-restart",
    });

    const result = await createService(repository, runtime).ensureDetailed(
      "wecom:bot:group:already-lost",
      "mock",
    );

    expect(runtime.createCount).toBe(1);
    expect(result.recovery).toEqual({
      reason: "backend_session_lost",
      previousRuntimeSessionId: "gone-before-restart",
      newRuntimeSessionId: result.ref.sessionId,
    });
    await expect(repository.findBySessionKey("wecom:bot:group:already-lost")).resolves.toMatchObject({
      status: "ACTIVE",
      runtimeSessionId: result.ref.sessionId,
    });
  });

  it("keeps an errored binding and returns its concrete error instead of recreating", async () => {
    const repository = new InMemorySessionBindingRepository();
    const runtime = new CountingRuntime();
    runtime.failCreate = new Error("sandbox quota exceeded");
    const service = createService(repository, runtime);

    await expect(service.ensure("wecom:bot:group:g2", "mock")).rejects.toMatchObject({
      code: "BACKEND_SESSION_CREATE_FAILED",
      cause: runtime.failCreate,
    });
    await expect(service.ensure("wecom:bot:group:g2", "mock")).rejects.toMatchObject({
      code: "SESSION_BINDING_UNAVAILABLE",
    });
    expect(runtime.createCount).toBe(1);
    await expect(repository.findBySessionKey("wecom:bot:group:g2")).resolves.toMatchObject({
      status: "ERROR",
      lastErrorMessage: "sandbox quota exceeded",
    });
  });

  it("marks an existing but unusable backend session ERROR without recreating it", async () => {
    const repository = new InMemorySessionBindingRepository();
    const runtime = new CountingRuntime();
    const session = await runtime.createSession({ sessionKey: "seed-error" });
    await repository.claimCreating({
      sessionKey: "wecom:bot:group:backend-error",
      runtimeType: "mock",
      proposedRuntimeSessionId: session.ref.sessionId,
    });
    await repository.markActive("wecom:bot:group:backend-error", session.ref);
    runtime.createCount = 0;
    runtime.forcedStatus = "error";

    await expect(createService(repository, runtime).ensure(
      "wecom:bot:group:backend-error",
      "mock",
    )).rejects.toMatchObject({ code: "BACKEND_SESSION_CONNECT_FAILED" });
    expect(runtime.createCount).toBe(0);
    await expect(repository.findBySessionKey("wecom:bot:group:backend-error"))
      .resolves.toMatchObject({ status: "ERROR" });
  });

  it("marks an active binding LOST after runtime execution fails so the next message can recover", async () => {
    const repository = new InMemorySessionBindingRepository();
    const runtime = new CountingRuntime();
    const service = createService(repository, runtime);
    const ref = await service.ensure("wecom:bot:single:user:run-error", "mock");

    await service.markRuntimeFailure(
      "wecom:bot:single:user:run-error",
      new Error("OpenHands sandbox entered ERROR"),
    );

    await expect(repository.findBySessionKey("wecom:bot:single:user:run-error"))
      .resolves.toMatchObject({
        status: "LOST",
        runtimeSessionId: ref.sessionId,
        lastErrorCode: "BACKEND_SESSION_RUN_FAILED",
        lastErrorMessage: "OpenHands sandbox entered ERROR",
      });
  });
});

function createService(
  repository: InMemorySessionBindingRepository,
  runtime: AgentRuntime,
): EnsureAgentSessionService {
  return new EnsureAgentSessionService(repository, (type) => {
    if (type !== runtime.type) {
      throw new AgentSessionBindingError("RUNTIME_NOT_CONFIGURED", `runtime not configured: ${type}`);
    }
    return runtime;
  });
}

class CountingRuntime extends MockAgentRuntime {
  createCount = 0;
  failCreate?: Error;
  forcedStatus?: AgentSession["status"];

  constructor(private readonly delayMs = 0) {
    super();
  }

  override async createSession(options: CreateAgentSessionOptions): Promise<AgentSession> {
    this.createCount += 1;
    if (this.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    }
    if (this.failCreate) {
      throw this.failCreate;
    }
    return super.createSession(options);
  }

  override async getSession(ref: AgentSessionRef): Promise<AgentSession | null> {
    const session = await super.getSession(ref);
    return session && this.forcedStatus ? { ...session, status: this.forcedStatus } : session;
  }
}
