# 企业微信单 Bot、多会话、多 Agent Core 桥接验证：交接文档

更新时间：2026-06-24

## 1. 背景与最终目标

目标是开发一个通用桥接程序，不强绑定 OpenHands：

```text
一个企业微信智能机器人 Bot
            ↓ 单条 WebSocket 长连接
        Bridge / Router
            ↓
一个或多个 Agent Runtime / Agent Server
            ↓
多个相互隔离、可并发执行的 Agent 会话
```

第一阶段只做最小验证：

- 一个企微智能机器人。
- 一个 Bridge 进程。
- 一个 Agent Server。
- 同一个群聊内的所有成员共享一个 Agent 会话。
- 不同群聊分别对应不同 Agent 会话。
- 用户与机器人单聊时，按用户创建独立 Agent 会话。
- 不同群聊和单聊会话允许并发运行，回复不能串话。
- 同一会话内的消息按顺序处理。

OpenHands 只是第一个可用于验证的 Agent Core，不是最终架构的硬依赖。Bridge 应通过 Adapter 接入任意 Agent Core。

## 2. 已确认的企微能力

### 2.1 使用的产品必须是“智能机器人 API 模式”

不要与旧的“群机器人 Webhook/消息推送机器人”混淆。旧式群机器人主要用于向群里推消息，不满足这里需要的单聊、入站消息、会话识别和 Agent 路由能力。

本方案使用企业微信“智能机器人”并选择 API 模式。API 模式目前支持：

- 设置接收消息 URL。
- WebSocket 长连接。

第一阶段建议使用 WebSocket 长连接，因为它无需公网回调地址，支持实时回调、主动流式更新和主动推送。

### 2.2 单个 Bot 可以服务群聊和单聊

企微长连接消息回调包含：

- `body.msgid`：回调唯一标识，用于幂等去重。
- `body.aibotid`：机器人 BotID。
- `body.chattype`：`single` 或 `group`。
- `body.chatid`：群聊 ID，仅群聊返回。
- `body.from.userid`：发送者标识。
- `headers.req_id`：本次回调与回复的关联 ID。

群聊中通常由用户 `@机器人` 触发回调；单聊中用户直接给机器人发消息。

相关官方文档：

- 总入口：https://developer.work.weixin.qq.com/document/path/90556
- 智能机器人接收消息：https://developer.work.weixin.qq.com/document/path/100719
- 智能机器人接收事件：https://developer.work.weixin.qq.com/document/path/101027
- 智能机器人长连接：https://developer.work.weixin.qq.com/document/path/101463

### 2.3 一个有效 WebSocket 不代表串行处理

每个智能机器人同一时刻只能保持一条有效 WebSocket 长连接；同一 Bot 建立新连接后，新连接会踢掉旧连接。

这只是传输通道限制，不是业务并发限制。单条 WebSocket 可以复用承载多个群聊、多个用户和多个 Agent 会话的消息。Bridge 可以并发处理不同会话，再通过同一条 WebSocket 回传各自回复。

推荐模型：

```text
唯一企微 WebSocket
 ├─ 群 A / 所有成员 → Agent 会话 1 ─┐
 ├─ 群 B / 所有成员 → Agent 会话 2 ─┼→ 同一 WebSocket 回传
 └─ 单聊 / 用户 A   → Agent 会话 3 ─┘
```

### 2.4 回复相关约束

- 长连接回复必须透传原消息回调的 `req_id`。
- 流式回复使用独立的 `stream.id`；同一次回复的所有刷新使用相同 `req_id + stream.id`。
- 流式消息需要在规定时间内以 `finish=true` 完成。
- 官方当前说明：收到回调后 24 小时内可向该会话回复。
- 回复和主动推送合计，对单个会话限制为 30 条/分钟、1000 条/小时。
- `msgid` 必须用于排重，因为网络问题可能导致重复回调。

## 3. 最终确定的会话划分规则

最终规则调整为“群聊按群共享会话，单聊按用户拆分会话”。群聊发送者 `userid` 仍保留在消息元数据中，用于审计、显示和权限判断，但不参与群聊 session key。

建议 session key：

```text
群聊：
wecom:{aibotid}:group:{chatid}

单聊成员：
wecom:{aibotid}:single:user:{userid}
```

如果以后支持多个企业主体，应把企业标识加入 key：

```text
wecom:{corpid}:{aibotid}:group:{chatid}
wecom:{corpid}:{aibotid}:single:user:{userid}
```

