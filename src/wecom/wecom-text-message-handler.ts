import type { FileMessage, ImageMessage, MixedMessage, TextMessage, VideoMessage, VoiceMessage, WsFrame, WsFrameHeaders } from "@wecom/aibot-node-sdk";

import type {
  AgentAttachment,
  AgentArtifactData,
  AgentInput,
  AgentRuntime,
} from "../agents/agent-runtime.js";
import type { ProcessedMessageRepository } from "../core/message/processed-message.js";
import {
  AgentSessionBindingError,
  type EnsureAgentSessionService,
} from "../core/session/ensure-agent-session.js";
import type { SessionScheduler } from "../core/session/session-scheduler.js";
import { buildSessionKey } from "../core/session/session-key.js";
import { normalizeWeComTextMessage } from "./normalize-text-message.js";
import type { WeComArtifactResponder } from "./wecom-artifact-responder.js";
import type { WeComTextResponder } from "./wecom-text-responder.js";

export interface WeComFileDownloader {
  downloadFile(url: string, aesKey?: string): Promise<{
    buffer: Buffer;
    filename?: string;
  }>;
}

export interface WeComTextMessageHandlerOptions {
  runtime: AgentRuntime;
  ensureSession: EnsureAgentSessionService;
  processedMessages: ProcessedMessageRepository;
  scheduler: SessionScheduler;
  responder: WeComTextResponder;
  fileDownloader?: WeComFileDownloader;
  artifactResponder?: WeComArtifactResponder;
}

export class WeComTextMessageHandler {
  constructor(private readonly options: WeComTextMessageHandlerOptions) {}

