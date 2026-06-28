import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

import { WSClient } from "@wecom/aibot-node-sdk";

import { OpenHandsRuntime } from "./agents/openhands/openhands-runtime.js";
import { loadConfig } from "./config.js";
import { EnsureAgentSessionService } from "./core/session/ensure-agent-session.js";
import { SessionScheduler } from "./core/session/session-scheduler.js";
import { SqliteProcessedMessageRepository } from "./infrastructure/sqlite/sqlite-processed-message-repository.js";
import { SqliteSessionBindingRepository } from "./infrastructure/sqlite/sqlite-session-binding-repository.js";
import { WeComBotGateway } from "./wecom/wecom-bot-gateway.js";
import { SdkWeComArtifactResponder } from "./wecom/wecom-artifact-responder.js";
import { WeComTextMessageHandler } from "./wecom/wecom-text-message-handler.js";
import { SdkWeComTextResponder } from "./wecom/wecom-text-responder.js";

const config = loadConfig();
mkdirSync(dirname(config.databasePath), { recursive: true });

const bindings = new SqliteSessionBindingRepository(config.databasePath);
const processedMessages = new SqliteProcessedMessageRepository(config.databasePath);
const runtime = new OpenHandsRuntime({ baseUrl: config.openHandsBaseUrl });
const ensureSession = new EnsureAgentSessionService(bindings, (runtimeType) => {
  if (runtimeType !== runtime.type) {
    throw new Error(`runtime not configured: ${runtimeType}`);
  }
  return runtime;
});

const sdkClient = new WSClient({
  botId: config.wecomBotId,
  secret: config.wecomBotSecret,
  maxReconnectAttempts: -1,
  logger: {
    debug: () => undefined,
    info: (message) => console.info(`[wecom] ${message}`),
    warn: (message) => console.warn(`[wecom] ${message}`),
    error: (message) => console.error(`[wecom] ${message}`),
  },
});
const handler = new WeComTextMessageHandler({
  runtime,
  ensureSession,
  processedMessages,
  scheduler: new SessionScheduler(),
  responder: new SdkWeComTextResponder(sdkClient),
  fileDownloader: sdkClient,
  artifactResponder: new SdkWeComArtifactResponder(sdkClient),
});
const gateway = new WeComBotGateway(
  sdkClient,
  handler,
  (error) => console.error("[bridge] failed to handle WeCom message", safeLogError(error)),
);

sdkClient.on("authenticated", () => console.info("[wecom] authenticated"));
gateway.start();

function shutdown(): void {
  gateway.stop();
  processedMessages.close();
  bindings.close();
}

process.once("SIGINT", () => {
  shutdown();
  process.exit(0);
});
process.once("SIGTERM", () => {
  shutdown();
  process.exit(0);
});

function safeLogError(error: unknown): string {
  return (error instanceof Error ? error.message : String(error))
    .replace(/https?:\/\/\S+/gi, "[URL hidden]")
    .replace(/(secret|token|api[_-]?key)\s*[:=]\s*\S+/gi, "$1=[hidden]")
    .slice(0, 1_000);
}