内部机器人回调可能不返回 `corpid`；单企业 MVP 可使用配置中的企业 ID，或者直接省略。`userid` 即使是企微返回的加密 ID，也可以先作为稳定不透明标识用于路由，无需为了会话隔离而解密。

预期映射：

```text
bot1:group:group1  → Agent Conversation 1
bot1:group:group2  → Agent Conversation 2
bot1:single:user:A → Agent Conversation 3
```

因此，同一群聊中的用户 A、B、C 共享上下文；同一个用户 A 在群聊和单聊中仍拥有不同上下文。

群聊消息进入同一 Agent conversation，并按到达顺序执行。回复仍通过每条原消息的 `req_id` 返回，必要时在回复中标识提问成员。

## 4. Bridge 的推荐架构

### 4.1 MVP 架构

```text
企业微信 Bot
    ↓ WebSocket
Python Bridge
    ├─ 企微 SDK Client
    ├─ Message Normalizer
    ├─ msgid 幂等表
    ├─ Session Router
    ├─ session_key → agent_session 映射
    ├─ 每 session_key 一个 asyncio.Lock
    └─ Agent Core Adapter
             ↓ HTTP / WebSocket / SSE
        一个 Agent Server
             ├─ Conversation 1
             ├─ Conversation 2
             ├─ Conversation 3
             └─ Conversation 4
```

MVP 使用 SQLite + 内存锁即可，不要一开始引入 Redis、Kafka 或 Kubernetes。

### 4.2 建议的数据表

`session_bindings`：

```text
session_key            PRIMARY KEY
agent_core_type
agent_server_id
agent_server_url
agent_session_id
created_at
updated_at
```

`processed_messages`：

```text
msgid                  PRIMARY KEY
session_key
req_id
status
created_at
```

`pending_replies`（可选，MVP 后半段再加）：

```text
msgid
req_id
stream_id
session_key
agent_session_id
reply_status
```

### 4.3 入站处理流程

```text
1. 收到企微回调
2. SDK 完成认证和协议解析
3. 使用 msgid 幂等检查
4. 根据 chattype/chatid/userid 生成 session_key
5. 查找或创建 Agent 会话
6. 获取该 session_key 的锁/队列
7. 向 Agent Core 投递消息
8. 监听 Agent 流式事件
9. 使用原 req_id 和独立 stream_id 回复企微
10. finish=true 并记录完成状态
```

并发规则：

- 不同 `session_key`：并发运行。
- 相同 `session_key`：第一版严格 FIFO。
- WebSocket 写操作：通过统一发送器完成，防止帧级并发写问题；这不会阻止 Agent 并发生成。

## 5. Agent Core 抽象

Bridge 不应直接依赖 OpenHands 事件模型。定义统一 Adapter：

```python
class AgentRuntime:
    async def create_session(self, config) -> str: ...
    async def get_session(self, session_id): ...
    async def send(self, session_id, message): ...
    async def stream(self, session_id): ...
    async def status(self, session_id): ...
    async def cancel(self, session_id): ...
    async def resume(self, session_id): ...
    async def close(self, session_id): ...
```

统一输出事件：

```text
text_delta
message_completed
status_changed
approval_required
error
```

Agent Core 能力声明：

```python
class RuntimeCapabilities:
    concurrent_sessions: bool
    persistent_sessions: bool
    streaming: bool
    cancellation: bool
    resumable: bool
```

根据 Core 能力调度：

- 原生支持多会话并发：一个 Core Server 共享承载多个 session。
- 单进程只支持一个会话：Runtime Manager 为每个会话启动独立进程/容器，或使用进程池并保持 session affinity。
- 无状态 Core：Bridge 从数据库读取历史，把历史和新消息一起传入 Core。

所以“单 Bot → 多 Agent 会话”不要求所有 Agent Core 内部架构一致；并发和隔离可以由 Core 本身提供，也可以由外部 Runtime Manager 补齐。

## 6. OpenHands 作为第一个验证 Core 时的结论

### 6.1 独立 Agent Server

独立启动 `openhands-agent-server` 时，一个 Agent Server 进程可以管理多个 conversation。不同 conversation 拥有独立的 Agent/Conversation 状态和事件流，并可并发执行；不是整个 Server 一次只处理一个会话。

同一个 conversation 同时重复启动 run 通常会返回 `409 already running`，因此 Bridge 仍需保证单会话 FIFO。

官方资料：

