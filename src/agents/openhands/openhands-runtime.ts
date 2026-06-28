import { randomBytes } from "node:crypto";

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

export interface OpenHandsRuntimeOptions {
  baseUrl: string;
  timeoutMs?: number;
  pollIntervalMs?: number;
  fetch?: typeof globalThis.fetch;
}

export class OpenHandsRuntimeError extends Error {
  constructor(
    readonly code: "OPENHANDS_HTTP_ERROR" | "OPENHANDS_PROTOCOL_ERROR" | "OPENHANDS_SESSION_ERROR" | "OPENHANDS_TIMEOUT" | "OPENHANDS_UNSUPPORTED",
    message: string,
    readonly status?: number,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "OpenHandsRuntimeError";
  }
}

interface StartTask {
  id: string;
  status: string;
  detail?: string | null;
  app_conversation_id?: string | null;
  sandbox_id?: string | null;
}

interface AppConversation {
  id: string;
  sandbox_id: string;
  sandbox_status: string;
  execution_status?: string | null;
  conversation_url?: string | null;
  session_api_key?: string | null;
}

interface SendMessageResult {
  success?: boolean;
  sandbox_status?: string | null;
  message?: string | null;
}

interface OpenHandsEvent {
  id?: string;
  source?: string;
  kind?: string;
  action?: {
    kind?: string;
    message?: string;
  };
  observation?: {
    kind?: string;
    content?: Array<{ type?: string; text?: string }>;
  };
  llm_message?: {
    role?: string;
    content?: Array<{ type?: string; text?: string }>;
  };
}

export class OpenHandsRuntime implements AgentRuntime {
  readonly type = "openhands";
  readonly #baseUrl: string;
  readonly #timeoutMs: number;
  readonly #pollIntervalMs: number;
  readonly #fetch: typeof globalThis.fetch;

  constructor(options: OpenHandsRuntimeOptions) {
    this.#baseUrl = options.baseUrl.replace(/\/$/, "");
    this.#timeoutMs = options.timeoutMs ?? 180_000;
    this.#pollIntervalMs = options.pollIntervalMs ?? 500;
    this.#fetch = options.fetch ?? globalThis.fetch;
  }

  capabilities(): AgentRuntimeCapabilities {
    return {
      streaming: false,
      attachments: true,
      outputArtifacts: true,
      cancellation: false,
      resumableSessions: true,
      concurrentSessions: true,
    };
  }

  async createSession(options: CreateAgentSessionOptions): Promise<AgentSession> {
    const body = {
      ...(options.preferredSessionId ? { conversation_id: options.preferredSessionId } : {}),
      ...(options.title ? { title: options.title } : {}),
      system_message_suffix: [
        "When the user asks you to send, return, forward, share, or upload back any file to the WeCom user,",
        "include one marker per file in the final answer using exactly: [[wecom_file:/absolute/path/to/file]].",
        "This applies both to files you created and to files the user previously uploaded under /workspace/wecom_uploads.",
        "Do not claim a file has been sent unless you include its marker. If multiple files should be sent,",
        "include one marker for each file. Only mark final user-facing artifacts, not internal working files.",
      ].join(" "),
    };
    let task = asStartTask(await this.#json("/api/v1/app-conversations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }));
    const deadline = Date.now() + this.#timeoutMs;

    while (task.status !== "READY") {
      if (task.status === "ERROR") {
        throw new OpenHandsRuntimeError(
          "OPENHANDS_PROTOCOL_ERROR",
          `OpenHands failed to create conversation: ${task.detail ?? "unknown error"}`,
        );
      }
      await this.#wait(deadline, "creating OpenHands conversation");
      const tasks = await this.#json(
        `/api/v1/app-conversations/start-tasks?ids=${encodeURIComponent(task.id)}`,
      );
      if (!Array.isArray(tasks) || !tasks[0]) {
        throw new OpenHandsRuntimeError(
          "OPENHANDS_PROTOCOL_ERROR",
          `OpenHands start task disappeared: ${task.id}`,
        );
      }
      task = asStartTask(tasks[0]);
    }

    if (!task.app_conversation_id || !task.sandbox_id) {
      throw new OpenHandsRuntimeError(
        "OPENHANDS_PROTOCOL_ERROR",
        `OpenHands READY task is missing conversation or sandbox id: ${task.id}`,
      );
    }
    const conversation = await this.#lookupConversation(task.app_conversation_id);
    if (!conversation) {
      throw new OpenHandsRuntimeError(
        "OPENHANDS_PROTOCOL_ERROR",
        `OpenHands READY task has no app conversation: ${task.app_conversation_id}`,
      );
    }
    assertUsableConversation(conversation, "creating OpenHands conversation");
    return {
      ref: {
        runtimeType: this.type,
        sessionId: conversation.id,
        metadata: { sandboxId: conversation.sandbox_id },
      },
      status: "idle",
    };
  }

