import type { AgentSessionRef } from "../../agents/agent-runtime.js";

export type SessionBindingStatus = "CREATING" | "ACTIVE" | "ERROR" | "LOST" | "CLOSED";

export interface SessionBinding {
  sessionKey: string;
  runtimeType: string;
  runtimeSessionId: string | null;
  status: SessionBindingStatus;
  metadata?: Readonly<Record<string, unknown>>;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ClaimCreatingInput {
  sessionKey: string;
  runtimeType: string;
  proposedRuntimeSessionId: string;
}

export interface ClaimCreatingResult {
  binding: SessionBinding;
  claimed: boolean;
}

export interface MarkBindingFailureInput {
  sessionKey: string;
  status: "ERROR" | "LOST";
  errorCode: string;
  errorMessage: string;
}

export interface BeginBindingRecreateInput {
  sessionKey: string;
  runtimeType: string;
  proposedRuntimeSessionId: string;
  errorCode: string;
  errorMessage: string;
}

export interface SessionBindingRepository {
  findBySessionKey(sessionKey: string): Promise<SessionBinding | null>;
  claimCreating(input: ClaimCreatingInput): Promise<ClaimCreatingResult>;
  beginRecreate(input: BeginBindingRecreateInput): Promise<SessionBinding>;
  markActive(sessionKey: string, ref: AgentSessionRef): Promise<SessionBinding>;
  markFailure(input: MarkBindingFailureInput): Promise<SessionBinding>;
}