- OpenHands Software Agent SDK：https://github.com/OpenHands/software-agent-sdk
- Agent Server 概述：https://docs.openhands.dev/sdk/arch/agent-server
- 创建 conversation：https://docs.openhands.dev/sdk/guides/agent-server/api-reference/conversations/start-conversation
- 发送消息：https://docs.openhands.dev/sdk/guides/agent-server/api-reference/events/send-message
- 运行 conversation：https://docs.openhands.dev/sdk/guides/agent-server/api-reference/conversations/run-conversation

主要 API：

```text
POST /api/conversations
GET  /api/conversations/{conversation_id}
POST /api/conversations/{conversation_id}/events
POST /api/conversations/{conversation_id}/run
GET  /api/conversations/{conversation_id}/events/search
```

### 6.2 完整 OpenHands Web 应用

完整 OpenHands App Server 与独立 Agent Server 不同。当前仓库默认：

```text
sandbox_grouping_strategy = NO_GROUPING
```

默认效果接近“每个新会话创建独立 sandbox，每个 sandbox 内启动一个 Agent Server”。这是完整产品为了隔离采用的默认资源模型，不是 Agent Server 本身只能处理一个 conversation。

OpenHands 也支持 sandbox grouping，让多个 conversation 复用一个 sandbox/Agent Server，并通过 `max_num_conversations_per_sandbox` 限制数量。

当前代码位置：

- `openhands/app_server/settings/settings_models.py`
- `openhands/app_server/app_conversation/live_status_app_conversation_service.py`

本 POC 建议直接使用独立 Agent Server，不经过完整 OpenHands Web App 的 sandbox 编排层。

### 6.3 连接已有 conversation

Bridge 可以：

- 通过 REST 查询并继续向已有 conversation 发送消息。
- 使用 Python SDK 的 `RemoteConversation`，传入 Agent Server 地址与已有 `conversation_id`。
- 通过 WebSocket/callback 获取实时事件。

持久化恢复要求：

- 固定 conversation UUID。
- conversation persistence 目录持久化。
- workspace/repository 持久化。
- 客户端使用 `delete_on_close=False`。
- Bridge 保存 `agent_server_id + conversation_id`。

官方持久化说明：https://docs.openhands.dev/sdk/guides/convo-persistence

### 6.4 跨 Agent Server 迁移边界

仅把同一个 `conversation_id` 发给另一个空 Agent Server，不会自动迁移原上下文；如果目标 Server 找不到该 ID，可能创建一个同 ID 的空会话。

跨 Server 恢复需要迁移或共享：

- conversation persistence 数据。
- workspace/repository。
- Agent 配置与 secrets。
- 必要运行环境。

同一 conversation 不应同时由两个 Agent Server 运行。

## 7. 企微 SDK 选择

现成 SDK：

- Python：https://github.com/WecomTeam/wecom-aibot-python-sdk
- Node.js：https://github.com/WecomTeam/aibot-node-sdk

Python SDK 支持 asyncio、WebSocket 认证、心跳、断线重连、消息分发、流式回复、同 `req_id` 串行发送和媒体解密，适合与 Python Agent Runtime/HTTP 客户端放在同一 POC 中。

Node SDK 当前生态和示例可能更丰富。如果 Python SDK 在实际联调中出现协议兼容问题，可快速换成 Node Gateway，Agent Adapter 仍通过 HTTP/SSE 与 Python 服务通信。

## 8. 最小验证应从哪些角度进行

### 8.1 先用 Mock Agent 验证 Bridge

先实现一个确定性 Mock Agent Server：

- `create_session` 返回 UUID。
- `send` 等待指定时间后流式返回包含 session ID 和输入内容的结果。
- 支持同时运行多个 session。

目的：先证明企微识别、路由、并发和回复关联正确，避免把 Agent Core 的问题误认为企微问题。

### 8.2 再接 OpenHands 验证真实多会话

在同一个 OpenHands Agent Server 创建三个 conversation（群 A、群 B、单聊用户 A），同时投递任务并记录：

- 接收时间。
- Agent run 开始时间。
- 第一段输出时间。
- 完成时间。
- conversation ID。
- 企微 req_id/stream_id。

确认三个 conversation 的运行时间区间发生重叠，即真正并发，而不是排队串行。

### 8.3 会话隔离验收

分别发送：

```text
群 A 用户 A：记住本群代号是 GROUP-A
群 A 用户 B：本群代号是什么
群 B 用户 A：记住本群代号是 GROUP-B
单聊用户 A：记住我的代号是 PRIVATE-A
```

