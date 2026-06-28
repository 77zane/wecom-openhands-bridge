import type Database from "better-sqlite3";

import type {
  ProcessedMessage,
  ProcessedMessageRepository,
  ProcessedMessageStatus,
} from "../../core/message/processed-message.js";
import { openBridgeDatabase } from "./open-bridge-database.js";

interface ProcessedMessageRow {
  message_id: string;
  session_key: string;
  status: ProcessedMessageStatus;
  error_message: string | null;
  created_at: string;
  updated_at: string;
}

export class SqliteProcessedMessageRepository implements ProcessedMessageRepository {
  readonly #database: Database.Database;

  constructor(path: string) {
    this.#database = openBridgeDatabase(path);
  }

  async claim(messageId: string, sessionKey: string): Promise<boolean> {
    const now = new Date().toISOString();
    const result = this.#database.prepare(`
      INSERT OR IGNORE INTO processed_messages (
        message_id, session_key, status, created_at, updated_at
      ) VALUES (?, ?, 'PROCESSING', ?, ?)
    `).run(messageId, sessionKey, now, now);
    return result.changes === 1;
  }

  async findByMessageId(messageId: string): Promise<ProcessedMessage | null> {
    const row = this.#database.prepare(`
      SELECT message_id, session_key, status, error_message, created_at, updated_at
      FROM processed_messages
      WHERE message_id = ?
    `).get(messageId) as ProcessedMessageRow | undefined;
    if (!row) {
      return null;
    }
    return {
      messageId: row.message_id,
      sessionKey: row.session_key,
      status: row.status,
      errorMessage: row.error_message,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  async markCompleted(messageId: string): Promise<void> {
    this.#transition(messageId, "COMPLETED", null);
  }

  async markFailed(messageId: string, errorMessage: string): Promise<void> {
    this.#transition(messageId, "FAILED", errorMessage);
  }

  close(): void {
    this.#database.close();
  }

  #transition(
    messageId: string,
    status: Extract<ProcessedMessageStatus, "COMPLETED" | "FAILED">,
    errorMessage: string | null,
  ): void {
    const result = this.#database.prepare(`
      UPDATE processed_messages
      SET status = ?, error_message = ?, updated_at = ?
      WHERE message_id = ? AND status = 'PROCESSING'
    `).run(status, errorMessage, new Date().toISOString(), messageId);
    if (result.changes !== 1) {
      throw new Error(`invalid processed message transition to ${status}: ${messageId}`);
    }
  }
}
