import { randomUUID } from "node:crypto";

import type { AgentRuntime, AgentSessionRef } from "../../agents/agent-runtime.js";
import type { SessionBinding, SessionBindingRepository } from "./session-binding.js";

export type AgentSessionBindingErrorCode =
  | "BACKEND_SESSION_CREATE_FAILED"
  | "BACKEND_SESSION_CONNECT_FAILED"
  | "BACKEND_SESSION_LOST"
  | "BACKEND_SESSION_RUN_FAILED"
  | "RUNTIME_NOT_CONFIGURED"
  | "SESSION_BINDING_INVALID"
  | "SESSION_BINDING_UNAVAILABLE";

export class AgentSessionBindingError extends Error {
  constructor(
    readonly code: AgentSessionBindingErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "AgentSessionBindingError";
  }
}

export type AgentRuntimeResolver = (runtimeType: string) => AgentRuntime;

export interface AgentSessionRecoveryInfo {
  reason: "backend_session_lost";
  previousRuntimeSessionId: string;
  newRuntimeSessionId: string;
}

export interface EnsureAgentSessionResult {
  ref: AgentSessionRef;
  recovery?: AgentSessionRecoveryInfo;
}

export interface EnsureAgentSessionOptions {
  title?: string;
}

export class EnsureAgentSessionService {
  readonly #inFlight = new Map<string, Promise<EnsureAgentSessionResult>>();

  constructor(
    private readonly repository: SessionBindingRepository,
    private readonly resolveRuntime: AgentRuntimeResolver,
  ) {}

  async ensure(
    sessionKey: string,
    runtimeType: string,
    options: EnsureAgentSessionOptions = {},
  ): Promise<AgentSessionRef> {
    return (await this.ensureDetailed(sessionKey, runtimeType, options)).ref;
  }

  ensureDetailed(
    sessionKey: string,
    runtimeType: string,
    options: EnsureAgentSessionOptions = {},
  ): Promise<EnsureAgentSessionResult> {
    const existing = this.#inFlight.get(sessionKey);
    if (existing) {
      return existing;
    }

    const operation = this.#ensureOnce(sessionKey, runtimeType, options);
    this.#inFlight.set(sessionKey, operation);
    void operation.finally(() => {
      if (this.#inFlight.get(sessionKey) === operation) {
        this.#inFlight.delete(sessionKey);
      }
    }).catch(() => undefined);
    return operation;
  }

  async markRuntimeFailure(sessionKey: string, cause: unknown): Promise<void> {
    const message = errorMessage(cause);
    try {
      await this.repository.markFailure({
        sessionKey,
        status: "LOST",
        errorCode: "BACKEND_SESSION_RUN_FAILED",
        errorMessage: message,
      });
    } catch (markCause) {
      console.warn(
        `[bridge] failed to mark session binding as LOST sessionKey=${sessionKey} error=${errorMessage(markCause)}`,
      );
    }
  }

