import type Database from "better-sqlite3";

import type { AgentSessionRef } from "../../agents/agent-runtime.js";
import type {
  BeginBindingRecreateInput,
  ClaimCreatingInput,
  ClaimCreatingResult,
  MarkBindingFailureInput,
  SessionBinding,
  SessionBindingRepository,
  SessionBindingStatus,
} from "../../core/session/session-binding.js";
import { openBridgeDatabase } from "./open-bridge-database.js";

interface SessionBindingRow {
  session_key: string;
  runtime_type: string;
  runtime_session_id: string | null;
  status: SessionBindingStatus;
  metadata_json: string | null;
  last_error_code: string | null;
  last_error_message: string | null;
  created_at: string;
  updated_at: string;
}

export class SqliteSessionBindingRepository implements SessionBindingRepository {
  readonly #database: Database.Database;

  constructor(path: string) {
    this.#database = openBridgeDatabase(path);
  }

  async findBySessionKey(sessionKey: string): Promise<SessionBinding | null> {
    const row = this.#database.prepare(`
      SELECT session_key, runtime_type, runtime_session_id, status, metadata_json,
             last_error_code, last_error_message, created_at, updated_at
      FROM session_bindings
      WHERE session_key = ?
    `).get(sessionKey) as SessionBindingRow | undefined;
    return row ? mapBinding(row) : null;
  }

  async claimCreating(input: ClaimCreatingInput): Promise<ClaimCreatingResult> {
    const now = new Date().toISOString();
    const result = this.#database.prepare(`
      INSERT OR IGNORE INTO session_bindings (
        session_key, runtime_type, runtime_session_id, status, created_at, updated_at
      ) VALUES (?, ?, ?, 'CREATING', ?, ?)
    `).run(
      input.sessionKey,
      input.runtimeType,
      input.proposedRuntimeSessionId,
      now,
      now,
    );
    const binding = await this.findBySessionKey(input.sessionKey);
    if (!binding) {
      throw new Error(`failed to claim or read session binding: ${input.sessionKey}`);
    }
    return { binding, claimed: result.changes === 1 };
  }

  async beginRecreate(input: BeginBindingRecreateInput): Promise<SessionBinding> {
    const result = this.#database.prepare(`
      UPDATE session_bindings
      SET runtime_type = ?, runtime_session_id = ?, status = 'CREATING',
          metadata_json = NULL, last_error_code = ?, last_error_message = ?, updated_at = ?
      WHERE session_key = ? AND status IN ('ACTIVE', 'ERROR', 'LOST')
    `).run(
      input.runtimeType,
      input.proposedRuntimeSessionId,
      input.errorCode,
      input.errorMessage,
      new Date().toISOString(),
      input.sessionKey,
    );
    if (result.changes !== 1) {
      throw new Error(`invalid session binding transition to CREATING: ${input.sessionKey}`);
    }
    return this.#require(input.sessionKey);
  }

  async markActive(sessionKey: string, ref: AgentSessionRef): Promise<SessionBinding> {
    const result = this.#database.prepare(`
      UPDATE session_bindings
      SET runtime_type = ?, runtime_session_id = ?, status = 'ACTIVE', metadata_json = ?,
          last_error_code = NULL, last_error_message = NULL, updated_at = ?
      WHERE session_key = ? AND status = 'CREATING'
    `).run(
      ref.runtimeType,
      ref.sessionId,
      ref.metadata ? JSON.stringify(ref.metadata) : null,
      new Date().toISOString(),
      sessionKey,
    );
    if (result.changes !== 1) {
      throw new Error(`invalid session binding transition to ACTIVE: ${sessionKey}`);
    }
    return this.#require(sessionKey);
  }

  async markFailure(input: MarkBindingFailureInput): Promise<SessionBinding> {
    const result = this.#database.prepare(`
      UPDATE session_bindings
      SET status = ?, last_error_code = ?, last_error_message = ?, updated_at = ?
      WHERE session_key = ? AND status IN ('CREATING', 'ACTIVE')
    `).run(
      input.status,
      input.errorCode,
      input.errorMessage,
      new Date().toISOString(),
      input.sessionKey,
    );
    if (result.changes !== 1) {
      throw new Error(`invalid session binding transition to ${input.status}: ${input.sessionKey}`);
    }
    return this.#require(input.sessionKey);
  }

  close(): void {
    this.#database.close();
  }

  async #require(sessionKey: string): Promise<SessionBinding> {
    const binding = await this.findBySessionKey(sessionKey);
    if (!binding) {
      throw new Error(`session binding not found: ${sessionKey}`);
    }
    return binding;
  }
}

function mapBinding(row: SessionBindingRow): SessionBinding {
  const metadata = row.metadata_json
    ? JSON.parse(row.metadata_json) as Readonly<Record<string, unknown>>
    : undefined;
  return {
    sessionKey: row.session_key,
    runtimeType: row.runtime_type,
    runtimeSessionId: row.runtime_session_id,
    status: row.status,
    ...(metadata ? { metadata } : {}),
    lastErrorCode: row.last_error_code,
    lastErrorMessage: row.last_error_message,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
