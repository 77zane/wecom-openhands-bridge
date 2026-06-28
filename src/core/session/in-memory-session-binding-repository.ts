import type { AgentSessionRef } from "../../agents/agent-runtime.js";
import type {
  BeginBindingRecreateInput,
  ClaimCreatingInput,
  ClaimCreatingResult,
  MarkBindingFailureInput,
  SessionBinding,
  SessionBindingRepository,
} from "./session-binding.js";

export class InMemorySessionBindingRepository implements SessionBindingRepository {
  readonly #bindings = new Map<string, SessionBinding>();

  async findBySessionKey(sessionKey: string): Promise<SessionBinding | null> {
    return this.#bindings.get(sessionKey) ?? null;
  }

  async claimCreating(input: ClaimCreatingInput): Promise<ClaimCreatingResult> {
    const existing = this.#bindings.get(input.sessionKey);
    if (existing) {
      return { binding: existing, claimed: false };
    }

    const now = new Date().toISOString();
    const binding: SessionBinding = {
      sessionKey: input.sessionKey,
      runtimeType: input.runtimeType,
      runtimeSessionId: input.proposedRuntimeSessionId,
      status: "CREATING",
      lastErrorCode: null,
      lastErrorMessage: null,
      createdAt: now,
      updatedAt: now,
    };
    this.#bindings.set(input.sessionKey, binding);
    return { binding, claimed: true };
  }

  async beginRecreate(input: BeginBindingRecreateInput): Promise<SessionBinding> {
    const current = this.#require(input.sessionKey);
    const updated: SessionBinding = {
      ...current,
      runtimeType: input.runtimeType,
      runtimeSessionId: input.proposedRuntimeSessionId,
      status: "CREATING",
      lastErrorCode: input.errorCode,
      lastErrorMessage: input.errorMessage,
      updatedAt: new Date().toISOString(),
    };
    this.#bindings.set(input.sessionKey, updated);
    return updated;
  }

  async markActive(sessionKey: string, ref: AgentSessionRef): Promise<SessionBinding> {
    const current = this.#require(sessionKey);
    const updated: SessionBinding = {
      ...current,
      runtimeType: ref.runtimeType,
      runtimeSessionId: ref.sessionId,
      ...(ref.metadata ? { metadata: ref.metadata } : {}),
      status: "ACTIVE",
      lastErrorCode: null,
      lastErrorMessage: null,
      updatedAt: new Date().toISOString(),
    };
    this.#bindings.set(sessionKey, updated);
    return updated;
  }

  async markFailure(input: MarkBindingFailureInput): Promise<SessionBinding> {
    const current = this.#require(input.sessionKey);
    const updated: SessionBinding = {
      ...current,
      status: input.status,
      lastErrorCode: input.errorCode,
      lastErrorMessage: input.errorMessage,
      updatedAt: new Date().toISOString(),
    };
    this.#bindings.set(input.sessionKey, updated);
    return updated;
  }

  #require(sessionKey: string): SessionBinding {
    const binding = this.#bindings.get(sessionKey);
    if (!binding) {
      throw new Error(`session binding not found: ${sessionKey}`);
    }
    return binding;
  }
}