  async getSession(ref: AgentSessionRef): Promise<AgentSession | null> {
    const conversation = await this.#lookupConversation(ref.sessionId);
    if (!conversation) {
      return null;
    }
    if (conversation.sandbox_status === "MISSING") {
      return null;
    }
    return {
      ref: {
        runtimeType: this.type,
        sessionId: conversation.id,
        metadata: { sandboxId: conversation.sandbox_id },
      },
      status: mapStatus(conversation),
    };
  }

  async *run(ref: AgentSessionRef, input: AgentInput): AsyncIterable<AgentEvent> {
    if (!input.text && input.attachments.length === 0) {
      throw new OpenHandsRuntimeError(
        "OPENHANDS_UNSUPPORTED",
        "OpenHands input requires text or an attachment",
      );
    }

    await this.#requireUsableConversation(ref.sessionId, "starting OpenHands run");
    const uploadedPaths = await this.#uploadAttachments(ref.sessionId, input);
    const prompt = buildPrompt(input.text, uploadedPaths);
    const baseline = new Set(
      (await this.#getEvents(ref.sessionId)).map((event) => event.id).filter(isString),
    );
    const sendResult = asSendMessageResult(await this.#json(
      `/api/v1/app-conversations/${encodeURIComponent(ref.sessionId)}/send-message`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          role: "user",
          content: [{ type: "text", text: prompt }],
          run: true,
        }),
      },
    ));
    if (sendResult.success === false) {
      throw new OpenHandsRuntimeError(
        "OPENHANDS_SESSION_ERROR",
        `OpenHands rejected message for ${ref.sessionId}: ${sendResult.message ?? "unknown error"}`,
      );
    }
    if (sendResult.sandbox_status === "ERROR") {
      throw new OpenHandsRuntimeError(
        "OPENHANDS_SESSION_ERROR",
        `OpenHands rejected message for ${ref.sessionId}: sandbox_status=ERROR`,
      );
    }
    yield { type: "status_changed", status: "running" };
    const deadline = Date.now() + this.#timeoutMs;
    while (true) {
      const conversation = await this.#lookupConversation(ref.sessionId);
      if (!conversation) {
        throw new OpenHandsRuntimeError(
          "OPENHANDS_SESSION_ERROR",
          `OpenHands conversation disappeared while waiting for reply: ${ref.sessionId}`,
        );
      }
      // Only fail immediately on definitive execution failure, not transient sandbox states
      if (conversation.execution_status === "error" || conversation.execution_status === "stuck") {
        throw new OpenHandsRuntimeError(
          "OPENHANDS_SESSION_ERROR",
          `OpenHands conversation is unusable while waiting for OpenHands reply to ${input.messageId}: ${ref.sessionId}; sandbox_status=${conversation.sandbox_status}; execution_status=${conversation.execution_status}`,
        );
      }
      const events = await this.#getEvents(ref.sessionId);
      const reply = events.find((event) =>
        event.id && !baseline.has(event.id) && assistantText(event) !== null,
      );
      if (reply) {
        const parsed = parseAssistantReply(assistantText(reply)!);
        yield { type: "message_completed", text: parsed.text };
        for (const artifactPath of parsed.artifactPaths) {
          yield {
            type: "artifact_created",
            artifactId: artifactPath,
            filename: filenameFromPath(artifactPath),
          };
        }
        yield { type: "status_changed", status: "idle" };
        return;
      }
      await this.#wait(deadline, `waiting for OpenHands reply to ${input.messageId}`);
    }
  }

  async downloadArtifact(
    ref: AgentSessionRef,
    artifactId: string,
  ): Promise<AgentArtifactData> {
    if (!artifactId.startsWith("/")) {
      throw new OpenHandsRuntimeError(
        "OPENHANDS_PROTOCOL_ERROR",
        `OpenHands artifact path must be absolute: ${artifactId}`,
      );
    }
    const conversation = await this.#requireLiveConversation(ref.sessionId);
    const url = new URL("/api/file/download", dockerReachableUrl(conversation.conversation_url!));
    url.searchParams.set("path", artifactId);
    const data = await this.#binary(url.toString(), conversation.session_api_key!);
    return {
      filename: filenameFromPath(artifactId),
      mimeType: "application/octet-stream",
      data,
    };
  }

  async getStatus(ref: AgentSessionRef): Promise<AgentStatus> {
    return (await this.getSession(ref))?.status ?? "closed";
  }

  async cancel(_ref: AgentSessionRef): Promise<void> {
    throw new OpenHandsRuntimeError(
      "OPENHANDS_UNSUPPORTED",
      "OpenHands App Server does not expose cancellation through this adapter",
    );
  }

  async closeSession(ref: AgentSessionRef): Promise<void> {
    await this.#json(`/api/v1/app-conversations/${encodeURIComponent(ref.sessionId)}`, {
      method: "DELETE",
    });
  }

  async #getEvents(conversationId: string): Promise<OpenHandsEvent[]> {
    const data = await this.#json(
      `/api/v1/conversation/${encodeURIComponent(conversationId)}/events/search?sort_order=TIMESTAMP_DESC&limit=100`,
    );
    if (!isRecord(data) || !Array.isArray(data.items)) {
      throw new OpenHandsRuntimeError(
        "OPENHANDS_PROTOCOL_ERROR",
        "OpenHands event search returned an invalid page",
      );
    }
    return data.items as OpenHandsEvent[];
  }

  async #lookupConversation(conversationId: string): Promise<AppConversation | null> {
    const data = await this.#json(
      `/api/v1/app-conversations?ids=${encodeURIComponent(conversationId)}`,
    );
    if (!Array.isArray(data)) {
      throw new OpenHandsRuntimeError(
        "OPENHANDS_PROTOCOL_ERROR",
        "OpenHands conversation lookup did not return an array",
      );
    }
    if (data[0] === null || data[0] === undefined) {
      return null;
    }
    return asConversation(data[0]);
  }

  async #requireLiveConversation(conversationId: string): Promise<AppConversation> {
    const conversation = await this.#lookupConversation(conversationId);
    if (conversation) {
      assertUsableConversation(conversation, "requiring live OpenHands conversation");
    }
    if (!conversation?.conversation_url || !conversation.session_api_key) {
      throw new OpenHandsRuntimeError(
        "OPENHANDS_PROTOCOL_ERROR",
        `OpenHands conversation has no live Agent Server access: ${conversationId}`,
      );
    }
    return conversation;
  }

  async #requireUsableConversation(conversationId: string, operation: string): Promise<AppConversation> {
    const conversation = await this.#lookupConversation(conversationId);
    if (!conversation) {
      throw new OpenHandsRuntimeError(
        "OPENHANDS_SESSION_ERROR",
        `OpenHands conversation disappeared while ${operation}: ${conversationId}`,
      );
    }
    assertUsableConversation(conversation, operation);
    return conversation;
  }

  async #uploadAttachments(conversationId: string, input: AgentInput): Promise<string[]> {
    if (input.attachments.length === 0) {
      return [];
    }
    const conversation = await this.#requireLiveConversation(conversationId);
    const paths: string[] = [];
    for (const attachment of input.attachments) {
      if (attachment.source.type !== "buffer") {
        throw new OpenHandsRuntimeError(
          "OPENHANDS_UNSUPPORTED",
          `unsupported attachment source: ${attachment.source.type}`,
        );
      }
      const filename = uniqueUploadedFilename(attachment.filename);
      const messageDirectory = safePathSegment(input.messageId);
      const destination = `/workspace/wecom_uploads/${messageDirectory}/${filename}`;
      const url = new URL("/api/file/upload", dockerReachableUrl(conversation.conversation_url!));
      url.searchParams.set("path", destination);
      const form = new FormData();
      const bytes = Uint8Array.from(attachment.source.data);
      form.append("file", new Blob([bytes.buffer], { type: attachment.mimeType }), filename);
      await this.#json(url.toString(), {
        method: "POST",
        headers: { "X-Session-API-Key": conversation.session_api_key! },
        body: form,
      });
      paths.push(destination);
    }
    return paths;
  }

  async #json(path: string, init?: RequestInit): Promise<unknown> {
    let response: Response;
    try {
      const url = /^https?:\/\//i.test(path) ? path : `${this.#baseUrl}${path}`;
      response = await this.#fetch(url, {
        ...init,
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch (cause) {
      throw new OpenHandsRuntimeError(
        "OPENHANDS_HTTP_ERROR",
        `OpenHands request failed for ${path}: ${errorMessage(cause)}`,
        undefined,
        { cause },
      );
    }
    const text = await response.text();
    if (!response.ok) {
      throw new OpenHandsRuntimeError(
        "OPENHANDS_HTTP_ERROR",
        `OpenHands ${response.status} for ${path}: ${text.slice(0, 1_000)}`,
        response.status,
      );
    }
    if (!text) {
      return null;
    }
    try {
      return JSON.parse(text) as unknown;
    } catch (cause) {
      throw new OpenHandsRuntimeError(
        "OPENHANDS_PROTOCOL_ERROR",
        `OpenHands returned invalid JSON for ${path}`,
        response.status,
        { cause },
      );
    }
  }

  async #binary(url: string, sessionApiKey: string): Promise<Uint8Array> {
    let response: Response;
    try {
      response = await this.#fetch(url, {
        headers: { "X-Session-API-Key": sessionApiKey },
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch (cause) {
      throw new OpenHandsRuntimeError(
        "OPENHANDS_HTTP_ERROR",
        `OpenHands artifact download failed: ${errorMessage(cause)}`,
        undefined,
        { cause },
      );
    }
    if (!response.ok) {
      throw new OpenHandsRuntimeError(
        "OPENHANDS_HTTP_ERROR",
        `OpenHands artifact download returned ${response.status}`,
        response.status,
      );
    }
    return new Uint8Array(await response.arrayBuffer());
  }

  async #wait(deadline: number, operation: string): Promise<void> {
    if (Date.now() >= deadline) {
      throw new OpenHandsRuntimeError(
        "OPENHANDS_TIMEOUT",
        `Timed out while ${operation}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, this.#pollIntervalMs));
  }
}

function asStartTask(value: unknown): StartTask {
  if (!isRecord(value) || !isString(value.id) || !isString(value.status)) {
    throw new OpenHandsRuntimeError(
      "OPENHANDS_PROTOCOL_ERROR",
      "OpenHands returned an invalid start task",
    );
  }
  return value as unknown as StartTask;
}

function asConversation(value: unknown): AppConversation {
  if (
    !isRecord(value)
    || !isString(value.id)
    || !isString(value.sandbox_id)
    || !isString(value.sandbox_status)
  ) {
    throw new OpenHandsRuntimeError(
      "OPENHANDS_PROTOCOL_ERROR",
      "OpenHands returned an invalid app conversation",
    );
  }
  return value as unknown as AppConversation;
}

function asSendMessageResult(value: unknown): SendMessageResult {
  if (!isRecord(value)) {
    throw new OpenHandsRuntimeError(
      "OPENHANDS_PROTOCOL_ERROR",
      "OpenHands send-message returned an invalid result",
    );
  }
  return value as SendMessageResult;
}

function assertUsableConversation(conversation: AppConversation, operation: string): void {
  const status = mapStatus(conversation);
  if (status === "error") {
    throw new OpenHandsRuntimeError(
      "OPENHANDS_SESSION_ERROR",
      [
        `OpenHands conversation is unusable while ${operation}: ${conversation.id}`,
        `sandbox_status=${conversation.sandbox_status}`,
        `execution_status=${conversation.execution_status ?? "null"}`,
      ].join("; "),
    );
  }
}

function mapStatus(conversation: AppConversation): AgentStatus {
  if (conversation.sandbox_status === "ERROR") {
    return "error";
  }
  if (conversation.sandbox_status === "STARTING") {
    return "creating";
  }
  if (conversation.execution_status === "running") {
    return "running";
  }
  if (conversation.execution_status === "error" || conversation.execution_status === "stuck") {
    return "error";
  }
  return "idle";
}

function assistantText(event: OpenHandsEvent): string | null {
  if (
    event.kind === "ActionEvent"
    && event.source === "agent"
    && event.action?.kind === "FinishAction"
    && isString(event.action.message)
  ) {
    return event.action.message;
  }
  if (
    event.kind === "ObservationEvent"
    && event.source === "environment"
    && event.observation?.kind === "FinishObservation"
    && Array.isArray(event.observation.content)
  ) {
    const parts = event.observation.content
      .filter((item) => item.type === "text" && isString(item.text))
      .map((item) => item.text!);
    return parts.length > 0 ? parts.join("") : null;
  }
  if (
    event.kind !== "MessageEvent"
    || event.source !== "agent"
    || event.llm_message?.role !== "assistant"
    || !Array.isArray(event.llm_message.content)
  ) {
    return null;
  }
  const parts = event.llm_message.content
    .filter((item) => item.type === "text" && isString(item.text))
    .map((item) => item.text!);
  return parts.length > 0 ? parts.join("") : null;
}

function buildPrompt(text: string | undefined, uploadedPaths: readonly string[]): string {
  const parts = text ? [text] : ["The user sent the following file(s)."];
  if (uploadedPaths.length > 0) {
    parts.push(
      "The files have already been saved in the workspace. Read them from these exact paths:",
      ...uploadedPaths.map((path) => `- ${path}`),
    );
  }
  return parts.join("\n\n");
}

function parseAssistantReply(text: string): { text: string; artifactPaths: string[] } {
  const artifactPaths: string[] = [];
  const cleaned = text.replace(/\[\[wecom_file:(\/[^\]\r\n]+)\]\]/g, (_match, path: string) => {
    artifactPaths.push(path.trim());
    return "";
  }).trim();
  return {
    text: cleaned || (artifactPaths.length > 0 ? "文件已生成。" : ""),
    artifactPaths: [...new Set(artifactPaths)],
  };
}

function uniqueUploadedFilename(originalName: string): string {
  const safeName = safePathSegment(originalName);
  const dotIndex = safeName.lastIndexOf(".");
  const hasExtension = dotIndex > 0 && dotIndex < safeName.length - 1;
  const base = hasExtension ? safeName.slice(0, dotIndex) : safeName;
  const extension = hasExtension ? safeName.slice(dotIndex) : "";
  return `${base}_${randomSuffix()}${extension}`;
}

function randomSuffix(): string {
  return randomBytes(3).toString("hex");
}

function safePathSegment(value: string): string {
  const safe = value
    .normalize("NFC")
    .replace(/[\\/:*?"<>|\u0000-\u001F\u007F]/g, "_")
    .replace(/^\.+$/, "_")
    .trim();
  return safe || "file";
}

function filenameFromPath(path: string): string {
  return path.split("/").filter(Boolean).at(-1) ?? "artifact";
}

function dockerReachableUrl(rawUrl: string): string {
  const localhostHost = process.env.OPENHANDS_CONVERSATION_LOCALHOST_HOST?.trim();
  if (!localhostHost) {
    return rawUrl;
  }
  const url = new URL(rawUrl);
  if (url.hostname === "localhost" || url.hostname === "127.0.0.1") {
    url.hostname = localhostHost;
  }
  return url.toString();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
