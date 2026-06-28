# WeCom2Agent 桥接服务设计与操作手册

本文档描述企业微信智能机器人到 Agent Runtime 的 HTTP/SDK 桥接服务。当前第一版 Agent Runtime 适配器为 OpenHands App Server。

## 1. 目标与边界

桥接服务负责把企业微信智能机器人收到的消息转换为 Agent 输入，并把 Agent 的最终回复回转到企业微信。

当前范围：

- 支持企业微信智能机器人单聊和群聊。
- 单聊按 `userid` 维护独立 Agent 会话。
- 群聊按 `chatid` 维护共享 Agent 会话，不再区分群内用户。
- 同一会话内消息 FIFO 串行处理，不同会话并发处理。
- 会话绑定、消息幂等状态入 SQLite。
- OpenHands 会话缺失时自动重建，并向企微发送管理员验证提示。
- OpenHands 会话进入错误态时标记桥接会话为 `ERROR`，并向企微返回明确错误。

当前不做：

- 审批流。
- 复杂权限体系。
- 数据库外部化/多实例一致性。
- 由桥接侧强制解析 Agent 语义来决定文件回发。文件回发仍靠提示词约束模型输出 marker。

## 2. 总体架构

```mermaid
flowchart LR
  WeCom["企业微信智能机器人"] --> SDK["@wecom/aibot-node-sdk"]
  SDK --> Handler["WeCom 消息处理器"]
  Handler --> Queue["SessionScheduler 同会话队列"]
  Queue --> Session["EnsureAgentSessionService"]
  Session --> DB["SQLite: session_bindings / processed_messages"]
  Session --> Runtime["AgentRuntime 抽象接口"]
  Runtime --> OpenHands["OpenHandsRuntime 适配器"]
  OpenHands --> OHApp["OpenHands App Server"]
  OHApp --> OHAgent["OpenHands Agent Server / Sandbox"]
  Handler --> Reply["企微主动回复 / 文件回传"]
  Reply --> WeCom
```

核心分层：

- `src/wecom/*`：企业微信消息归一化、附件下载、文本/文件回复。
- `src/core/session/*`：会话 key、队列、会话绑定和恢复策略。
- `src/core/message/*`：消息幂等，防止重复回调重复执行。
- `src/agents/*`：Agent Runtime 抽象接口。
- `src/agents/openhands/*`：OpenHands App Server HTTP 适配器。
- `src/infrastructure/sqlite/*`：SQLite 持久化实现。

## 3. 会话设计

会话 key 规则：

- 单聊：`wecom:{aibotid}:single:user:{userid}`
- 群聊：`wecom:{aibotid}:group:{chatid}`

OpenHands 会话标题规则：

- 单聊：`单聊-{用户id}-{YYYYMMDD-HHmmss}`
- 群聊：`群聊-{群id}-{YYYYMMDD-HHmmss}`

会话状态表 `session_bindings`：

- `CREATING`：桥接已占位，正在创建后端 Agent。
- `ACTIVE`：桥接认为后端 Agent 可用。
- `LOST`：后端 Agent 不存在，可自动重建。
- `ERROR`：后端 Agent 存在但不可用，或运行中失败。需要管理员关注。
- `CLOSED`：预留状态。

策略：

- 无绑定：创建 OpenHands conversation，成功后写 `ACTIVE`。
- 有 `ACTIVE`：先检查 OpenHands conversation 状态；可用则复用。
- 有 `ACTIVE` 但 OpenHands 返回不存在/MISSING：标记并重建，发送恢复说明。
- 有 `ACTIVE` 但 OpenHands 返回 ERROR/stuck：标记 `ERROR`，本次向企微返回错误，不盲目继续。
- 有 `ERROR`：不自动重建，返回错误提示管理员处理。
- 有 `LOST`：自动重建，发送恢复说明。

## 4. 消息与附件

当前输入支持：

- 文本：转为 Agent 文本输入。
- 图片：下载后上传到 OpenHands workspace。
- 文件：下载后上传到 OpenHands workspace。
- 视频：下载后上传到 OpenHands workspace。
- 语音：使用企微提供的转文字内容，作为文本输入。
- mixed：支持其中的文本和图片项。

上传到 OpenHands 的文件路径：

```text
/workspace/wecom_uploads/{messageId}/{原文件名_短随机数.扩展名}
```

文件名策略：

- 保留原始可读文件名。
- 替换路径非法字符。
- 追加 6 位 hex 短随机数避免重名。

## 5. Agent 文件回传协议

桥接服务不主动猜测 Agent 想发哪些文件。当前协议靠提示词要求 OpenHands 最终回复包含 marker：

```text
[[wecom_file:/absolute/path/to/file]]
```

例如：

```text
处理好了。
[[wecom_file:/workspace/output/result.xlsx]]
```

桥接服务会：

1. 从最终回复中提取 `[[wecom_file:...]]`。
2. 去 OpenHands Agent Server 下载对应文件。
3. 通过企微 `uploadMedia` / `sendMediaMessage` 回传文件。
4. 对用户文本回复时移除 marker。

提示词注入位置：

- 当前是在创建 OpenHands 会话时通过 `system_message_suffix` 注入一次。
- 同一会话后续消息不会重复注入。
- 如果旧会话在该提示词上线前创建，需要重建会话才会获得该规则。

## 6. OpenHands 异常处理

