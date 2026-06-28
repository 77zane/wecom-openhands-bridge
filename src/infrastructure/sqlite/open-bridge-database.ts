import Database from "better-sqlite3";

export function openBridgeDatabase(path: string): Database.Database {
  const database = new Database(path, { timeout: 5_000 });
  database.pragma("foreign_keys = ON");
  if (path !== ":memory:") {
    database.pragma("journal_mode = DELETE");
    database.pragma("synchronous = FULL");
  }
  migrate(database);
  return database;
}

function migrate(database: Database.Database): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS session_bindings (
      session_key TEXT PRIMARY KEY,
      runtime_type TEXT NOT NULL,
      runtime_session_id TEXT,
      status TEXT NOT NULL CHECK (status IN ('CREATING', 'ACTIVE', 'ERROR', 'LOST', 'CLOSED')),
      metadata_json TEXT,
      last_error_code TEXT,
      last_error_message TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_session_bindings_status
      ON session_bindings(status);

    CREATE TABLE IF NOT EXISTS processed_messages (
      message_id TEXT PRIMARY KEY,
      session_key TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('PROCESSING', 'COMPLETED', 'FAILED')),
      error_message TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_processed_messages_session_key
      ON processed_messages(session_key);
  `);
}
