# WeCom OpenHands Bridge

企业微信智能机器人到 OpenHands App Server 的 Node.js 桥接服务。它负责接收企微机器人消息，按用户或群维护 OpenHands 会话，把文本、图片、文件、视频等输入转交给 Agent，并把 Agent 的文本回复和文件产物回传到企业微信。

## 功能概览

- 企业微信智能机器人长连接接入，基于 `@wecom/aibot-node-sdk`。
- 单聊按 `userid` 隔离会话，群聊按 `chatid` 共享会话。
- 同一会话内 FIFO 串行处理，不同会话并发处理。
- SQLite 持久化会话绑定和消息幂等状态。
- OpenHands 会话缺失时自动重建；会话错误时返回明确提示并标记状态。
- 支持企微文本、图片、文件、视频、语音转文字和 mixed 消息。
- 支持 OpenHands 文件产物 marker 回传到企微。
- 提供单元测试、类型检查、Dockerfile 和 docker-compose 部署配置。

## 架构

```mermaid
flowchart LR
  WeCom["企业微信智能机器人"] --> SDK["@wecom/aibot-node-sdk"]
  SDK --> Handler["消息归一化与处理"]
  Handler --> Queue["SessionScheduler"]
  Queue --> Session["EnsureAgentSessionService"]
  Session --> DB["SQLite"]
  Session --> Runtime["OpenHandsRuntime"]
  Runtime --> OpenHands["OpenHands App Server"]
  Handler --> Reply["企微文本/文件回复"]
  Reply --> WeCom
```

核心目录：

- `src/wecom/`：企微消息归一化、附件下载、文本回复、文件回传。
- `src/core/`：会话 key、会话恢复、消息幂等和同会话队列。
- `src/agents/`：Agent Runtime 抽象和 OpenHands 适配器。
- `src/infrastructure/sqlite/`：SQLite 表结构和仓储实现。
- `tests/`：单元测试和可选的真实 OpenHands 集成测试。
- `docs/bridge-service.md`：完整设计、部署、使用和排障手册。

## 环境要求

- Node.js 22 或更高版本。
- 可访问的 OpenHands App Server，默认地址为 `http://localhost:4000`。
- 企业微信智能机器人 `Bot ID` 和 `Secret`。

## 配置

复制 `.env.example` 为 `.env`，只在本机或部署环境中填写真实配置：

```env
WECOM_BOT_ID=
WECOM_BOT_SECRET=
OPENHANDS_BASE_URL=http://localhost:4000
DATABASE_PATH=data/bridge.sqlite
OPENHANDS_CONVERSATION_LOCALHOST_HOST=
```

配置说明：

- `WECOM_BOT_ID`：企业微信智能机器人 ID。
- `WECOM_BOT_SECRET`：企业微信智能机器人 Secret。
- `OPENHANDS_BASE_URL`：OpenHands App Server 地址。
- `DATABASE_PATH`：桥接服务 SQLite 数据库路径。
- `OPENHANDS_CONVERSATION_LOCALHOST_HOST`：容器访问宿主机 OpenHands 时可设为 `host.docker.internal`。

`.env`、SQLite 数据库和运行日志都已被 Git 忽略，不要提交真实密钥、会话数据库或线上日志。

## 本地启动

```bash
npm install
npm run build
npm start
```

认证成功后日志会出现：

```text
[wecom] authenticated
```

服务日志会隐藏常见 `secret`、`token`、`api_key` 形式的敏感字段。

## Docker 启动

```bash
docker compose up -d --build
```

`docker-compose.yml` 会读取本地 `.env`，并把数据库保存到 `wecom2agent-data` volume。容器中访问宿主机 OpenHands 时，默认把 localhost conversation 地址改写为 `host.docker.internal`。

## 测试与检查

```bash
npm test
npm run typecheck
npm run build
```

真实 OpenHands 集成测试默认跳过，需要显式提供测试会话：

```powershell
$env:OPENHANDS_TEST_CONVERSATION_ID="<conversation-id>"
npm test -- --run tests/integration/openhands-live.test.ts
```

## 文件回传协议

Agent 如果需要让桥接服务回传文件，可以在最终回复里输出 marker：

```text
[[wecom_file:/absolute/path/to/file]]
```

桥接服务会从 OpenHands 下载该路径对应的文件，通过企微媒体接口发送，并在给用户的文本回复里移除 marker。

## 隐私与提交清单

提交代码前建议确认：

- `.env` 只保留在本地，仓库只提交 `.env.example`。
- `data/` 下的 SQLite 文件不提交。
- `logs/`、`*.log` 不提交。
- 文档和测试中只使用示例 ID、示例 URL、占位 conversation id。
- 不在 README、文档、issue、commit message 中粘贴真实机器人 Secret、OpenHands session key 或用户消息内容。

## 更多文档

完整设计、操作和排障说明见 [docs/bridge-service.md](./docs/bridge-service.md)。