OpenHands 可能出现 `start-task READY`，但随后 sandbox 变 `ERROR` 的情况。桥接服务现在在以下节点检查：

- 创建会话 READY 后，立即查询 app-conversation 状态。
- 运行前，确认 conversation 可用。
- `send-message` 返回后，检查 `sandbox_status`。
- 等待 Agent 回复期间，每轮轮询前检查 conversation 状态。

如果发现：

- `sandbox_status=ERROR`
- `execution_status=error`
- `execution_status=stuck`

则抛出 `OPENHANDS_SESSION_ERROR`，企微收到错误提示，桥接 DB 中对应会话标记为 `ERROR`。

## 7. 配置

复制 `.env.example` 为 `.env`：

```env
WECOM_BOT_ID=
WECOM_BOT_SECRET=
OPENHANDS_BASE_URL=http://localhost:4000
DATABASE_PATH=data/bridge.sqlite
```

说明：

- `WECOM_BOT_ID`：企微智能机器人 ID。
- `WECOM_BOT_SECRET`：企微智能机器人 Secret。
- `OPENHANDS_BASE_URL`：OpenHands App Server 地址。
- `DATABASE_PATH`：SQLite 文件路径。

`.env` 已加入 `.gitignore`，不要提交真实密钥。

## 8. 启动

安装依赖：

```powershell
npm install
```

构建：

```powershell
npm run build
```

启动：

```powershell
node --env-file=.env dist/main.js
```

或：

```powershell
npm start
```

认证成功后日志会出现：

```text
[wecom] authenticated
```

## 9. 常用验证

单元测试：

```powershell
npm test
```

类型检查：

```powershell
npm run typecheck
```

构建：

```powershell
npm run build
```

真实 OpenHands 集成测试默认跳过。如要跑：

```powershell
$env:OPENHANDS_TEST_CONVERSATION_ID="<conversation-id>"
npm test -- --run tests/integration/openhands-live.test.ts
```

真实企微 E2E 验收建议：

1. 单聊发送 `SINGLE_OK`，确认企微收到 Agent 回复。
2. 单聊发送图片/普通文件/视频，确认文件保存到 OpenHands workspace。
3. 单聊要求 Agent 回传一个已存在文件，确认最终回复中出现 marker 并收到企微文件。
4. 群聊 @ 机器人发送文本，确认群会话复用同一个 Agent。
5. 停掉/删除某个 OpenHands Agent Server 后再发消息，确认桥接返回错误或恢复说明符合预期。

## 10. 日志与排障

桥接服务输出结构化日志，示例：

```json
{"ts":"2026-06-25T08:00:00.000Z","component":"wecom2agent","event":"agent.ensure.ready","messageId":"...","sessionKey":"...","runtimeSessionId":"...","recovered":false}
```

常见事件：

- `message.claimed`：消息幂等认领成功。
- `message.duplicate`：重复消息，已跳过。
- `agent.ensure.start`：开始准备后端 Agent 会话。
- `agent.ensure.ready`：后端 Agent 会话可用。
- `agent.session.recovered`：后端 Agent 缺失后已重建。
- `agent.run.start`：开始发送给 Agent。
- `agent.message.completed`：Agent 产生最终文本。
- `agent.artifact.created`：Agent 回复中包含文件 marker。
- `wecom.reply.sent`：文本回复已发到企微。
- `wecom.file.sent`：文件已发到企微。
- `message.completed`：消息处理完成。
- `message.failed`：消息处理失败。
- `wecom.failure_reply.sent`：错误提示已发给企微。

OpenHands 排障常用 HTTP：

```powershell
Invoke-RestMethod http://localhost:4000/api/v1/app-conversations/search?limit=20
Invoke-RestMethod "http://localhost:4000/api/v1/app-conversations?ids=<conversation-id>"
Invoke-RestMethod "http://localhost:4000/api/v1/conversation/<conversation-id>/events/search?sort_order=TIMESTAMP_DESC&limit=20"
```

Docker 排障：

```powershell
docker ps -a
docker logs --tail 300 openhands-app-
docker logs --tail 300 <oh-agent-server-container>
```

如果 OpenHands conversation 显示 `sandbox_status=ERROR`，桥接会把会话标记为 `ERROR`。管理员可以：

1. 在 OpenHands 页面确认错误原因。
2. 删除坏的 agent core。
3. 视情况手动清理或更新 SQLite 中对应 binding。
4. 或后续开发管理命令来重置会话。

## 11. 部署注意事项

- 当前 SQLite 适合单进程部署；多进程/多实例需要迁移到外部数据库并加分布式锁。
- 当前不限制全局 Agent 并发；实际并发上限由 OpenHands/Docker/LLM 侧决定。
- 同一 sessionKey 内严格串行，避免一个群/一个用户的多条消息并发打乱上下文。
- `.env`、数据库文件、日志文件不要提交到 Git。
- OpenHands 的 Agent Server 镜像如果变更，需要确认文件上传/下载 API 仍兼容。

## 12. 后续建议

- 增加管理命令：重置某个 sessionKey、查询绑定状态、强制重建 Agent。
- 增加真实企微回调的自动化集成测试 fixture。
- 增加 OpenHands 健康检查后台巡检，把坏会话提前标记。
- 如需多实例部署，迁移 SQLite 到 PostgreSQL/MySQL，并引入会话级分布式队列。