  async handle(frame: WsFrame<TextMessage>): Promise<void> {
    const message = normalizeWeComTextMessage(frame);
    if (!await this.#claim(message.messageId, message.sessionKey)) {
      return;
    }
    const targetId = message.chatType === "group" ? message.chatId! : message.userId;
    const mentionLabel = message.chatType === "group" ? resolveMentionLabel(frame.body) : undefined;
    await this.#executeClaimed(
      frame,
      message.messageId,
      message.sessionKey,
      targetId,
      { messageId: message.messageId, text: message.text, attachments: [] },
      mentionLabel,
    );
  }

  async handleFile(frame: WsFrame<FileMessage>): Promise<void> {
    const body = frame.body;
    if (!body?.msgid || !body.aibotid || !body.from?.userid || !body.file?.url) {
      throw new Error("WeCom file callback is missing required fields");
    }
    if (body.chattype !== "single" && body.chattype !== "group") {
      throw new Error(`unsupported WeCom chat type: ${String(body.chattype)}`);
    }
    const sessionKey = buildSessionKey({
      aibotId: body.aibotid,
      chatType: body.chattype,
      ...(body.chatid ? { chatId: body.chatid } : {}),
      userId: body.from.userid,
    });
    if (!await this.#claim(body.msgid, sessionKey)) {
      return;
    }
    const targetId = body.chattype === "group" ? body.chatid! : body.from.userid;
    const mentionLabel = body.chattype === "group" ? resolveMentionLabel(body) : undefined;
    let downloaded: Awaited<ReturnType<WeComFileDownloader["downloadFile"]>>;
    try {
      if (!this.options.fileDownloader) {
        throw new Error("WeCom file downloader is not configured");
      }
      downloaded = await this.options.fileDownloader.downloadFile(
        body.file.url,
        body.file.aeskey,
      );
    } catch (cause) {
      await this.#replyFailure(frame, body.msgid, targetId, cause, mentionLabel);
      return;
    }
    await this.#executeClaimed(frame, body.msgid, sessionKey, targetId, {
      messageId: body.msgid,
      attachments: [{
        id: body.msgid,
        filename: downloaded.filename ?? `wecom-file-${body.msgid}`,
        mimeType: "application/octet-stream",
        source: { type: "buffer", data: downloaded.buffer },
      }],
    }, mentionLabel);
  }

  async handleImage(frame: WsFrame<ImageMessage>): Promise<void> {
    const body = frame.body;
    if (!body?.msgid || !body.aibotid || !body.from?.userid || !body.image?.url) {
      throw new Error("WeCom image callback is missing required fields");
    }
    if (body.chattype !== "single" && body.chattype !== "group") {
      throw new Error(`unsupported WeCom chat type: ${String(body.chattype)}`);
    }
    const sessionKey = buildSessionKey({
      aibotId: body.aibotid,
      chatType: body.chattype,
      ...(body.chatid ? { chatId: body.chatid } : {}),
      userId: body.from.userid,
    });
    if (!await this.#claim(body.msgid, sessionKey)) {
      return;
    }
    const targetId = body.chattype === "group" ? body.chatid! : body.from.userid;
    const mentionLabel = body.chattype === "group" ? resolveMentionLabel(body) : undefined;
    let downloaded: Awaited<ReturnType<WeComFileDownloader["downloadFile"]>>;
    try {
      if (!this.options.fileDownloader) {
        throw new Error("WeCom file downloader is not configured");
      }
      downloaded = await this.options.fileDownloader.downloadFile(
        body.image.url,
        body.image.aeskey,
      );
    } catch (cause) {
      await this.#replyFailure(frame, body.msgid, targetId, cause, mentionLabel);
      return;
    }
    await this.#executeClaimed(frame, body.msgid, sessionKey, targetId, {
      messageId: body.msgid,
      attachments: [{
        id: body.msgid,
        filename: downloaded.filename ?? `wecom-image-${body.msgid}`,
        mimeType: "image/*",
        source: { type: "buffer", data: downloaded.buffer },
      }],
    }, mentionLabel);
  }

  async handleVideo(frame: WsFrame<VideoMessage>): Promise<void> {
    const body = frame.body;
    if (!body?.msgid || !body.aibotid || !body.from?.userid || !body.video?.url) {
      throw new Error("WeCom video callback is missing required fields");
    }
    if (body.chattype !== "single" && body.chattype !== "group") {
      throw new Error(`unsupported WeCom chat type: ${String(body.chattype)}`);
    }
    const sessionKey = buildSessionKey({
      aibotId: body.aibotid,
      chatType: body.chattype,
      ...(body.chatid ? { chatId: body.chatid } : {}),
      userId: body.from.userid,
    });
    if (!await this.#claim(body.msgid, sessionKey)) {
      return;
    }
    const targetId = body.chattype === "group" ? body.chatid! : body.from.userid;
    const mentionLabel = body.chattype === "group" ? resolveMentionLabel(body) : undefined;
    let downloaded: Awaited<ReturnType<WeComFileDownloader["downloadFile"]>>;
    try {
      if (!this.options.fileDownloader) {
        throw new Error("WeCom file downloader is not configured");
      }
      downloaded = await this.options.fileDownloader.downloadFile(
        body.video.url,
        body.video.aeskey,
      );
    } catch (cause) {
      await this.#replyFailure(frame, body.msgid, targetId, cause, mentionLabel);
      return;
    }
    await this.#executeClaimed(frame, body.msgid, sessionKey, targetId, {
      messageId: body.msgid,
      attachments: [{
        id: body.msgid,
        filename: downloaded.filename ?? `wecom-video-${body.msgid}.mp4`,
        mimeType: "video/*",
        source: { type: "buffer", data: downloaded.buffer },
      }],
    }, mentionLabel);
  }

  async handleVoice(frame: WsFrame<VoiceMessage>): Promise<void> {
    const body = frame.body;
    if (!body?.msgid || !body.aibotid || !body.from?.userid || !body.voice?.content) {
      throw new Error("WeCom voice callback is missing required fields");
    }
    if (body.chattype !== "single" && body.chattype !== "group") {
      throw new Error(`unsupported WeCom chat type: ${String(body.chattype)}`);
    }
    const sessionKey = buildSessionKey({
      aibotId: body.aibotid,
      chatType: body.chattype,
      ...(body.chatid ? { chatId: body.chatid } : {}),
      userId: body.from.userid,
    });
    if (!await this.#claim(body.msgid, sessionKey)) {
      return;
    }
    const targetId = body.chattype === "group" ? body.chatid! : body.from.userid;
    const mentionLabel = body.chattype === "group" ? resolveMentionLabel(body) : undefined;
    await this.#executeClaimed(frame, body.msgid, sessionKey, targetId, {
      messageId: body.msgid,
      text: `语音转文字：${body.voice.content}`,
      attachments: [],
    }, mentionLabel);
  }

  async handleMixed(frame: WsFrame<MixedMessage>): Promise<void> {
    const body = frame.body;
    if (!body?.msgid || !body.aibotid || !body.from?.userid || !Array.isArray(body.mixed?.msg_item)) {
      throw new Error("WeCom mixed callback is missing required fields");
    }
    if (body.chattype !== "single" && body.chattype !== "group") {
      throw new Error(`unsupported WeCom chat type: ${String(body.chattype)}`);
    }
    const sessionKey = buildSessionKey({
      aibotId: body.aibotid,
      chatType: body.chattype,
      ...(body.chatid ? { chatId: body.chatid } : {}),
      userId: body.from.userid,
    });
    if (!await this.#claim(body.msgid, sessionKey)) {
      return;
    }
    const targetId = body.chattype === "group" ? body.chatid! : body.from.userid;
    const mentionLabel = body.chattype === "group" ? resolveMentionLabel(body) : undefined;
    const textParts: string[] = [];
    const attachments: AgentAttachment[] = [];
    try {
      for (const [index, item] of body.mixed.msg_item.entries()) {
        if (item.msgtype === "text" && item.text?.content) {
          textParts.push(item.text.content);
          continue;
        }
        if (item.msgtype === "image" && item.image?.url) {
          if (!this.options.fileDownloader) {
            throw new Error("WeCom file downloader is not configured");
          }
          const downloaded = await this.options.fileDownloader.downloadFile(
            item.image.url,
            item.image.aeskey,
          );
          attachments.push({
            id: `${body.msgid}-${index}`,
            filename: downloaded.filename ?? `wecom-mixed-image-${body.msgid}-${index}`,
            mimeType: "image/*",
            source: { type: "buffer", data: downloaded.buffer },
          });
        }
      }
    } catch (cause) {
      await this.#replyFailure(frame, body.msgid, targetId, cause, mentionLabel);
      return;
    }
    if (textParts.length === 0 && attachments.length === 0) {
      await this.#replyFailure(frame, body.msgid, targetId, new Error("WeCom mixed message has no supported content"), mentionLabel);
      return;
    }
    await this.#executeClaimed(frame, body.msgid, sessionKey, targetId, {
      messageId: body.msgid,
      ...(textParts.length > 0 ? { text: textParts.join("\n\n") } : {}),
      attachments,
    }, mentionLabel);
  }

  async #claim(messageId: string, sessionKey: string): Promise<boolean> {
    const claimed = await this.options.processedMessages.claim(messageId, sessionKey);
    logBridgeEvent(claimed ? "message.claimed" : "message.duplicate", { messageId, sessionKey });
    return claimed;
  }

  async #executeClaimed(
    frame: WsFrameHeaders,
    messageId: string,
    sessionKey: string,
    targetId: string,
    input: AgentInput,
    mentionLabel: string | undefined,
  ): Promise<void> {
    await this.options.scheduler.run(sessionKey, async () => {
      let replySent = false;
      let runtimeSessionReady = false;
      try {
        logBridgeEvent("agent.ensure.start", {
          messageId,
          sessionKey,
          runtimeType: this.options.runtime.type,
          attachmentCount: input.attachments.length,
          hasText: Boolean(input.text),
        });
        const session = await this.options.ensureSession.ensureDetailed(
          sessionKey,
          this.options.runtime.type,
          { title: buildAgentSessionTitle(sessionKey, targetId) },
        );
        logBridgeEvent("agent.ensure.ready", {
          messageId,
          sessionKey,
          runtimeType: session.ref.runtimeType,
          runtimeSessionId: session.ref.sessionId,
          recovered: Boolean(session.recovery),
        });
        if (session.recovery) {
          logBridgeEvent("agent.session.recovered", {
            messageId,
            sessionKey,
            previousRuntimeSessionId: session.recovery.previousRuntimeSessionId,
            newRuntimeSessionId: session.recovery.newRuntimeSessionId,
          });
          await this.#sendAnswer(targetId, formatSessionRecoveryNotice(session.recovery), mentionLabel, frame);
        }
        const ref = session.ref;
        runtimeSessionReady = true;
        let answer: string | undefined;
        const artifacts: AgentArtifactData[] = [];
        logBridgeEvent("agent.run.start", {
          messageId,
          sessionKey,
          runtimeSessionId: ref.sessionId,
        });
        for await (const event of this.options.runtime.run(ref, input)) {
          if (event.type === "message_completed") {
            answer = event.text;
            logBridgeEvent("agent.message.completed", {
              messageId,
              sessionKey,
              runtimeSessionId: ref.sessionId,
              textLength: event.text.length,
            });
          } else if (event.type === "artifact_created") {
            logBridgeEvent("agent.artifact.created", {
              messageId,
              sessionKey,
              runtimeSessionId: ref.sessionId,
              artifactId: event.artifactId,
              filename: event.filename,
            });
            artifacts.push(await this.options.runtime.downloadArtifact(ref, event.artifactId));
          } else if (event.type === "error") {
            throw new Error(`${event.code}: ${event.message}`);
          }
        }
        if (answer === undefined) {
          throw new Error("agent completed without a text response");
        }
        if (artifacts.length > 0 && !this.options.artifactResponder) {
          throw new Error("WeCom artifact responder is not configured");
        }
        await this.#sendAnswer(targetId, answer, mentionLabel);
        replySent = true;
        logBridgeEvent("wecom.reply.sent", {
          messageId,
          sessionKey,
          targetId,
          textLength: answer.length,
          artifactCount: artifacts.length,
        });
        for (const artifact of artifacts) {
          await this.options.artifactResponder!.sendFile(targetId, artifact);
          logBridgeEvent("wecom.file.sent", {
            messageId,
            sessionKey,
            targetId,
            filename: artifact.filename,
            size: artifact.data.length,
          });
        }
        await this.options.processedMessages.markCompleted(messageId);
        logBridgeEvent("message.completed", { messageId, sessionKey });
      } catch (cause) {
        if (runtimeSessionReady) {
          await this.options.ensureSession.markRuntimeFailure(sessionKey, cause);
        }
        logBridgeEvent("message.failed", {
          messageId,
          sessionKey,
          error: safeErrorDetail(cause),
        });
        if (!replySent) {
          await this.#replyFailure(frame, messageId, targetId, cause, mentionLabel);
        } else {
          await this.options.processedMessages.markFailed(messageId, safeErrorDetail(cause));
        }
      }
    });
  }

  async #replyFailure(
    frame: WsFrameHeaders,
    messageId: string,
    targetId: string,
    cause: unknown,
    mentionLabel?: string,
  ): Promise<void> {
    try {
      await this.#sendAnswer(targetId, formatBridgeError(cause), mentionLabel, frame);
      logBridgeEvent("wecom.failure_reply.sent", {
        messageId,
        targetId,
        error: safeErrorDetail(cause),
      });
    } finally {
      await this.options.processedMessages.markFailed(messageId, safeErrorDetail(cause));
    }
  }

  async #sendAnswer(
    targetId: string,
    content: string,
    mentionLabel?: string,
    fallbackFrame?: WsFrameHeaders,
  ): Promise<void> {
    const outgoingContent = mentionLabel ? formatMentionedAnswer(mentionLabel, content) : content;
    if (targetId) {
      await this.options.responder.sendText(targetId, outgoingContent);
      return;
    }
    if (fallbackFrame) {
      await this.options.responder.replyText(fallbackFrame, outgoingContent);
      return;
    }
    throw new Error("No WeCom reply target is available");
  }
}

