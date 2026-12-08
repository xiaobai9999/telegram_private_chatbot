# Telegram Private Chatbot

[![Deploy to Cloudflare Workers](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/xiaobai9999/telegram_private_chatbot)

[简体中文](README.md) · [Demo bot](https://t.me/vaghr_wegram_bot) · [Releases](https://github.com/xiaobai9999/telegram_private_chatbot/releases) · [MIT license](LICENSE)

Let visitors message a Telegram bot privately while administrators reply from a management group. Each visitor gets a separate Telegram topic. Cloudflare Workers runs the bot, and Workers KV stores topic mappings and settings.

## What's new in v5.4.10

- Telegram's native suggestions now include all 16 administrator commands listed below. After updating, send `/help` once and type `/` to see the list. Telegram appends the bot's username when you select a command.
- The descriptions for `/spamadd`, `/spamdel`, and `/r` show how to pass arguments. Send `/help` or a single `/` to open the main menu.
- If an older version added a custom `/help` keyboard, send `/help` once in the original topic to dismiss it.
- Find deployment, webhook, and administrator instructions below. [Release history](https://github.com/xiaobai9999/telegram_private_chatbot/releases)

## Reply to visitors

1. Ask the visitor to message your bot. The visitor completes verification if it is enabled.
2. Open the topic created for that visitor in the management group. Send a regular message in that topic to reply.
3. Send `/help` for the main menu. Send `/menu` in a visitor topic to view the visitor, close or reopen the conversation, manage bans, or change verification status.

Visitor Management opens the visitor directory from General and the visitor's actions from an individual topic. CAPTCHA settings include the original multiple-choice questions, a confirmation button, arithmetic, emoji, custom questions, stickers, and TGuard. The test button opens a separate practice session in the bot's private chat.

Spam keywords match private messages, media captions, and text-link destinations. The bot routes matches to a dedicated spam topic. Use the main menu to manage automatic replies, welcome messages, permissions, and reply templates.

| Command | Purpose |
| --- | --- |
| `/help`, `/` | Open the main menu from any management group topic |
| `/menu`, `/info` | Open visitor actions or view visitor details |
| `/close`, `/open` | Close or reopen the conversation |
| `/ban`, `/unban` | Ban or unban the visitor |
| `/trust`, `/reset` | Allow the visitor to skip verification or clear their verification status |
| `/spam`, `/spamadd keyword`, `/spamdel keyword` | List, add, or remove spam keywords |
| `/r`, `/r number` | List or send reply templates |
| `/stats` | View message and visitor counts |
| `/cancel` | Cancel the active settings prompt |
| `/cleanup` | Find missing visitor topics and clean up their records |

To submit a setting, select **Reply** on the bot's prompt. Use the cancel button or send `/help` to close the current prompt.

## Deploy from GitHub to Cloudflare

1. Create a bot with [BotFather](https://t.me/BotFather) and keep its token available.
2. Create a Telegram supergroup and enable topics. Add the bot as an administrator with permission to manage topics. Grant it permission to delete messages if you plan to use that feature.
3. Fork this repository. Use the deploy button above, or connect the fork in Workers & Pages and set `main` as the production branch.
4. Set the bindings and variables below for the production Worker. Reuse your existing `TOPIC_MAP` when upgrading to retain visitor mappings and settings.
5. Open the Worker URL and confirm that it returns `OK`. Then register the Telegram webhook.

| Name | Type | Purpose |
| --- | --- | --- |
| `BOT_TOKEN` | Required secret | The token from BotFather |
| `SUPERGROUP_ID` | Required text | Management supergroup ID, typically starting with `-100` |
| `TOPIC_MAP` | Required KV binding | Visitor mappings, verification data, and settings |
| `WEBHOOK_SECRET` | Recommended secret | Random value shared with Telegram's webhook `secret_token` |
| `ADMIN_IDS` | Optional text | Comma-separated IDs of additional authorized Telegram users |
| `TGUARD_API_URL`, `TGUARD_API_KEY` | Optional HTTPS URL and secret | Credentials for TGuard verification |

For a Telegram message link such as `https://t.me/c/1234567890/42`, set `SUPERGROUP_ID` to `-1001234567890`. For a manual Wrangler deployment, add your KV namespace ID to `wrangler.toml` and run `npx wrangler deploy --keep-vars` at the repository root.

### Register the webhook

Set `BOT_TOKEN`, `WORKER_URL`, and `WEBHOOK_SECRET` in your local shell. Use the production Worker HTTPS URL and the same secret you configured on the Worker. Run this command in Bash.

```bash
curl --fail-with-body -X POST "https://api.telegram.org/bot${BOT_TOKEN}/setWebhook" \
  --data-urlencode "url=${WORKER_URL}" \
  --data-urlencode "secret_token=${WEBHOOK_SECRET}" \
  --data-urlencode 'allowed_updates=["message","callback_query"]'
```

A response with `ok: true` confirms registration. Send `/help` once in the management group to register its administrator command suggestion. Send a test message in the bot's private chat and confirm that an administrator can reply from the topic. [Telegram webhook documentation](https://core.telegram.org/bots/api#setwebhook)

## Troubleshooting

- **The menu does not open**. Send `/help` and check that your account is a management group administrator or is listed in `ADMIN_IDS`. Native command suggestions are scoped to Telegram group administrators.
- **No visitor topic appears**. Check the configured group ID, topic support, and the bot's permission to manage topics.
- **Buttons do not respond**. Verify that the webhook targets the production Worker and accepts `callback_query`. If you use `WEBHOOK_SECRET`, check that both sides use the same value.

## Maintenance and contributors

Maintained by `xiaobai9999`. This project is a fork of `jikssha/telegram_private_chatbot` and draws on BetterForward for some administration features. [Maintainer](https://github.com/xiaobai9999) · [Contributors](https://github.com/xiaobai9999/telegram_private_chatbot/graphs/contributors) · [Upstream project](https://github.com/jikssha/telegram_private_chatbot) · [BetterForward](https://github.com/SideCloudGroup/BetterForward)
