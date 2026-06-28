export type AgentStatus = "creating" | "idle" | "running" | "error" | "closed";

export interface AgentSessionRef {
  runtimeType: string;
  sessionId: string;
  metadata?: Readonly<Record<string, unknown>>;
}

export interface AgentSession {
  ref: AgentSessionRef;
  status: AgentStatus;
}

export interface CreateAgentSessionOptions {
  sessionKey: string;
  preferredSessionId?: string;
  title?: string;
}

export interface AgentAttachment {
  id: string;
  filename: string;
  mimeType: string;
  size?: number;
  source:
    | { type: "buffer"; data: Uint8Array }
    | { type: "url"; url: string }
    | { type: "object-storage"; key: string };
}

export interface AgentInput {
  messageId: string;
  text?: string;
  attachments: readonly AgentAttachment[];
}

export interface AgentArtifactData {
  filename: string;
  mimeType: string;
  data: Uint8Array;
}

export type AgentEvent =
  | { type: "text_delta"; text: string }
  | { type: "message_completed"; text: string }
  | { type: "status_changed"; status: AgentStatus }
  | {
      type: "artifact_created";
      artifactId: string;
      filename: string;
      mimeType?: string;
    }
  | { type: "error"; code: string; message: string; retryable: boolean };

export interface AgentRuntimeCapabilities {
  streaming: boolean;
  attachments: boolean;
  outputArtifacts: boolean;
  cancellation: boolean;
  resumableSessions: boolean;
  concurrentSessions: boolean;
}

export interface AgentRuntime {
  readonly type: string;

  capabilities(): AgentRuntimeCapabilities;
  createSession(options: CreateAgentSessionOptions): Promise<AgentSession>;
  getSession(ref: AgentSessionRef): Promise<AgentSession | null>;
  run(ref: AgentSessionRef, input: AgentInput): AsyncIterable<AgentEvent>;
  downloadArtifact(ref: AgentSessionRef, artifactId: string): Promise<AgentArtifactData>;
  getStatus(ref: AgentSessionRef): Promise<AgentStatus>;
  cancel(ref: AgentSessionRef): Promise<void>;
  closeSession(ref: AgentSessionRef): Promise<void>;
}