function formatMentionedAnswer(label: string, content: string): string {
  return `@${label} ${content}`;
}

function buildAgentSessionTitle(sessionKey: string, targetId: string): string {
  const createdAt = formatCompactTimestamp(new Date());
  const groupMatch = /^wecom:[^:]+:group:(.+)$/.exec(sessionKey);
  if (groupMatch) {
    return compactTitle(["群聊", targetId || groupMatch[1] || "未知群聊", createdAt]);
  }

  const singleMatch = /^wecom:[^:]+:single:user:(.+)$/.exec(sessionKey);
  if (singleMatch) {
    return compactTitle(["单聊", singleMatch[1] || targetId || "未知用户", createdAt]);
  }

  return compactTitle(["会话", targetId || sessionKey, createdAt]);
}

function compactTitle(parts: readonly string[]): string {
  return parts.map((part) => sanitizeTitlePart(part)).filter(Boolean).join("-");
}

function sanitizeTitlePart(part: string): string {
  return part
    .replace(/[\r\n\t]/g, " ")
    .replace(/[\\/:*?"<>|]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 48);
}

function formatCompactTimestamp(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    "-",
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join("");
}

function formatSessionRecoveryNotice(recovery: {
  previousRuntimeSessionId: string;
  newRuntimeSessionId: string;
}): string {
  return [
    "检测到桥接服务里已有会话记录，但对应的后端 Agent 已不存在。",
    "已自动创建新的 Agent 会话，本条为连接恢复说明，请管理员验证后端连接状态。",
    `旧 Agent：${recovery.previousRuntimeSessionId}`,
    `新 Agent：${recovery.newRuntimeSessionId}`,
    "接下来会继续执行本次消息。"
  ].join("\n");
}

function resolveMentionLabel(body: unknown): string | undefined {
  observeGroupSenderFields(body);
  const bodyRecord = asRecord(body);
  const from = asRecord(bodyRecord.from);
  const label = firstString(from, [
    "nickname",
    "name",
    "display_name",
    "displayName",
    "alias",
    "remark",
    "remark_name",
    "user_name",
    "username",
  ])
    ?? firstString(bodyRecord, [
      "sender_name",
      "senderName",
      "from_name",
      "fromName",
      "nickname",
      "name",
      "user_name",
      "username",
    ])
    ?? firstString(from, ["userid"]);
  return label?.trim() || undefined;
}

function observeGroupSenderFields(body: unknown): void {
  const bodyRecord = asRecord(body);
  if (bodyRecord.chattype !== "group") {
    return;
  }
  const from = asRecord(bodyRecord.from);
  const candidates = {
    from: pickStringFields(from, [
      "userid",
      "nickname",
      "name",
      "display_name",
      "displayName",
      "alias",
      "remark",
      "remark_name",
      "user_name",
      "username",
    ]),
    body: pickStringFields(bodyRecord, [
      "sender_name",
      "senderName",
      "from_name",
      "fromName",
      "nickname",
      "name",
      "user_name",
      "username",
    ]),
  };
  console.info(
    `[wecom] group sender observation msgid=${String(bodyRecord.msgid ?? "")} keys=${Object.keys(bodyRecord).join(",")} candidates=${JSON.stringify(candidates)}`,
  );
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

function firstString(record: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) {
      return value;
    }
  }
  return undefined;
}

function pickStringFields(record: Record<string, unknown>, keys: readonly string[]): Record<string, string> {
  return Object.fromEntries(
    keys.flatMap((key) => {
      const value = record[key];
      return typeof value === "string" ? [[key, value]] : [];
    }),
  );
}

function logBridgeEvent(event: string, fields: Record<string, unknown>): void {
  console.info(JSON.stringify({
    ts: new Date().toISOString(),
    component: "wecom2agent",
    event,
    ...fields,
  }));
}

function formatBridgeError(cause: unknown): string {
  const code = cause instanceof AgentSessionBindingError
    ? cause.code
    : "AGENT_REQUEST_FAILED";
  return [
    "Agent 会话暂时不可用，请联系管理员。",
    `错误代码：${code}`,
    `错误信息：${safeErrorDetail(cause)}`,
  ].join("\n");
}

function safeErrorDetail(cause: unknown): string {
  const raw = cause instanceof Error ? cause.message : String(cause);
  return raw
    .replace(/https?:\/\/\S+/gi, "[URL已隐藏]")
    .replace(/(secret|token|api[_-]?key)\s*[:=]\s*\S+/gi, "$1=[已隐藏]")
    .slice(0, 500);
}
