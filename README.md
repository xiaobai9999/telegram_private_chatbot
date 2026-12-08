# Telegram 双向私聊机器人

[![部署到 Cloudflare Workers](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/xiaobai9999/telegram_private_chatbot)

[English](README_EN.md) · [演示机器人](https://t.me/vaghr_wegram_bot) · [版本发布](https://github.com/xiaobai9999/telegram_private_chatbot/releases) · [MIT 许可证](LICENSE)

访客私聊机器人后，管理员可以在 Telegram 管理群里回复。机器人为每位访客创建独立话题，并在私聊和话题之间转发消息。Cloudflare Workers 运行机器人，Workers KV 保存话题映射和设置。

## v5.4.10 更新

- 管理群的 Telegram 原生命令提示已补齐下表的 16 条管理员指令。更新后发送一次 `/help`，再输入 `/` 查看列表。点选指令时，Telegram 会附上机器人用户名。
- `/spamadd`、`/spamdel` 和 `/r` 的说明标出了参数用法。直接发送 `/help` 或单独发送 `/` 也能打开主菜单。
- 已启用旧版自定义 `/help` 键盘的管理员，在原话题发送 `/help` 一次即可关闭旧键盘。
- 部署、Webhook 注册和日常管理说明见下文。 [完整版本记录](https://github.com/xiaobai9999/telegram_private_chatbot/releases)

## 在管理群接待访客

1. 访客私聊机器人。需要验证时，按提示完成验证码。
2. 进入机器人为访客建立的话题。在话题内发送普通消息，即可回复该访客。
3. 发送 `/help` 打开主菜单。在访客话题发送 `/menu`，可直接查看用户信息、关闭或恢复对话、封禁或解封，以及管理验证状态。

主菜单的「访客管理」在「常规」话题打开访客列表，在访客话题打开该访客的操作菜单。「验证码设置」支持原项目选择题、按钮、数学题、Emoji、自定义问答、贴纸和 TGuard。点「测试当前验证码」可在机器人私聊中试答，测试与正式访客验证分别记录。

垃圾关键词会检查访客消息、媒体说明和文字链接的目标地址。命中的消息会进入独立的「垃圾消息」话题。自动回复、默认消息、权限和回复模板也可以从主菜单设置。

| 指令 | 用途 |
| --- | --- |
| `/help`、`/` | 在管理群任意话题打开主菜单 |
| `/menu`、`/info` | 在访客话题打开操作菜单或查看访客资料 |
| `/close`、`/open` | 关闭或恢复当前访客对话 |
| `/ban`、`/unban` | 封禁或解封当前话题的访客 |
| `/trust`、`/reset` | 永久免验证或清除当前访客的验证状态 |
| `/spam`、`/spamadd 关键词`、`/spamdel 关键词` | 查看、添加或删除垃圾关键词 |
| `/r`、`/r 编号` | 查看或发送回复模板 |
| `/stats` | 查看消息及访客统计 |
| `/cancel` | 结束当前设置输入 |
| `/cleanup` | 扫描已失效的访客话题，并清理对应记录 |

修改设置时，在机器人发出的提示上手动选「回复」再提交。点击「取消输入」或发送 `/help` 也可以结束这次输入。

## 用 GitHub 部署到 Cloudflare

1. 从 [BotFather](https://t.me/BotFather) 创建机器人并取得 Bot Token。
2. 创建 Telegram 超级群组并启用「话题」。把机器人加为管理员，授予管理话题权限。需要通过机器人删除群消息时，也为它开启删除消息权限。
3. Fork 本仓库，然后点击上方部署按钮，或在 Cloudflare 控制台的 Workers & Pages 中连接你的 fork，把 `main` 设为生产分支。
4. 为生产 Worker 绑定 KV 并配置下表。已有部署升级时，复用现有 `TOPIC_MAP`，这样访客话题映射和设置可继续使用。
5. 部署后打开 Worker 地址，确认返回 `OK`，再注册 Telegram Webhook。

| 配置 | 类型 | 用途 |
| --- | --- | --- |
| `BOT_TOKEN` | Secret，必填 | BotFather 提供的令牌 |
| `SUPERGROUP_ID` | 文本，必填 | 管理超级群组的 ID，通常以 `-100` 开头 |
| `TOPIC_MAP` | KV 绑定，必填 | 保存访客话题、验证码状态和设置 |
| `WEBHOOK_SECRET` | Secret，推荐 | 与 Telegram Webhook 的 `secret_token` 使用同一个随机值 |
| `ADMIN_IDS` | 文本，可选 | 用逗号分隔的额外授权 Telegram 用户 ID |
| `TGUARD_API_URL`、`TGUARD_API_KEY` | HTTPS 地址和 Secret，可选 | 使用 TGuard 验证时配置 |

如果 Telegram 消息链接形如 `https://t.me/c/1234567890/42`，`SUPERGROUP_ID` 为 `-1001234567890`，末尾 `42` 是消息 ID。使用 Wrangler 手动部署时，在 `wrangler.toml` 中为 `TOPIC_MAP` 指定自己的 KV 命名空间 ID，然后从仓库根目录运行 `npx wrangler deploy --keep-vars`。

### 注册 Webhook

在本地环境中设置 `BOT_TOKEN`、`WORKER_URL` 和 `WEBHOOK_SECRET`。`WORKER_URL` 是生产 Worker 的 HTTPS 根地址，`WEBHOOK_SECRET` 与生产 Worker 上的 Secret 相同。以下命令适用于 Bash。

```bash
curl --fail-with-body -X POST "https://api.telegram.org/bot${BOT_TOKEN}/setWebhook" \
  --data-urlencode "url=${WORKER_URL}" \
  --data-urlencode "secret_token=${WEBHOOK_SECRET}" \
  --data-urlencode 'allowed_updates=["message","callback_query"]'
```

响应中的 `ok` 为 `true` 即表示注册成功。完成后在管理群发送一次 `/help`，使机器人为本群管理员登记原生命令提示。之后在私聊里发送一条测试留言，确认群里收到消息并能回复。[Telegram Webhook 文档](https://core.telegram.org/bots/api#setwebhook)

## 常见问题

- **群里打开菜单没有反应**。先发送完整的 `/help`，确认当前账号是管理群管理员，或已通过 `ADMIN_IDS` 授权。原生命令下拉仅登记给 Telegram 群管理员。
- **机器人无法创建话题**。核对 `SUPERGROUP_ID`、群组是否启用话题，以及机器人是否拥有管理话题权限。
- **按钮没有反应**。检查 Webhook 是否指向生产 Worker，并接收 `callback_query`。启用 `WEBHOOK_SECRET` 后，两边的值必须一致。

## 维护与贡献

由 `xiaobai9999` 维护。项目源自 `jikssha/telegram_private_chatbot`，部分管理功能参考 BetterForward。 [维护者](https://github.com/xiaobai9999) · [贡献者](https://github.com/xiaobai9999/telegram_private_chatbot/graphs/contributors) · [原项目](https://github.com/jikssha/telegram_private_chatbot) · [BetterForward](https://github.com/SideCloudGroup/BetterForward)