随后分别询问“我的代号是什么”。期望：

```text
群 A 用户 B → GROUP-A（证明同群共享上下文）
群 B 用户 A → GROUP-B（证明不同群隔离）
单聊用户 A → PRIVATE-A
```

群 A 与群 B、群聊与单聊之间出现交叉结果，都表示 session key、会话绑定或回复关联存在问题。

### 8.4 并发验收

- 群 A、群 B 和单聊 A 在 1～2 秒内同时发消息。
- 三个 Agent 任务同时运行。
- 流式片段允许在 Bridge 内交错到达。
- 企微最终展示必须各自落入正确会话。

### 8.5 顺序验收

- 同一个群聊内由任意成员快速连续发送消息 1、2。
- 消息 2 必须在消息 1 完成后进入 Agent，或者采用明确的 cancel/interrupt 策略。
- 第一版不要允许同一 Agent conversation 同时执行两个 run。

### 8.6 幂等验收

- 人工把同一 `msgid` 回调投递两次。
- Agent 只执行一次。
- 企微只收到一次逻辑回复。

### 8.7 故障恢复验收

依次测试：

- 企微 WebSocket 断线重连。
- Bridge 重启。
- Agent Server 重启。
- Agent 输出过程中 Bridge 短暂不可用。

MVP 最低要求：Bridge 重启后 session binding 不丢；Agent Server 重启后，如果启用持久化，可恢复历史。

### 8.8 资源与安全验收

- 多 conversation 共用工作目录时可能发生文件冲突。
- 编码 Agent 应为不同并发任务使用独立容器或 Git worktree。
- Agent Server 能执行命令、读写文件，不能直接裸露到公网。
- Agent Server 应仅允许 Bridge 通过私网、API Key、mTLS 或反向代理访问。

## 9. 凭据状态与必须先确认的事项

用户曾在聊天中提供：

- 一个数字标识：`1000216`。
- 一个 Secret：本交接文档故意不记录、不复述。

必须确认数字标识究竟是什么：

- 如果是智能机器人长连接配置页显示的 `BotID`，可以用于 `aibot_subscribe`。
- 如果是自建应用的数字 `AgentID/AppID`，它不能替代智能机器人长连接所需的 BotID。

需要用户在企微后台确认：

1. 机器人类型是“智能机器人”。
2. 已开启“API 模式”。
3. API 模式选择“长连接”。
4. 取得的是该页面的 `BotID + 长连接 Secret`。
5. 机器人已被加入测试群，并允许测试成员单聊。

凭据只能通过环境变量或本地未提交的 secret store 注入：

```text
WECOM_BOT_ID
WECOM_BOT_SECRET
```

不要把 Secret 写入源码、`.env.example`、测试快照、日志、命令行参数或提交记录。由于 Secret 已经出现在聊天中，完成验证后应在企微后台轮换。

## 10. 当前仓库状态

工作目录：

```text
C:\Users\Administrator\Desktop\77work\OpenHands
```

开始本交接前发现两个用户已有的未跟踪文件：

```text
Dockerfile.agent-server
docker-compose.override.yml
```

不要删除、覆盖或误提交这两个文件；它们不是本次调查创建的。

本轮曾按仓库要求尝试执行：

```text
make install-pre-commit-hooks
```

但 Windows 和 WSL 环境都没有 `make`；随后尝试等价的 Poetry 命令，当前 Windows 环境也没有 `poetry`。用户随后明确要求忽略该仓库要求，先直接生成本交接文档。

除本交接文件外，尚未为企微 Bridge 编写或修改实现代码，也没有使用用户提供的 Secret 发起网络连接。

## 11. 下一会话建议的执行顺序

1. 阅读本文件，不要重新从泛化调研开始。
2. 检查用户已有的 `Dockerfile.agent-server` 和 `docker-compose.override.yml`，但不要覆盖。
3. 让用户确认提供的是智能机器人长连接 `BotID + Secret`，并通过环境变量注入。
4. 决定 POC 放置位置；建议独立小目录或独立仓库，避免先侵入 OpenHands 核心代码。
5. 使用企微 Python SDK 建立唯一长连接并打印脱敏的消息元数据。
6. 先实现 Mock Agent Adapter，验证群聊共享会话、单聊用户会话、并发、顺序、去重和回复关联。
7. 再实现 OpenHands Agent Server Adapter。
8. 执行群聊共享、跨群隔离和群聊/单聊隔离测试。
9. 执行并发时间重叠测试。
10. 执行 Bridge/Agent Server 重启恢复测试。
11. 记录限制、失败场景和下一阶段是否需要 Redis/容器池。

