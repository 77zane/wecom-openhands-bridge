export type ProcessedMessageStatus = "PROCESSING" | "COMPLETED" | "FAILED";

export interface ProcessedMessage {
  messageId: string;
  sessionKey: string;
  status: ProcessedMessageStatus;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProcessedMessageRepository {
  claim(messageId: string, sessionKey: string): Promise<boolean>;
  findByMessageId(messageId: string): Promise<ProcessedMessage | null>;
  markCompleted(messageId: string): Promise<void>;
  markFailed(messageId: string, errorMessage: string): Promise<void>;
}
