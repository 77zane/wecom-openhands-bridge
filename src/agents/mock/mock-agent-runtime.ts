import { randomUUID } from "node:crypto";

import type {
  AgentEvent,
  AgentArtifactData,
  AgentInput,
  AgentRuntime,
  AgentRuntimeCapabilities,
  AgentSession,
  AgentSessionRef,
  AgentStatus,
  CreateAgentSessionOptions,
} from "../agent-runtime.js";

export class MockAgentRuntime implements AgentRuntime {
  readonly type = "mock";
  readonly #sessions = new Map<string, AgentSession>();

  capabilities(): AgentRuntimeCapabilities {
    return {
      streaming: true,
      attachments: true,
      outputArtifacts: true,
      cancellation: true,
      resumableSessions: true,
      concurrentSessions: true,
    };
  }

  async createSession(options: CreateAgentSessionOptions): Promise<AgentSession> {
    const sessionId = options.preferredSessionId ?? randomUUID();
    const session: AgentSession = {
      ref: {
        runtimeType: this.type,
        sessionId,
        metadata: { sessionKey: options.sessionKey },
      },
      status: "idle",
    };
    this.#sessions.set(sessionId, session);
    return session;
  }

  async getSession(ref: AgentSessionRef): Promise<AgentSession | null> {
    return this.#sessions.get(ref.sessionId) ?? null;
  }

  async *run(ref: AgentSessionRef, input: AgentInput): AsyncIterable<AgentEvent> {
    const session = this.#requireSession(ref);
    session.status = "running";
    yield { type: "status_changed", status: "running" };
    yield { type: "message_completed", text: `mock:${input.text ?? ""}` };
    session.status = "idle";
    yield { type: "status_changed", status: "idle" };
  }

  async getStatus(ref: AgentSessionRef): Promise<AgentStatus> {
    return this.#requireSession(ref).status;
  }

  async downloadArtifact(_ref: AgentSessionRef, artifactId: string): Promise<AgentArtifactData> {
    throw new Error(`mock artifact not found: ${artifactId}`);
  }

  async cancel(ref: AgentSessionRef): Promise<void> {
    this.#requireSession(ref).status = "idle";
  }

  async closeSession(ref: AgentSessionRef): Promise<void> {
    const session = this.#requireSession(ref);
    session.status = "closed";
  }

  #requireSession(ref: AgentSessionRef): AgentSession {
    const session = this.#sessions.get(ref.sessionId);
    if (!session) {
      throw new Error(`mock session not found: ${ref.sessionId}`);
    }
    return session;
  }
}