## 12. 第一阶段完成标准

只有同时满足以下条件才算验证成功：

- 一个 Bot 只建立一条有效 WebSocket。
- 同一群聊的所有成员映射到同一个 Agent session。
- 不同群聊以及用户单聊映射到不同 Agent session。
- 不同 session 可在同一个 Agent Server 并发执行。
- 同一 session 内消息严格有序。
- 重复 `msgid` 不重复执行。
- 流式回复没有跨用户、跨群或跨单聊串话。
- Bridge 重启后会话映射仍在。
- Secret 未进入源码、日志或 Git。

## 13. 可直接交给下一会话的任务描述

```text
请阅读 .pr/wecom-agent-bridge-handoff.md，并按其中“下一会话建议的执行顺序”实现最小 POC。

目标：一个企业微信智能机器人、一条 WebSocket、一个 Bridge、一个 Agent Server；同一群聊内所有成员共享一个 Agent conversation，不同群聊映射不同 conversation，用户单聊按 userid 映射独立 conversation。不同 conversation 并发，同一 conversation FIFO，使用 msgid 去重，使用 req_id + stream_id 保证回复关联。

先用 Mock Agent 验证 Bridge，再接 OpenHands 独立 Agent Server。不要把实现绑定到 OpenHands，必须保留 AgentRuntime Adapter。不要在代码、日志或提交中记录 Bot Secret。开始前先确认用户提供的是智能机器人长连接 BotID，而不是自建应用 AgentID。
```

## 14. 后续确认的实现决策（2026-06-25）

以下决策优先于本文前面较早的建议：

- Bridge 使用 Node.js + TypeScript。
- 企业微信接入使用官方 `@wecom/aibot-node-sdk`，不自行实现长连接协议、媒体解密或分片上传。
- Agent 侧保留统一 `AgentRuntime` 接口，OpenHands 只是第一个 Adapter。
- 群聊按 `aibotid + chatid` 共享会话；单聊按 `aibotid + userid` 区分会话。
- 不设置 Bridge 级别的全局 Agent 并发上限；不同 session 可并发，同一 session 必须 FIFO。
- 暂不实现人工审批流程。
- 第一版即引入会话持久化数据库，数据库中的 session binding 是会话归属的事实来源。优先使用 SQLite，具体 Node 驱动在实现前依据官方文档和当前 Node 版本验证后确定。
- 可继续使用基于规范化 `session_key` 的确定性 UUID（例如 UUIDv5）作为防重复创建手段，但不能用它绕过数据库状态机。
- OpenHands 通过 App Server HTTP API 创建和管理 conversation/sandbox，Bridge 不直接管理 Docker 容器。
- 用户已在当前会话提供智能机器人 BotID 与 Secret；凭据值不得写入本文、源码、测试、日志或 Git，只能通过环境变量或本地未提交的 Secret Store 注入，后续允许轮换。

### 14.1 Agent session 查找与创建规则

每条消息进入 Agent Adapter 前执行 `ensureSession(session_key)`：

```text
1. 查询本地 session binding
2. 本地完全无 binding：登记 CREATING，创建 Agent session，成功后更新为 ACTIVE
3. 本地已有 ACTIVE binding：只允许连接既有 Agent session
4. 既有 Agent session 正常：连接并继续
5. 既有 binding 对应的 Agent session 返回 404/不存在：标记 ERROR/LOST 并报错，禁止自动重建
6. 超时、断网、401/403、429、5xx：记录错误并报错，禁止自动重建
7. 只有管理员显式执行“解绑并重建”后，才能为同一 session_key 创建替代 session
```

并发创建时，`session_key` 必须具有唯一约束。第一个请求写入 `CREATING` 后负责创建；同一 session 的其他请求等待该创建结果或收到“会话正在初始化”，不能重复调用 Agent Core。

Bridge 在“Agent session 已创建但数据库更新失败”时必须记录可恢复的创建标识并进入异常状态，不得静默创建第二个 session。

面向企微的错误格式：

```text
Agent 会话创建失败，请联系管理员。
错误编号：<trace_id>
错误信息：<经过脱敏的上游状态码与原因>
```

既有会话无法连接时使用不同文案：

```text
Agent 会话暂时不可用，请联系管理员。
错误编号：<trace_id>
错误信息：<经过脱敏的上游状态码与原因>
```