  async #ensureOnce(
    sessionKey: string,
    runtimeType: string,
    options: EnsureAgentSessionOptions,
  ): Promise<EnsureAgentSessionResult> {
    const existing = await this.repository.findBySessionKey(sessionKey);
    if (existing) {
      return this.#connectExisting(existing, options);
    }

    const proposedRuntimeSessionId = randomUUID();
    const claim = await this.repository.claimCreating({
      sessionKey,
      runtimeType,
      proposedRuntimeSessionId,
    });
    if (!claim.claimed) {
      return this.#connectExisting(claim.binding, options);
    }

    try {
      const runtime = this.resolveRuntime(runtimeType);
      const session = await runtime.createSession({
        sessionKey,
        preferredSessionId: proposedRuntimeSessionId,
        ...(options.title ? { title: options.title } : {}),
      });
      await this.repository.markActive(sessionKey, session.ref);
      return { ref: session.ref };
    } catch (cause) {
      const message = errorMessage(cause);
      await this.repository.markFailure({
        sessionKey,
        status: "ERROR",
        errorCode: "BACKEND_SESSION_CREATE_FAILED",
        errorMessage: message,
      });
      throw new AgentSessionBindingError(
        "BACKEND_SESSION_CREATE_FAILED",
        `failed to create backend session for ${sessionKey}: ${message}`,
        { cause },
      );
    }
  }

  async #connectExisting(
    binding: SessionBinding,
    options: EnsureAgentSessionOptions,
  ): Promise<EnsureAgentSessionResult> {
    if (binding.status === "LOST") {
      return this.#recreateLostBinding(binding, options);
    }
    if (binding.status !== "ACTIVE") {
      throw new AgentSessionBindingError(
        "SESSION_BINDING_UNAVAILABLE",
        `session binding ${binding.sessionKey} is ${binding.status}; administrator action is required`,
      );
    }
    if (!binding.runtimeSessionId) {
      throw new AgentSessionBindingError(
        "SESSION_BINDING_INVALID",
        `active session binding has no runtime session id: ${binding.sessionKey}`,
      );
    }

    const ref: AgentSessionRef = {
      runtimeType: binding.runtimeType,
      sessionId: binding.runtimeSessionId,
      ...(binding.metadata ? { metadata: binding.metadata } : {}),
    };
    const runtime = this.resolveRuntime(binding.runtimeType);

    let session;
    try {
      session = await runtime.getSession(ref);
    } catch (cause) {
      const message = errorMessage(cause);
      await this.repository.markFailure({
        sessionKey: binding.sessionKey,
        status: "ERROR",
        errorCode: "BACKEND_SESSION_CONNECT_FAILED",
        errorMessage: message,
      });
      throw new AgentSessionBindingError(
        "BACKEND_SESSION_CONNECT_FAILED",
        `failed to connect backend session ${binding.runtimeSessionId}: ${message}`,
        { cause },
      );
    }

    if (session) {
      if (session.status === "error" || session.status === "closed") {
        const message = `backend session is ${session.status}: ${binding.runtimeSessionId}`;
        await this.repository.markFailure({
          sessionKey: binding.sessionKey,
          status: "ERROR",
          errorCode: "BACKEND_SESSION_CONNECT_FAILED",
          errorMessage: message,
        });
        throw new AgentSessionBindingError(
          "BACKEND_SESSION_CONNECT_FAILED",
          `${message}; automatic recreation is disabled`,
        );
      }
      return { ref: session.ref };
    }

    return this.#recreateLostBinding(binding, options);
  }

  async #recreateLostBinding(
    binding: SessionBinding,
    options: EnsureAgentSessionOptions,
  ): Promise<EnsureAgentSessionResult> {
    const previousRuntimeSessionId = binding.runtimeSessionId;
    if (!previousRuntimeSessionId) {
      throw new AgentSessionBindingError(
        "SESSION_BINDING_INVALID",
        `active session binding has no runtime session id: ${binding.sessionKey}`,
      );
    }

    const proposedRuntimeSessionId = randomUUID();
    await this.repository.beginRecreate({
      sessionKey: binding.sessionKey,
      runtimeType: binding.runtimeType,
      proposedRuntimeSessionId,
      errorCode: "BACKEND_SESSION_LOST",
      errorMessage: `backend session not found: ${previousRuntimeSessionId}; recreating`,
    });

    try {
      const runtime = this.resolveRuntime(binding.runtimeType);
      const session = await runtime.createSession({
        sessionKey: binding.sessionKey,
        preferredSessionId: proposedRuntimeSessionId,
        ...(options.title ? { title: options.title } : {}),
      });
      await this.repository.markActive(binding.sessionKey, session.ref);
      return {
        ref: session.ref,
        recovery: {
          reason: "backend_session_lost",
          previousRuntimeSessionId,
          newRuntimeSessionId: session.ref.sessionId,
        },
      };
    } catch (cause) {
      const message = errorMessage(cause);
      await this.repository.markFailure({
        sessionKey: binding.sessionKey,
        status: "ERROR",
        errorCode: "BACKEND_SESSION_CREATE_FAILED",
        errorMessage: message,
      });
      throw new AgentSessionBindingError(
        "BACKEND_SESSION_CREATE_FAILED",
        `failed to recreate backend session for ${binding.sessionKey}: ${message}`,
        { cause },
      );
    }
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