错误回复不得包含 Secret、Session API Key、完整鉴权 URL、请求头或堆栈。

### 14.2 TDD 与集成测试策略

开发采用 Red → Green → Refactor：先为统一接口和业务规则写失败测试，再实现最小代码使其通过，最后重构。

测试分层：

1. **单元测试（无需外部服务）**
   - 群聊/单聊 session key。
   - 确定性 session ID。
   - 同 session FIFO、不同 session 并发。
   - `msgid` 去重。
   - 无数据库 binding 时只创建一次。
   - 已有 binding 时，Agent Core 的 404、网络错误和 5xx 均不得触发重建。
   - 并发首次消息只能产生一个 `CREATING` 记录和一次 Agent Core 创建调用。
   - `CREATING → ACTIVE`、`CREATING → ERROR`、`ACTIVE → LOST/ERROR` 状态转换。
   - 上游错误脱敏及企微错误文案。
   - 文本、图片、文件消息标准化。
2. **AgentRuntime 契约测试（Mock Runtime）**
   - `createSession/getSession/run/status/cancel/downloadArtifact` 的统一行为。
   - 所有真实 Adapter 必须复用同一套契约测试。
3. **OpenHands 集成测试（真实 localhost:4000，无需企微用户）**
   - 创建指定 conversation ID。
   - 再次查找并续接同一 conversation。
   - 文本发送和 events 读取。
   - 文件上传、Agent 读取、产物下载。
   - 创建失败、404、409、5xx 和超时映射。
   - 多个 conversation 并发、同一 conversation FIFO。
4. **企微协议测试（录制/构造回调，无需真实用户）**
   - 使用脱敏 fixture 注入 text/image/file/group/single 回调。
   - 验证 `req_id + stream_id`、下载解密调用、媒体上传与 `media_id` 回复。
   - 不连接真实企微，不产生外部消息。
5. **真实企微端到端测试（需要用户配合）**
   - 长连接鉴权。
   - 单聊文本与文件双向传输。
   - 测试群 `@机器人` 文本与文件双向传输。
   - 两个测试群之间上下文隔离。
   - 同一群连续消息 FIFO。
   - OpenHands 创建失败时企微收到可定位的脱敏错误。

阶段门禁：每完成一个阶段，先运行该阶段新增测试和全部回归测试；测试未通过不得进入下一阶段。

## 15. 开发进度（2026-06-25）

- 已建立 Node.js + TypeScript + Vitest 工程，并启用严格类型检查。
- 已实现并测试会话键：群聊按群、单聊按用户。
- 已实现 `AgentRuntime`、Mock Runtime、同会话 FIFO 调度器；不同会话不设 Bridge 全局并发上限。
- 已实现 SQLite 会话绑定和消息幂等持久化，使用 `better-sqlite3`、WAL 和 FULL synchronous。
- 已实现会话绑定状态机：无绑定时仅创建一次；已有绑定只连接；连接丢失标记 `LOST`；创建或连接异常标记 `ERROR`；均禁止自动重建。
- 已实现 OpenHands App Server HTTP 适配器首版：异步启动任务轮询、已有会话查询、文本消息发送、事件轮询取回 Agent 回复、错误状态及响应体透传。
- 已通过真实 `http://localhost:4000` 的已有会话连接和一轮文本回转测试；未使用浏览器自动化，也未新建沙箱。
- 常规测试在未提供 `OPENHANDS_TEST_CONVERSATION_ID` 时跳过真实 OpenHands 用例，避免日常测试意外调用模型。
- 已接入企业微信官方 `@wecom/aibot-node-sdk`，实现长连接文本事件、原始 `req_id` 流式终帧回复和环境变量启动配置。
- 已实现企微文件与图片的下载解密入口；内容在 Agent 处理前上传至对应 OpenHands 会话的 `/workspace/wecom_uploads/<msgid>/`。
- 已实现 OpenHands 文件产物协议 `[[wecom_file:/absolute/path]]`；Bridge 下载产物后通过企微临时素材上传和主动媒体消息回发原单聊用户或群聊。
- Session API Key 仅在每次文件操作前从 App Server 实时读取并短暂驻留内存，不进入 SQLite、日志或配置文件。
- 真实 OpenHands 文件集成已验证：上传、Agent 读取、再次下载的字节一致。
- 当前常规回归为 40 项通过；2 项真实 OpenHands 用例默认跳过。真实企微端到端测试尚待进行。
