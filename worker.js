// Cloudflare Worker：Telegram 双向机器人

import { createCaptcha } from "./captcha.js";
import { createUserManagement } from "./user-management.js";
import { createVisitorSettings } from "./visitor-settings.js";

const VERSION = "5.4.10";
const CAPTCHA_TEST_START = "captcha_test";
const captcha = createCaptcha({ tgCall, randomId: secureRandomId, randomInt: secureRandomInt, legacyChallenge });
const management = createUserManagement({ tgCall });
const visitorSettings = createVisitorSettings({ tgCall });
const ADMIN_MENU_ROWS = [
    [["💬自动回复", "vis:page:auto"], ["📝默认消息", "vis:page:welcome"]],
    [["⛔用户封禁", "manage:page:banned"], ["🗑️垃圾关键词", "spam"]],
    [["💬拉黑用户回复", "vis:page:blocked"], ["🔐权限设置", "vis:page:permissions"]],
    [["📋回复模板", "manage:page:templates"], ["🔑验证码设置", "cap:page:captcha"]],
    [["🕒时区设置", "vis:page:timezone"], ["ℹ️查看版本", "version"]],
    [["👥 访客管理", "visitor"]],
];
const ADMIN_GROUP_COMMANDS = [
    ["help", "打开主菜单", "Open the admin menu"],
    ["menu", "打开当前访客的操作菜单", "Open visitor actions"],
    ["info", "查看当前访客资料", "Show visitor details"],
    ["close", "关闭当前访客对话", "Close the visitor conversation"],
    ["open", "恢复当前访客对话", "Reopen the visitor conversation"],
    ["ban", "封禁当前访客", "Ban the current visitor"],
    ["unban", "解封当前访客", "Unban the current visitor"],
    ["trust", "永久免除当前访客的验证", "Exempt the visitor from verification"],
    ["reset", "清除当前访客的验证状态", "Reset visitor verification"],
    ["spam", "查看垃圾关键词", "Show spam keywords"],
    ["spamadd", "添加垃圾关键词，发送 /spamadd 关键词", "Add a spam keyword with /spamadd keyword"],
    ["spamdel", "删除垃圾关键词，发送 /spamdel 关键词", "Remove a spam keyword with /spamdel keyword"],
    ["r", "查看回复模板，发送 /r 编号可使用模板", "List templates or send one with /r number"],
    ["stats", "查看消息和访客统计", "Show message and visitor statistics"],
    ["cancel", "结束当前设置输入", "Cancel the current settings prompt"],
    ["cleanup", "清理已失效的话题记录", "Clean up missing visitor topic records"],
];
const REMOVED_ANNOUNCEMENT_BUTTON = /^admin:(?:broadcast:cancel$|manage:(?:(?:page|ask):broadcast$|set:broadcast(?:send|cancel):))/;
const REMOVED_ANNOUNCEMENT_PROMPTS = new Set([
    "请回复这条消息，发送要广播的文字、图片、视频、文件或贴纸。发送 /cancel 取消。",
    "请在这条消息上选择「回复」，发送要广播的文字、图片、视频、文件或贴纸。发送 /cancel 取消。",
]);
const ADMIN_MODULES = { cap: captcha, manage: management, vis: visitorSettings };
const adminPromptOperations = new Map();
const groupHelpSyncInFlight = new Map();
const ADMIN_PROMPT_TTL_SECONDS = 600;
const ADMIN_INPUT_TITLE = "⚙️ 设置输入\n\n";

// --- 配置常量 ---
const CONFIG = {
    VERIFY_ID_LENGTH: 12,
    VERIFY_EXPIRE_SECONDS: 300,         // 5分钟
    VERIFIED_EXPIRE_SECONDS: 2592000,   // 30天
    MEDIA_GROUP_EXPIRE_SECONDS: 60,
    MEDIA_GROUP_DELAY_MS: 3000,         // 3秒（从2秒增加）
    PENDING_MAX_MESSAGES: 10,           // 验证期间最多暂存的消息数
    ADMIN_CACHE_TTL_SECONDS: 300,       // 管理员权限缓存 5 分钟
    NEEDS_REVERIFY_TTL_SECONDS: 600,    // 标记需重新验证的 TTL（用于并发兜底）
    RATE_LIMIT_MESSAGE: 45,
    RATE_LIMIT_VERIFY: 3,
    RATE_LIMIT_WINDOW: 60,
    BUTTON_COLUMNS: 2,
    MAX_TITLE_LENGTH: 128,
    MAX_NAME_LENGTH: 30,
    API_TIMEOUT_MS: 10000,
    CLEANUP_BATCH_SIZE: 10,
    MAX_CLEANUP_DISPLAY: 20,
    CLEANUP_LOCK_TTL_SECONDS: 1800,     // /cleanup 防并发锁 30 分钟
    MAX_RETRY_ATTEMPTS: 3,
    THREAD_HEALTH_TTL_MS: 60000
};

// 线程健康检查缓存，减少频繁探测请求
const threadHealthCache = new Map();
// 同一实例内的并发保护：避免同一用户短时间内重复创建话题
const topicCreateInFlight = new Map();
// 管理员权限缓存（实例内）
const adminStatusCache = new Map();
const spamTopicInFlight = new Map();
const spamKeywordCache = new WeakMap();
const SPAM_RULE_PREFIX = "spam:rule:";
const SPAM_DISABLED_KEY = "spam:disabled";
const DEFAULT_SPAM_KEYWORDS = ["刷单返利", "博彩代理", "稳赚不赔"];
const TOPIC_MENU_ACTIONS = {
    info: "查看用户信息",
    close: "关闭对话",
    open: "恢复对话",
    ban: "封禁用户",
    unban: "解除封禁",
    trust: "永久信任",
    reset: "重置验证",
};
let botIdentity;

// --- 本地题库 (15条) ---
const LOCAL_QUESTIONS = [
    {"question": "冰融化后会变成什么？", "correct_answer": "水", "incorrect_answers": ["石头", "木头", "火"]},
    {"question": "正常人有几只眼睛？", "correct_answer": "2", "incorrect_answers": ["1", "3", "4"]},
    {"question": "以下哪个属于水果？", "correct_answer": "香蕉", "incorrect_answers": ["白菜", "猪肉", "大米"]},
    {"question": "1 加 2 等于几？", "correct_answer": "3", "incorrect_answers": ["2", "4", "5"]},
    {"question": "5 减 2 等于几？", "correct_answer": "3", "incorrect_answers": ["1", "2", "4"]},
    {"question": "2 乘以 3 等于几？", "correct_answer": "6", "incorrect_answers": ["4", "5", "7"]},
    {"question": "10 加 5 等于几？", "correct_answer": "15", "incorrect_answers": ["10", "12", "20"]},
    {"question": "8 减 4 等于几？", "correct_answer": "4", "incorrect_answers": ["2", "3", "5"]},
    {"question": "在天上飞的交通工具是什么？", "correct_answer": "飞机", "incorrect_answers": ["汽车", "轮船", "自行车"]},
    {"question": "星期一的后面是星期几？", "correct_answer": "星期二", "incorrect_answers": ["星期日", "星期五", "星期三"]},
    {"question": "鱼通常生活在哪里？", "correct_answer": "水里", "incorrect_answers": ["树上", "土里", "火里"]},
    {"question": "我们用什么器官来听声音？", "correct_answer": "耳朵", "incorrect_answers": ["眼睛", "鼻子", "嘴巴"]},
    {"question": "晴朗的天空通常是什么颜色的？", "correct_answer": "蓝色", "incorrect_answers": ["绿色", "红色", "紫色"]},
    {"question": "太阳从哪个方向升起？", "correct_answer": "东方", "incorrect_answers": ["西方", "南方", "北方"]},
    {"question": "小狗发出的叫声通常是？", "correct_answer": "汪汪", "incorrect_answers": ["喵喵", "咩咩", "呱呱"]}
];

// --- 辅助工具函数 ---

// 结构化日志系统
const Logger = {
    /**
     * 记录信息级别日志
     * @param {string} action - 操作名称
     * @param {object} data - 附加数据
     */
    info(action, data = {}) {
        const log = {
            timestamp: new Date().toISOString(),
            level: 'INFO',
            action,
            ...data
        };
        console.log(JSON.stringify(log));
    },

    /**
     * 记录警告级别日志
     * @param {string} action - 操作名称
     * @param {object} data - 附加数据
     */
    warn(action, data = {}) {
        const log = {
            timestamp: new Date().toISOString(),
            level: 'WARN',
            action,
            ...data
        };
        console.warn(JSON.stringify(log));
    },

    /**
     * 记录错误级别日志
     * @param {string} action - 操作名称
     * @param {Error|string} error - 错误对象或消息
     * @param {object} data - 附加数据
     */
    error(action, error, data = {}) {
        const log = {
            timestamp: new Date().toISOString(),
            level: 'ERROR',
            action,
            error: error instanceof Error ? error.message : String(error),
            stack: error instanceof Error ? error.stack : undefined,
            ...data
        };
        console.error(JSON.stringify(log));
    },

    /**
     * 记录调试级别日志
     * @param {string} action - 操作名称
     * @param {object} data - 附加数据
     */
    debug(action, data = {}) {
        const log = {
            timestamp: new Date().toISOString(),
            level: 'DEBUG',
            action,
            ...data
        };
        console.log(JSON.stringify(log));
    }
};

// 加密安全的随机数生成
function secureRandomInt(min, max) {
    const range = max - min;
    const bytes = new Uint32Array(1);
    crypto.getRandomValues(bytes);
    return min + (bytes[0] % range);
}

function secureRandomId(length = 12) {
    const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
    const bytes = new Uint8Array(length);
    crypto.getRandomValues(bytes);
    return Array.from(bytes).map(b => chars[b % chars.length]).join('');
}

// 安全的 JSON 获取
async function safeGetJSON(env, key, defaultValue = null) {
    try {
        const data = await env.TOPIC_MAP.get(key, { type: "json" });
        if (data === null || data === undefined) {
            return defaultValue;
        }
        if (typeof data !== 'object') {
            Logger.warn('kv_invalid_type', { key, type: typeof data });
            return defaultValue;
        }
        return data;
    } catch (e) {
        Logger.error('kv_parse_failed', e, { key });
        return defaultValue;
    }
}

function normalizeTgDescription(description) {
    return (description || "").toString().toLowerCase();
}

function isTopicMissingOrDeleted(description) {
    const desc = normalizeTgDescription(description);
    return desc.includes("thread not found") ||
           desc.includes("topic not found") ||
           desc.includes("message thread not found") ||
           desc.includes("topic deleted") ||
           desc.includes("thread deleted") ||
           desc.includes("forum topic not found") ||
           desc.includes("topic closed permanently");
}

function isTestMessageInvalid(description) {
    const desc = normalizeTgDescription(description);
    return desc.includes("message text is empty") ||
           desc.includes("bad request: message text is empty");
}

async function getOrCreateUserTopicRec(from, key, env, userId) {
    const existing = await safeGetJSON(env, key, null);
    if (existing && existing.thread_id) return existing;

    const inflight = topicCreateInFlight.get(String(userId));
    if (inflight) return await inflight;

    const p = (async () => {
        // 并发下二次确认，避免已被其他请求创建却读到旧值
        const again = await safeGetJSON(env, key, null);
        if (again && again.thread_id) return again;
        return await createTopic(from, key, env, userId);
    })();

    topicCreateInFlight.set(String(userId), p);
    try {
        return await p;
    } finally {
        if (topicCreateInFlight.get(String(userId)) === p) {
            topicCreateInFlight.delete(String(userId));
        }
    }
}

function withMessageThreadId(body, threadId) {
    if (threadId === undefined || threadId === null) return body;
    return { ...body, message_thread_id: threadId };
}

async function probeForumThread(env, expectedThreadId, { userId, reason, doubleCheckOnMissingThreadId = true } = {}) {
    const attemptOnce = async () => {
        const res = await tgCall(env, "sendMessage", {
            chat_id: env.SUPERGROUP_ID,
            message_thread_id: expectedThreadId,
            text: "🔎"
        });

        const actualThreadId = res.result?.message_thread_id;
        const probeMessageId = res.result?.message_id;

        // 尽可能清理探测消息（无论落到哪个话题/General）
        if (res.ok && probeMessageId) {
            try {
                await tgCall(env, "deleteMessage", {
                    chat_id: env.SUPERGROUP_ID,
                    message_id: probeMessageId
                });
            } catch (e) {
                // 删除失败不影响主流程
            }
        }

        if (!res.ok) {
            if (isTopicMissingOrDeleted(res.description)) {
                return { status: "missing", description: res.description };
            }
            if (isTestMessageInvalid(res.description)) {
                return { status: "probe_invalid", description: res.description };
            }
            return { status: "unknown_error", description: res.description };
        }

        // 关键：有些情况下 Telegram 会返回 ok 但不带 message_thread_id（常见于 General）
        if (actualThreadId === undefined || actualThreadId === null) {
            return { status: "missing_thread_id" };
        }

        if (Number(actualThreadId) !== Number(expectedThreadId)) {
            return { status: "redirected", actualThreadId };
        }

        return { status: "ok" };
    };

    const first = await attemptOnce();
    if (first.status !== "missing_thread_id" || !doubleCheckOnMissingThreadId) return first;

    // 二次探测：避免偶发字段缺失导致误判并触发重建
    const second = await attemptOnce();
    if (second.status === "missing_thread_id") {
        Logger.warn('thread_probe_missing_thread_id', { userId, expectedThreadId, reason });
    }
    return second;
}

async function resetUserVerificationAndRequireReverify(env, { userId, userKey, oldThreadId, pendingMsgId, reason }) {
    // 清理旧映射与验证状态：用户需要重新做人机验证
    await env.TOPIC_MAP.delete(`verified:${userId}`);
    await env.TOPIC_MAP.put(`needs_verify:${userId}`, "1", { expirationTtl: CONFIG.NEEDS_REVERIFY_TTL_SECONDS });
    await env.TOPIC_MAP.delete(`retry:${userId}`);

    if (userKey) {
        await env.TOPIC_MAP.delete(userKey);
    }

    if (oldThreadId !== undefined && oldThreadId !== null) {
        await env.TOPIC_MAP.delete(`thread:${oldThreadId}`);
        await env.TOPIC_MAP.delete(`thread_ok:${oldThreadId}`);
        threadHealthCache.delete(oldThreadId);
    }

    Logger.info('verification_reset_due_to_topic_loss', {
        userId,
        oldThreadId,
        pendingMsgId,
        reason
    });

    if (!(await captcha.start(env, userId, pendingMsgId || null)) && await captcha.isEnabled(env)) {
        await sendVerificationChallenge(userId, env, pendingMsgId || null);
    }
}

function parseAdminIdAllowlist(env) {
    const raw = (env.ADMIN_IDS || "").toString().trim();
    if (!raw) return null;
    const ids = raw.split(/[,;\s]+/g).map(s => s.trim()).filter(Boolean);
    const set = new Set();
    for (const id of ids) {
        const n = Number(id);
        if (!Number.isFinite(n)) continue;
        set.add(String(n));
    }
    return set.size > 0 ? set : null;
}

async function isAdminUser(env, userId) {
    const allowlist = parseAdminIdAllowlist(env);
    if (allowlist && allowlist.has(String(userId))) return true;

    const cacheKey = String(userId);
    const now = Date.now();
    const cached = adminStatusCache.get(cacheKey);
    if (cached && (now - cached.ts < CONFIG.ADMIN_CACHE_TTL_SECONDS * 1000)) {
        return cached.isAdmin;
    }

    const kvKey = `admin:${userId}`;
    const kvVal = await env.TOPIC_MAP.get(kvKey);
    if (kvVal === "1" || kvVal === "0") {
        const isAdmin = kvVal === "1";
        adminStatusCache.set(cacheKey, { ts: now, isAdmin });
        return isAdmin;
    }

    try {
        const res = await tgCall(env, "getChatMember", {
            chat_id: env.SUPERGROUP_ID,
            user_id: userId
        });

        const status = res.result?.status;
        const isAdmin = res.ok && (status === "creator" || status === "administrator");
        await env.TOPIC_MAP.put(kvKey, isAdmin ? "1" : "0", { expirationTtl: CONFIG.ADMIN_CACHE_TTL_SECONDS });
        adminStatusCache.set(cacheKey, { ts: now, isAdmin });
        return isAdmin;
    } catch (e) {
        Logger.warn('admin_check_failed', { userId });
        return false;
    }
}

// 获取所有 KV keys（处理分页）
async function getAllKeys(env, prefix) {
    const allKeys = [];
    let cursor = undefined;

    do {
        const result = await env.TOPIC_MAP.list({ prefix, cursor });
        allKeys.push(...result.keys);
        cursor = result.list_complete ? undefined : result.cursor;
    } while (cursor);

    return allKeys;
}

// Fisher-Yates 洗牌算法
function shuffleArray(arr) {
    const array = [...arr];
    for (let i = array.length - 1; i > 0; i--) {
        const j = secureRandomInt(0, i + 1);
        [array[i], array[j]] = [array[j], array[i]];
    }
    return array;
}

// 速率限制检查
async function checkRateLimit(userId, env, action = 'message', limit = 20, window = 60) {
    const key = `ratelimit:${action}:${userId}`;
    const countStr = await env.TOPIC_MAP.get(key);
    const count = parseInt(countStr || "0");

    if (count >= limit) {
        return { allowed: false, remaining: 0 };
    }

    await env.TOPIC_MAP.put(key, String(count + 1), { expirationTtl: window });
    return { allowed: true, remaining: limit - count - 1 };
}

async function checkWebhookSecret(request, env) {
    let expected = env.WEBHOOK_SECRET;
    if (!expected && env.VERIFY_TELEGRAM_WEBHOOK === "1") {
        // 与注册 Webhook 时传给 Telegram 的 secret_token 保持一致。
        const input = new TextEncoder().encode(`telegram-webhook:v1:${env.BOT_TOKEN}`);
        const digest = await crypto.subtle.digest("SHA-256", input);
        expected = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    }
    if (!expected) return true;
    const received = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
    if (received?.length !== expected.length) return false;
    let difference = 0;
    for (let i = 0; i < expected.length; i++) difference |= received.charCodeAt(i) ^ expected.charCodeAt(i);
    return difference === 0;
}

export default {
  async fetch(request, env, ctx) {
    // 环境自检
    if (!env.TOPIC_MAP) return new Response("Error: KV 'TOPIC_MAP' not bound.");
    if (!env.BOT_TOKEN) return new Response("Error: BOT_TOKEN not set.");
    if (!env.SUPERGROUP_ID) return new Response("Error: SUPERGROUP_ID not set.");

    // 【修复 #7】规范化环境变量，统一为字符串类型
    const normalizedEnv = {
        ...env,
        SUPERGROUP_ID: String(env.SUPERGROUP_ID),
        BOT_TOKEN: String(env.BOT_TOKEN)
    };

    // 验证 SUPERGROUP_ID 格式
    if (!normalizedEnv.SUPERGROUP_ID.startsWith("-100")) {
        return new Response("Error: SUPERGROUP_ID must start with -100");
    }

    if (request.method !== "POST") return new Response("OK");
    if (!(await checkWebhookSecret(request, normalizedEnv))) {
        return new Response("Forbidden", { status: 403 });
    }

    // 验证 Content-Type
    const contentType = request.headers.get("content-type") || "";
    if (!contentType.includes("application/json")) {
        Logger.warn('invalid_content_type', { contentType });
        return new Response("OK");
    }

    let update;
    try {
      update = await request.json();

      // 验证基本结构
      if (!update || typeof update !== 'object') {
          Logger.warn('invalid_json_structure', { update: typeof update });
          return new Response("OK");
      }
    } catch (e) {
      Logger.error('json_parse_failed', e);
      return new Response("OK");
    }

    if (update.callback_query) {
      const query = update.callback_query;
      if (typeof query.data === "string" && query.data.startsWith("admin:")) {
        await handleAdminMenuCallback(query, normalizedEnv, ctx);
      } else if (typeof query.data === "string" && query.data.startsWith("captest:")) {
        await captcha.verifyPreview(query, normalizedEnv);
      } else if (typeof query.data === "string") {
        const result = await captcha.verifyCallback(query, normalizedEnv);
        if (result?.handled) {
          await replayVisitorMessages(result, query.from, normalizedEnv, ctx);
        } else {
          await handleCallbackQuery(query, normalizedEnv, ctx);
        }
      }
      return new Response("OK");
    }

    const msg = update.message;
    if (!msg) return new Response("OK");

    ctx.waitUntil(flushExpiredMediaGroups(normalizedEnv, Date.now()));

    if (msg.chat && msg.chat.type === "private") {
      try {
        await handlePrivateMessage(msg, normalizedEnv, ctx);
      } catch (e) {
        // 不向用户泄露技术细节
        const errText = `⚠️ 系统繁忙，请稍后再试。`;
        await tgCall(normalizedEnv, "sendMessage", { chat_id: msg.chat.id, text: errText });
        Logger.error('private_message_failed', e, { userId: msg.chat.id });
      }
      return new Response("OK");
    }

    // 【修复 #7】使用字符串比较
    if (msg.chat && String(msg.chat.id) === normalizedEnv.SUPERGROUP_ID) {
        if (msg.forum_topic_closed && msg.message_thread_id) {
            await updateThreadStatus(msg.message_thread_id, true, normalizedEnv);
            return new Response("OK");
        }
        if (msg.forum_topic_reopened && msg.message_thread_id) {
            await updateThreadStatus(msg.message_thread_id, false, normalizedEnv);
            return new Response("OK");
        }
        // 【修复】支持 General 话题和普通话题
        // General 话题的 message_thread_id 可能不存在，或者等于 1
        const text = (msg.text || "").trim();
        const isCommand = !!text && text.startsWith("/");
        if (msg.message_thread_id || isCommand || msg.reply_to_message) {
            await handleAdminReply(msg, normalizedEnv, ctx);
            return new Response("OK");
        }
    }

    return new Response("OK");
  },
};

// ---------------- 核心业务逻辑 ----------------

async function handlePrivateMessage(msg, env, ctx) {
  const userId = msg.chat.id;
  const key = `user:${userId}`;

  // 速率限制检查
  const rateLimit = await checkRateLimit(userId, env, 'message', CONFIG.RATE_LIMIT_MESSAGE, CONFIG.RATE_LIMIT_WINDOW);
  if (!rateLimit.allowed) {
      await tgCall(env, "sendMessage", {
          chat_id: userId,
          text: "⚠️ 发送过于频繁，请稍后再试。"
      });
      return;
  }

  const command = msg.text?.startsWith("/") ? await parseGroupCommand(msg.text.trim(), env) : null;
  const isStart = command?.name === "start";
  if (isStart && command.argument === CAPTCHA_TEST_START) {
      if (await isAdminUser(env, userId)) await captcha.startPreview(env, userId);
      else await tgCall(env, "sendMessage", { chat_id: userId, text: "验证码测试仅供管理群管理员使用。" });
      return;
  }
  if (await captcha.interceptPreview(msg, env, command)) return;
  const isBanned = await env.TOPIC_MAP.get(`banned:${userId}`);
  if (isBanned) return visitorSettings.onBlocked(msg, env);
  if (command?.name === "start" || command?.name === "help") await visitorSettings.onPrivateHelp(msg, env);
  if (command?.name === "help" || (msg.text?.startsWith("/") && !isStart)) return;
  if (isStart && /^[a-z0-9_-]{1,64}$/i.test(command.argument) && !command.argument.startsWith("tg_")) {
      await env.TOPIC_MAP.put(`visitor:tag:${userId}`, command.argument);
  }
  const captchaAnswer = !isStart && await captcha.isAnswer(msg, env);
  if (!isStart && !captchaAnswer && (!(await visitorSettings.checkPermissions(msg, env)) || await filterSpamMessage(msg, env))) return;

  const verified = await captcha.isVerified(env, userId);
  const intercepted = await captcha.intercept(msg, env, { verified });
  if (intercepted?.handled) {
      await replayVisitorMessages(intercepted, msg.from, env, ctx);
      return;
  }
  const captchaSettings = await captcha.read(env);
  if (!verified && captchaSettings === null) {
      await sendVerificationChallenge(userId, env, isStart ? null : msg.message_id, isStart ? null : msg);
      return;
  }
  if (isStart) return;
  await deliverVisitorMessage(msg, userId, key, env, ctx);
}

async function deliverVisitorMessage(msg, userId, key, env, ctx) {
    const forwarded = await forwardToTopic(msg, userId, key, env, ctx);
    if (!forwarded) return false;
    if (msg.text) {
        const reply = await visitorSettings.onVerifiedMessage(msg, env);
        const threadId = (await safeGetJSON(env, key, null))?.thread_id;
        if (reply && threadId) {
            const { reply_parameters, ...payload } = reply.payload;
            await tgCall(env, reply.method, { ...payload, chat_id: env.SUPERGROUP_ID, message_thread_id: threadId });
        }
    }
    return true;
}

async function replayVisitorMessages(result, from, env, ctx) {
    const userId = result.userId ?? from?.id;
    if (!userId || !result.pending?.length || await env.TOPIC_MAP.get(`banned:${userId}`)) return 0;
    let delivered = 0;
    for (const pending of result.pending.slice(-CONFIG.PENDING_MAX_MESSAGES)) {
        const messageId = typeof pending === "object" ? pending.message_id : pending;
        if (!messageId) continue;
        const forwardedKey = `forwarded:${userId}:${messageId}`;
        if (await env.TOPIC_MAP.get(forwardedKey)) continue;
        const msg = { ...(result.messages?.[messageId] || (typeof pending === "object" ? pending : {})), message_id: messageId, chat: { id: userId, type: "private" }, from };
        if (await visitorSettings.checkPermissions(msg, env) && !(await filterSpamMessage(msg, env)) && await deliverVisitorMessage(msg, userId, `user:${userId}`, env, ctx)) {
            await env.TOPIC_MAP.put(forwardedKey, "1", { expirationTtl: 3600 });
            delivered++;
        }
    }
    if (result.deliveryNotice && delivered > 0) {
        await tgCall(env, "sendMessage", { chat_id: userId, text: `📩 刚才的 ${delivered} 条消息已帮您送达。` });
    }
    return delivered;
}

async function forwardToTopic(msg, userId, key, env, ctx) {
    // 并发兜底：如果已被标记为需要重新验证，直接发起验证并暂停转发/建话题
    const needsVerify = await env.TOPIC_MAP.get(`needs_verify:${userId}`);
    if (needsVerify && await captcha.isEnabled(env)) {
        if (!(await captcha.start(env, userId, msg.message_id || null, msg))) {
            await sendVerificationChallenge(userId, env, msg.message_id || null, msg);
        }
        return;
    }

    // 【修复 #4】使用安全的 JSON 解析
    let rec = await safeGetJSON(env, key, null);

    if (rec && rec.closed) {
        await tgCall(env, "sendMessage", { chat_id: userId, text: "🚫 当前对话已被管理员关闭。" });
        return;
    }

    // 【修复 #5】重试计数器，防止无限循环
    const retryKey = `retry:${userId}`;
    let retryCount = parseInt(await env.TOPIC_MAP.get(retryKey) || "0");

    if (retryCount > CONFIG.MAX_RETRY_ATTEMPTS) {
        await tgCall(env, "sendMessage", {
            chat_id: userId,
            text: "❌ 系统繁忙，请稍后再试。"
        });
        await env.TOPIC_MAP.delete(retryKey);
        return;
    }

    if (!rec || !rec.thread_id) {
        rec = await getOrCreateUserTopicRec(msg.from, key, env, userId);
        if (!rec || !rec.thread_id) {
            throw new Error("创建话题失败");
        }
    }

    // 补建 thread->user 映射（兼容旧数据）
    if (rec && rec.thread_id) {
        const mappedUser = await env.TOPIC_MAP.get(`thread:${rec.thread_id}`);
        if (!mappedUser) {
            await env.TOPIC_MAP.put(`thread:${rec.thread_id}`, String(userId));
        }
    }

    // 【修复1】验证话题是否仍然存在（带缓存，降低探测频率）
    // 当话题被删除后，KV中的thread_id仍然存在，但实际话题已不可用
    if (rec && rec.thread_id) {
        const cacheKey = rec.thread_id;
        const now = Date.now();
        const cached = threadHealthCache.get(cacheKey);
        const withinTTL = cached && (now - cached.ts < CONFIG.THREAD_HEALTH_TTL_MS);

        if (!withinTTL) {
            // 跨节点缓存：避免由于 Workers 多 PoP 导致每次都做健康探测
            const kvHealthKey = `thread_ok:${rec.thread_id}`;
            const kvHealthOk = await env.TOPIC_MAP.get(kvHealthKey);
            if (kvHealthOk === "1") {
                threadHealthCache.set(cacheKey, { ts: now, ok: true });
            } else {
            const probe = await probeForumThread(env, rec.thread_id, { userId, reason: "health_check" });

            if (probe.status === "redirected" || probe.status === "missing" || probe.status === "missing_thread_id") {
                    await resetUserVerificationAndRequireReverify(env, {
                        userId,
                        userKey: key,
                        oldThreadId: rec.thread_id,
                        pendingMsgId: msg.message_id,
                        reason: `health_check:${probe.status}`
                    });
                    return;
            } else if (probe.status === "probe_invalid") {
                Logger.warn('topic_health_probe_invalid_message', {
                    userId,
                    threadId: rec.thread_id,
                    errorDescription: probe.description
                });

                // 仍然设置短 TTL，避免每条消息都探测（并误触发重建）
                threadHealthCache.set(cacheKey, { ts: now, ok: true });
                await env.TOPIC_MAP.put(kvHealthKey, "1", { expirationTtl: Math.ceil(CONFIG.THREAD_HEALTH_TTL_MS / 1000) });
            } else if (probe.status === "unknown_error") {
                Logger.warn('topic_test_failed_unknown', {
                    userId,
                    threadId: rec.thread_id,
                    errorDescription: probe.description
                });
            } else {
                await env.TOPIC_MAP.delete(retryKey);
                threadHealthCache.set(cacheKey, { ts: now, ok: true });
                await env.TOPIC_MAP.put(kvHealthKey, "1", { expirationTtl: Math.ceil(CONFIG.THREAD_HEALTH_TTL_MS / 1000) });
            }
            }
        }
    }

    if (msg.media_group_id) {
        await handleMediaGroup(msg, env, ctx, {
            direction: "p2t",
            targetChat: env.SUPERGROUP_ID,
            threadId: rec.thread_id
        });
        return true;
    }

    const res = await tgCall(env, "forwardMessage", {
        chat_id: env.SUPERGROUP_ID,
        from_chat_id: userId,
        message_id: msg.message_id,
        message_thread_id: rec.thread_id,
    });

    // 检测 Telegram 静默重定向到 General 的情况
    const resThreadId = res.result?.message_thread_id;
    if (res.ok && resThreadId !== undefined && resThreadId !== null && Number(resThreadId) !== Number(rec.thread_id)) {
        Logger.warn('forward_redirected_to_general', {
            userId,
            expectedThreadId: rec.thread_id,
            actualThreadId: resThreadId
        });

        // 删除误投到 General 的消息
        if (res.result?.message_id) {
            try {
                await tgCall(env, "deleteMessage", {
                    chat_id: env.SUPERGROUP_ID,
                    message_id: res.result.message_id
                });
            } catch (e) {
                // 删除失败不影响重发
            }
        }
        await resetUserVerificationAndRequireReverify(env, {
            userId,
            userKey: key,
            oldThreadId: rec.thread_id,
            pendingMsgId: msg.message_id,
            reason: "forward_redirected_to_general"
        });
        return;
    }

    // 兜底：部分情况下 Telegram 返回 ok 但不带 message_thread_id（可能已落入 General）
    if (res.ok && (resThreadId === undefined || resThreadId === null)) {
        const probe = await probeForumThread(env, rec.thread_id, { userId, reason: "forward_result_missing_thread_id" });
        if (probe.status !== "ok") {
            Logger.warn('forward_suspected_redirect_or_missing', {
                userId,
                expectedThreadId: rec.thread_id,
                probeStatus: probe.status,
                probeDescription: probe.description
            });

            // 尽量删除误投消息（通常在 General）
            if (res.result?.message_id) {
                try {
                    await tgCall(env, "deleteMessage", {
                        chat_id: env.SUPERGROUP_ID,
                        message_id: res.result.message_id
                    });
                } catch (e) {
                    // 删除失败不影响重发
                }
            }
            await resetUserVerificationAndRequireReverify(env, {
                userId,
                userKey: key,
                oldThreadId: rec.thread_id,
                pendingMsgId: msg.message_id,
                reason: `forward_missing_thread_id:${probe.status}`
            });
            return;
        }
    }

    // 【修复2】增强错误处理，双重保险
    // 如果上面的测试没有捕获到，这里再次检测
    if (!res.ok) {
        const desc = normalizeTgDescription(res.description);
        if (isTopicMissingOrDeleted(desc)) {
            Logger.warn('forward_failed_topic_missing', {
                userId,
                threadId: rec.thread_id,
                errorDescription: res.description
            });
            await resetUserVerificationAndRequireReverify(env, {
                userId,
                userKey: key,
                oldThreadId: rec.thread_id,
                pendingMsgId: msg.message_id,
                reason: "forward_failed_topic_missing"
            });
            return;
        }

        if (desc.includes("chat not found")) throw new Error(`群组ID错误: ${env.SUPERGROUP_ID}`);
        if (desc.includes("not enough rights")) throw new Error("机器人权限不足 (需 Manage Topics)");

        // 如果forwardMessage失败，尝试使用copyMessage作为降级方案
        const copied = await tgCall(env, "copyMessage", {
            chat_id: env.SUPERGROUP_ID,
            from_chat_id: userId,
            message_id: msg.message_id,
            message_thread_id: rec.thread_id
        });
        if (!copied.ok) return false;
    }
    ctx.waitUntil(recordDelivery(env, "received", userId, msg.message_id));
    return true;
}

async function findTopicUser(threadId, env) {
    threadId = Number(threadId);
    if (!Number.isSafeInteger(threadId) || threadId <= 1) return null;
    const mappedUser = await env.TOPIC_MAP.get(`thread:${threadId}`);
    if (mappedUser) return Number(mappedUser);
    // 兼容没有反向索引的旧话题。
    const allKeys = await getAllKeys(env, "user:");
    for (const { name } of allKeys) {
        const record = await safeGetJSON(env, name, null);
        if (Number(record?.thread_id) === threadId) return Number(name.slice(5));
    }
    return null;
}

async function parseGroupCommand(text, env) {
    const command = /^\/([a-z][a-z0-9_]*)(?:@([a-z0-9_]+))?(?:\s+([\s\S]+))?$/i.exec(text);
    if (!command) return null;
    const [, name, mention, argument = ""] = command;
    if (mention) {
        if (botIdentity?.token !== env.BOT_TOKEN) {
            const bot = await tgCall(env, "getMe", {});
            if (bot.ok && bot.result?.username) botIdentity = { token: env.BOT_TOKEN, username: bot.result.username.toLowerCase() };
        }
        if (botIdentity?.token !== env.BOT_TOKEN || botIdentity.username !== mention.toLowerCase()) return null;
    }
    return { name: name.toLowerCase(), argument: argument.trim() };
}

async function registerAdminCommands(env, chatId, languageCode) {
    const botId = env.BOT_TOKEN.split(":", 1)[0];
    // This revision replaces the older list containing only /help.
    const key = `ui:admin-commands:v2:${botId}:${chatId}:${languageCode}`;
    const previous = groupHelpSyncInFlight.get(key);
    if (previous) return previous;
    const pending = (async () => {
        if (await env.TOPIC_MAP.get(key)) return;
        const useChinese = !languageCode || languageCode === "zh";
        const result = await tgCall(env, "setMyCommands", {
            commands: ADMIN_GROUP_COMMANDS.map(([command, chinese, english]) => ({ command, description: useChinese ? chinese : english })),
            scope: { type: "chat_administrators", chat_id: chatId },
            ...(languageCode && { language_code: languageCode }),
        });
        if (result.ok) await env.TOPIC_MAP.put(key, "1");
        else Logger.warn("telegram_admin_commands_registration_failed", { languageCode });
    })();
    groupHelpSyncInFlight.set(key, pending);
    try {
        await pending;
    } finally {
        groupHelpSyncInFlight.delete(key);
    }
}

async function ensureAdminCommands(env, admin) {
    try {
        const chatId = Number(env.SUPERGROUP_ID);
        const language = /^[a-z]{2}(?=-|$)/i.exec(admin.language_code || "")?.[0]?.toLowerCase();
        const languages = ["", ...new Set(["zh", "en", language].filter(Boolean))];
        await Promise.all(languages.map(code => registerAdminCommands(env, chatId, code)));
    } catch (error) {
        Logger.warn("telegram_admin_commands_sync_failed", { type: error?.name });
    }
}

function sendGroupReply(msg, env, text, keyboard) {
    const threadId = msg.message_thread_id > 1 ? msg.message_thread_id : undefined;
    return tgCall(env, "sendMessage", withMessageThreadId({
        chat_id: env.SUPERGROUP_ID,
        text,
        link_preview_options: { is_disabled: true },
        ...(keyboard && { reply_markup: { inline_keyboard: keyboard } }),
    }, threadId));
}

async function removeLegacyHelpKeyboard(msg, env) {
    if (msg.sender_chat || msg.from.is_bot || !Number.isSafeInteger(msg.message_id)) return;
    const threadId = msg.message_thread_id > 1 ? msg.message_thread_id : undefined;
    const botId = env.BOT_TOKEN.split(":", 1)[0];
    const key = `ui:help-keyboard:v1:${botId}:${env.SUPERGROUP_ID}:${threadId ?? 1}:${msg.from.id}`;
    if (groupHelpSyncInFlight.has(key)) return;
    const pending = (async () => {
        if (!await env.TOPIC_MAP.get(key)) return;
        const result = await tgCall(env, "sendMessage", withMessageThreadId({
            chat_id: env.SUPERGROUP_ID,
            text: "已关闭旧版自定义键盘。",
            reply_parameters: { message_id: msg.message_id },
            reply_markup: { remove_keyboard: true, selective: true },
        }, threadId), 3500);
        if (result.ok) await env.TOPIC_MAP.delete(key);
        else Logger.warn("telegram_legacy_help_keyboard_removal_failed");
    })();
    groupHelpSyncInFlight.set(key, pending);
    try {
        await pending;
    } catch (error) {
        Logger.warn("telegram_legacy_help_keyboard_removal_failed", { type: error?.name });
    } finally {
        groupHelpSyncInFlight.delete(key);
    }
}

async function showAdminMenu(msg, env, page = "menu", edit = false) {
    const button = (text, action) => ({ text, callback_data: `admin:${action}` });
    const userId = page === "visitor" || page === "topic" || (page === "menu" && !edit)
        ? await findTopicUser(msg.message_thread_id, env)
        : null;
    if (page === "visitor") page = userId ? "topic" : "visitors:list:1";
    let text;
    let keyboard;
    if (page === "menu" || page === "topic" || page === "home") {
        if (userId) {
            text = "👤 访客管理\n\n转发消息给访客。";
            const [record, banned, verified] = await Promise.all([
                safeGetJSON(env, `user:${userId}`), env.TOPIC_MAP.get(`banned:${userId}`), env.TOPIC_MAP.get(`verified:${userId}`),
            ]);
            const conversationAction = record?.closed ? "open" : "close";
            const banAction = banned ? "unban" : "ban";
            const verifyAction = verified === "trusted" ? "reset" : "trust";
            keyboard = [
                [button(`ℹ️ ${TOPIC_MENU_ACTIONS.info}`, "info")],
                [button(`${record?.closed ? "🔓" : "🔒"} ${TOPIC_MENU_ACTIONS[conversationAction]}`, conversationAction)],
                [button(`${banned ? "✅" : "⛔"} ${TOPIC_MENU_ACTIONS[banAction]}`, banAction)],
                [button(`🛡️ ${TOPIC_MENU_ACTIONS[verifyAction]}`, verifyAction)],
                [button("🗑️ 垃圾关键词", "spam")],
                [button("👥 全部访客", "visitors:list:1")],
                [button("↩️ 返回主菜单", "home")],
            ];
        } else {
            text = "主菜单";
            keyboard = ADMIN_MENU_ROWS.map(row => row.map(([label, action]) => button(label, action)));
        }
    } else {
        const [namespace, , ...segments] = page.split(":");
        const module = Object.hasOwn(ADMIN_MODULES, namespace) ? ADMIN_MODULES[namespace] : null;
        const section = segments.join(":");
        const menu = module
            ? await module.page(env, section, { operatorId: msg.from?.id, threadId: msg.message_thread_id })
            : page === "version"
                ? { text: `版本信息\nTelegram Private Chatbot ${VERSION}\n运行环境：Cloudflare Workers`, rows: [[['返回', 'menu']]] }
                : namespace === "visitors" || page === "host"
                    ? await visitorsPage(env, page)
                    : await spamMenuPage(env, page);
        if (!menu) return;
        text = menu.text;
        keyboard = menu.rows.map(row => row.map(([label, action]) =>
            typeof action === "string" ? button(label, action) : { text: label, url: action.url }));
    }
    if (!edit) return sendGroupReply(msg, env, text, keyboard);
    return tgCall(env, "editMessageText", {
        chat_id: env.SUPERGROUP_ID,
        message_id: msg.message_id,
        text,
        link_preview_options: { is_disabled: true },
        reply_markup: { inline_keyboard: keyboard },
    });
}

async function visitorsPage(env, action) {
    const [, subpage, value, previousPage = "1"] = action.split(":");
    const back = [["返回主菜单", "home"]];
    if (subpage === "detail") {
        const userId = Number(value);
        const list = [["返回访客列表", `visitors:list:${Number(previousPage) || 1}`]];
        const record = Number.isSafeInteger(userId) && userId > 0 ? await safeGetJSON(env, `user:${userId}`, null) : null;
        const topicId = Number(record?.thread_id);
        if (!Number.isSafeInteger(topicId) || topicId <= 1) return { text: "这个访客的话题已不存在。", rows: [list, back] };
        const [banned, verified] = await Promise.all([
            env.TOPIC_MAP.get(`banned:${userId}`),
            captcha.isVerified(env, userId),
        ]);
        const text = ["访客信息", record.title || "访客", `用户 ID：${userId}`, `话题 ID：${topicId}`,
            `会话：${record.closed ? "已关闭" : "进行中"}`, `验证：${verified ? "已验证" : "未验证"}`,
            `封禁：${banned ? "已封禁" : "正常"}`].join("\n");
        const url = `https://t.me/c/${env.SUPERGROUP_ID.slice(4)}/${topicId}`;
        return { text, rows: [[["打开访客话题", { url }]], list, back] };
    }

    const pageSize = 8;
    const visitors = (await getAllKeys(env, "user:")).filter(({ name }) => /^user:[1-9]\d*$/.test(name));
    const totalPages = Math.max(1, Math.ceil(visitors.length / pageSize));
    const page = Math.min(totalPages, Math.max(1, Math.floor(Number(value)) || 1));
    const entries = await Promise.all(visitors.slice((page - 1) * pageSize, page * pageSize).map(async ({ name }) => {
        const userId = name.slice("user:".length);
        const record = await safeGetJSON(env, name, null);
        if (!record?.thread_id) return null;
        const nameForButton = Array.from(record.title || "访客").slice(0, 35).join("");
        return [[`${nameForButton} · ${userId}`, `visitors:detail:${userId}:${page}`]];
    }));
    const rows = entries.filter(Boolean);
    const navigation = [];
    if (page > 1) navigation.push(["上一页", `visitors:list:${page - 1}`]);
    if (page < totalPages) navigation.push(["下一页", `visitors:list:${page + 1}`]);
    if (navigation.length) rows.push(navigation);
    rows.push(back);
    const text = rows.length === 1 ? "访客管理\n本页暂无访客话题。" : `访客管理\n第 ${page}/${totalPages} 页，共 ${visitors.length} 位访客。点选访客查看资料或进入话题。`;
    return { text, rows };
}

function spamTopicKey(env) {
    return `spam:topic:${env.SUPERGROUP_ID}`;
}

async function keywordMenuId(keyword) {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(keyword)));
    return Array.from(digest.slice(0, 12), byte => byte.toString(16).padStart(2, "0")).join("");
}

async function spamMenuPage(env, page) {
    const [disabled, keywords] = await Promise.all([env.TOPIC_MAP.get(SPAM_DISABLED_KEY), getSpamKeywords(env)]);
    if (page.startsWith("spam:list:")) {
        const maxPage = Math.max(1, Math.ceil(keywords.length / 10));
        const index = Math.max(1, Math.min(maxPage, Number(page.split(":")[2]) || 1));
        const rows = await Promise.all(keywords.slice((index - 1) * 10, index * 10).map(async word => [[`删除：${word}`, `spam:details:${await keywordMenuId(word)}`]]));
        const movement = [];
        if (index > 1) movement.push(["上一页", `spam:list:${index - 1}`]);
        if (index < maxPage) movement.push(["下一页", `spam:list:${index + 1}`]);
        if (movement.length) rows.push(movement);
        rows.push([["返回", "spam"]]);
        return { text: `垃圾关键词列表（${index}/${maxPage}）\n${keywords.length ? "选择一条关键词进行管理。" : "暂无关键词。"}`, rows };
    }
    if (page.startsWith("spam:details:")) {
        const id = page.slice("spam:details:".length);
        const entry = (await Promise.all(keywords.map(async word => [word, await keywordMenuId(word)]))).find(([, hash]) => id === hash);
        return entry
            ? { text: `垃圾关键词：${entry[0]}`, rows: [[['确认删除', `spam:delete:${id}`]], [['返回列表', 'spam:list:1']]] }
            : { text: "该关键词已不存在。", rows: [[['返回列表', 'spam:list:1']]] };
    }
    if (page === "spam:reset") {
        return { text: "将新建一个垃圾消息话题。原话题和历史消息会保留。", rows: [[['确认重置', 'spam:reset_ok'], ['取消', 'spam']]] };
    }
    return {
        text: `垃圾关键词管理\n过滤状态：${disabled === "1" ? "已暂停" : "已开启"}\n关键词：${keywords.length} 条\n命中的私聊消息进入独立的垃圾话题。`,
        rows: [
            [["添加关键词", "spam:ask:add"], ["查看关键词", "spam:list:1"]],
            [["重置垃圾话题", "spam:reset"], [disabled === "1" ? "启用过滤" : "暂停过滤", disabled === "1" ? "spam_on" : "spam_off"]],
            [["返回", "menu"]],
        ],
    };
}

function adminPromptKey(env, messageId) {
    return `menu:prompt:${env.SUPERGROUP_ID}:${messageId}`;
}

async function withAdminPrompt(env, msg, operation) {
    const threadId = msg.message_thread_id > 1 ? msg.message_thread_id : 1;
    const key = `menu:active-prompt:${env.SUPERGROUP_ID}:${threadId}:${msg.from.id}`;
    const previous = adminPromptOperations.get(key);
    const pending = (previous ? previous.catch(() => {}) : Promise.resolve()).then(() => operation(key));
    adminPromptOperations.set(key, pending);
    try {
        return await pending;
    } finally {
        if (adminPromptOperations.get(key) === pending) adminPromptOperations.delete(key);
    }
}

function deleteAdminPrompt(env, messageId) {
    return tgCall(env, "deleteMessage", { chat_id: env.SUPERGROUP_ID, message_id: messageId });
}

async function closeAdminPrompt(msg, env, expectedId) {
    return withAdminPrompt(env, msg, async key => {
        const active = await safeGetJSON(env, key);
        if (!active || (expectedId && expectedId !== active.messageId)) return false;
        await env.TOPIC_MAP.delete(key);
        await env.TOPIC_MAP.delete(adminPromptKey(env, active.messageId));
        await deleteAdminPrompt(env, active.messageId);
        return true;
    });
}

async function requestAdminInput(query, env, namespace, operation) {
    const msg = { ...query.message, from: query.from };
    const text = namespace === "spam" ? "请回复这条消息，输入一个新的垃圾关键词。发送 /cancel 退出。" : ADMIN_MODULES[namespace]?.prompt?.(operation) || "请回复这条消息完成设置。发送 /cancel 退出。";
    await withAdminPrompt(env, msg, async key => {
        const active = await safeGetJSON(env, key);
        if (active?.namespace === namespace && active.operation === operation) return;
        const result = await sendGroupReply(msg, env, ADMIN_INPUT_TITLE + text, [[{
            text: "取消输入", callback_data: "admin:input:cancel",
        }]]);
        const messageId = result.result?.message_id;
        if (!result.ok || !messageId) return;

        const prompt = { owner: query.from.id, namespace, operation, messageId };
        const value = JSON.stringify(prompt);
        const options = { expirationTtl: ADMIN_PROMPT_TTL_SECONDS };
        await env.TOPIC_MAP.put(adminPromptKey(env, messageId), value, options);
        await env.TOPIC_MAP.put(key, value, options);
        if (active) {
            await env.TOPIC_MAP.delete(adminPromptKey(env, active.messageId));
            await deleteAdminPrompt(env, active.messageId);
        }
    });
}

async function sendAdminResult(msg, env, namespace, result) {
    if (!result) return;
    if (result.text) {
        const keyboard = result.rows?.map(row => row.map(([text, action]) => ({ text, callback_data: `admin:${action}` })));
        await sendGroupReply(msg, env, result.text, keyboard);
    }
    if (result.next) {
        await requestAdminInput({ message: msg, from: msg.from }, env, namespace, result.next);
        return;
    }
    const section = result.section || result.page;
    if (section) await showAdminMenu(msg, env, `${namespace}:page:${section}`);
}

async function consumeAdminInput(msg, env, ctx, command) {
    const reply = msg.reply_to_message;
    const replyId = reply?.message_id;
    if (!replyId) return false;
    const key = adminPromptKey(env, replyId);
    const prompt = await safeGetJSON(env, key, null);
    const ownMessage = reply.from?.is_bot && String(reply.from.id) === env.BOT_TOKEN.split(":", 1)[0]
        && String(reply.chat?.id) === env.SUPERGROUP_ID && !reply.forward_origin;
    const legacyAnnouncement = ownMessage && REMOVED_ANNOUNCEMENT_PROMPTS.has(reply.text);
    if (legacyAnnouncement || (prompt?.namespace === "manage" && prompt.operation === "broadcast")) {
        if (legacyAnnouncement && command?.name !== "delete") {
            ctx.waitUntil(deleteAdminPrompt(env, replyId));
        }
        return !msg.text?.trim().startsWith("/");
    }
    const slash = msg.text?.trim().startsWith("/");
    const legacyInput = ownMessage && reply.text === captcha.prompt("days");
    if (!prompt) {
        if (legacyInput && command?.name !== "delete") ctx.waitUntil(deleteAdminPrompt(env, replyId));
        return !slash && ownMessage && (legacyInput || reply.text?.startsWith(ADMIN_INPUT_TITLE));
    }
    if (command && command.name !== "cancel") {
        if (!prompt.messageId && prompt.owner === msg.from.id && ["help", "menu"].includes(command.name)) {
            await env.TOPIC_MAP.delete(key);
            ctx.waitUntil(deleteAdminPrompt(env, replyId));
        }
        return false;
    }
    if (prompt.owner !== msg.from.id) return true;

    const retired = prompt.messageId ? await closeAdminPrompt(msg, env, replyId) : await withAdminPrompt(env, msg, async () => {
        if (!await env.TOPIC_MAP.get(key)) return false;
        await env.TOPIC_MAP.delete(key);
        await deleteAdminPrompt(env, replyId);
        return true;
    });
    if (!retired) return true;
    if (command?.name === "cancel") {
        await sendGroupReply(msg, env, "已取消操作。");
    } else if (prompt.namespace === "spam") {
        await handleSpamCommand(msg, env, { name: "spamadd", argument: msg.text || "" });
    } else {
        const result = await ADMIN_MODULES[prompt.namespace]?.apply(env, prompt.operation, msg, { operatorId: msg.from.id, threadId: msg.message_thread_id, ctx });
        await sendAdminResult(msg, env, prompt.namespace, result);
    }
    return true;
}

async function handleAdminMenuCallback(query, env, ctx) {
    const msg = { ...query.message, from: query.from };
    if (String(msg?.chat?.id) !== env.SUPERGROUP_ID || !query.from?.id || !(await isAdminUser(env, query.from.id))) {
        await tgCall(env, "answerCallbackQuery", { callback_query_id: query.id, text: "此菜单仅供管理群管理员使用。", show_alert: true });
        return;
    }
    if (REMOVED_ANNOUNCEMENT_BUTTON.test(query.data)) {
        await tgCall(env, "answerCallbackQuery", { callback_query_id: query.id, text: "消息公告功能已移除。" });
        const keyboard = msg.reply_markup?.inline_keyboard;
        if (keyboard) {
            const remaining = keyboard.map(row => row.filter(button => !REMOVED_ANNOUNCEMENT_BUTTON.test(button.callback_data))).filter(row => row.length);
            await tgCall(env, "editMessageReplyMarkup", {
                chat_id: env.SUPERGROUP_ID,
                message_id: msg.message_id,
                reply_markup: { inline_keyboard: remaining },
            });
        }
        return;
    }
    const menuAction = query.data.slice("admin:".length);
    const action = menuAction === "visitors:list:1" && msg.text === "主菜单" ? "visitor" : menuAction;
    await tgCall(env, "answerCallbackQuery", { callback_query_id: query.id });
    if (action === "home" || action === "menu") ctx.waitUntil(ensureAdminCommands(env, query.from));
    const [namespace, type, ...segments] = action.split(":");
    const operation = segments.join(":");
    const module = Object.hasOwn(ADMIN_MODULES, namespace) ? ADMIN_MODULES[namespace] : null;
    if (action === "input:cancel") {
        await closeAdminPrompt(msg, env, msg.message_id);
        return;
    }
    if (type !== "ask") await closeAdminPrompt(msg, env);
    if (action === "cap:preview") {
        const bot = await tgCall(env, "getMe", {});
        const username = bot.result?.username;
        if (!/^[a-z0-9_]+$/i.test(username || "")) {
            await sendGroupReply(msg, env, "无法打开验证码测试，请稍后再试。");
            return;
        }
        await sendGroupReply(msg, env, "在机器人私聊中试答当前验证码。", [[{
            text: "打开验证码测试", url: `https://t.me/${username}?start=${CAPTCHA_TEST_START}`,
        }]]);
    } else if (type === "ask" && (module || namespace === "spam")) {
        await requestAdminInput(query, env, namespace, operation);
    } else if (type === "set" && module) {
        const result = await module.apply(env, operation, undefined, { operatorId: query.from.id, threadId: msg.message_thread_id, messageId: msg.message_id, ctx });
        await sendAdminResult(msg, env, namespace, result);
    } else if ((module && type === "page") || ["menu", "home", "topic", "visitor", "spam", "version", "host", "spam:reset"].includes(action) || /^(spam:(list|details)|visitors:(list|detail)):/.test(action)) {
        await showAdminMenu(msg, env, action, true);
    } else if (namespace === "terminate") {
        const userId = Number(type);
        const threadId = Number(operation);
        if (Number.isSafeInteger(userId) && userId > 0 && Number.isSafeInteger(threadId) && threadId > 1) {
            await terminateTopic(msg, env, userId, threadId);
        }
    } else if (action === "spam:reset_ok") {
        const previous = Number(await env.TOPIC_MAP.get(spamTopicKey(env)));
        const topic = await getSpamTopic(env, previous);
        await sendGroupReply(msg, env, `垃圾话题已更新。新话题 ID：${topic}`);
        await showAdminMenu(msg, env, "spam", true);
    } else if (action.startsWith("spam:delete:")) {
        const id = action.slice("spam:delete:".length);
        const keywords = await getSpamKeywords(env);
        const entry = (await Promise.all(keywords.map(async word => [word, await keywordMenuId(word)]))).find(([, hash]) => hash === id);
        if (entry) await handleSpamCommand(msg, env, { name: "spamdel", argument: entry[0] });
        await showAdminMenu(msg, env, "spam:list:1", true);
    } else if (action === "spam_on" || action === "spam_off") {
        if (action === "spam_on") await env.TOPIC_MAP.delete(SPAM_DISABLED_KEY);
        else await env.TOPIC_MAP.put(SPAM_DISABLED_KEY, "1");
        await showAdminMenu(msg, env, "spam", true);
    } else if (Object.hasOwn(TOPIC_MENU_ACTIONS, action)) {
        await handleAdminReply({ ...msg, from: query.from, text: `/${action}` }, env, ctx);
        if (action !== "info") await showAdminMenu(msg, env, "topic", true);
    }
}

async function handleAdminReply(msg, env, ctx) {
  const threadId = msg.message_thread_id;
  const originalText = (msg.text || "").trim();
  const senderId = msg.from?.id;

  // 仅允许管理员在群内操作与回信，防止任意群成员向用户私聊注入消息
  if (!senderId || !(await isAdminUser(env, senderId))) {
      return;
  }
  const command = originalText === "/" ? { name: "help", argument: "" }
      : originalText.startsWith("/") ? await parseGroupCommand(originalText, env) : null;
  if (await consumeAdminInput(msg, env, ctx, command)) return;

  let text = originalText;
  if (originalText.startsWith("/")) {
      if (!command) return;
      if (command.name === "menu" || command.name === "help") {
          await closeAdminPrompt(msg, env);
          ctx.waitUntil(ensureAdminCommands(env, msg.from));
          await removeLegacyHelpKeyboard(msg, env);
          await showAdminMenu(msg, env, command.name === "help" ? "home" : "menu");
          return;
      }
      if (command.name === "cancel" && await closeAdminPrompt(msg, env)) {
          await sendGroupReply(msg, env, "已取消操作。");
          return;
      }
      if (command.name === "stats" && !command.argument) {
          await sendGroupReply(msg, env, await statsReport(env));
          return;
      }
      if (command.name === "spam" || command.name === "spamadd" || command.name === "spamdel") {
          await handleSpamCommand(msg, env, command);
          return;
      }
      if (command.name === "delete" && !command.argument) {
          const target = msg.reply_to_message?.message_id;
          if (!Number.isSafeInteger(target)) {
              await sendGroupReply(msg, env, "请回复一条群消息，再发送 /delete。");
              return;
          }
          const result = await tgCall(env, "deleteMessage", { chat_id: env.SUPERGROUP_ID, message_id: target });
          await sendGroupReply(msg, env, result.ok ? "已删除所回复的群消息。" : "这条消息无法删除，请检查权限和消息发送时间。");
          return;
      }
      const visitorCommands = ["permissions", "allow", "disallow", "resetpermissions", "r", "setnote", "getnote", "verify", "refresh"];
      if (command.name === "unban" && command.argument) {
          const result = await management.apply(env, `unban:${command.argument}`, undefined, { operatorId: senderId, threadId });
          await sendAdminResult(msg, env, "manage", result);
          return;
      }
      if (command.name === "terminate") {
          const target = command.argument ? Number(command.argument) : await findTopicUser(threadId, env);
          const record = Number.isSafeInteger(target) && target > 0 ? await safeGetJSON(env, `user:${target}`, null) : null;
          if (!record?.thread_id) {
              await sendGroupReply(msg, env, "请在访客话题内发送 /terminate，或指定现有访客的用户 ID。");
              return;
          }
          await sendGroupReply(msg, env, `确认结束用户 ${target} 的对话并删除话题？`, [[{ text: "确认结束", callback_data: `admin:terminate:${target}:${record.thread_id}` }, { text: "取消", callback_data: "admin:menu" }]]);
          return;
      }
      if (!visitorCommands.includes(command.name) && (command.argument || (command.name !== "cleanup" && !Object.hasOwn(TOPIC_MENU_ACTIONS, command.name)))) {
          await sendGroupReply(msg, env, "这条指令无法执行。发送 /menu 查看可用操作。");
          return;
      }
      text = `/${command.name}`;
  }

  // 【修复】允许在任何话题执行 /cleanup 命令
  if (text === "/cleanup") {
      // /cleanup 可能处理较久，使用 waitUntil 防止 webhook 请求超时导致“卡住”
      ctx.waitUntil(handleCleanupCommand(threadId, env));
      return;
  }

  // 优先通过 thread 映射快速反查用户，缺失时再降级全量扫描
  const userId = await findTopicUser(threadId, env);

  // 如果找不到用户，说明可能是在普通话题，或者数据丢失，直接返回
  if (!userId) {
      if (text.startsWith("/")) await sendGroupReply(msg, env, "请在机器人为访客创建的话题中使用这条指令。");
      return;
  }

  // --- 指令区域 ---

  if (["permissions", "allow", "disallow", "resetpermissions"].includes(command?.name)) {
      const result = await visitorSettings.handlePermissionCommand(command, msg, userId, env);
      if (result) await sendGroupReply(msg, env, result);
      return;
  }
  if (command?.name === "r") {
      const result = await management.handleTemplate(command, userId, env);
      if (result?.text) await sendGroupReply(msg, env, result.text);
      return;
  }
  if (command?.name === "setnote" || command?.name === "getnote") {
      const key = `visitor:note:${userId}`;
      if (command.name === "setnote") {
          if (command.argument.length > 1000) {
              await sendGroupReply(msg, env, "话题备注最多 1000 个字符。");
              return;
          }
          if (command.argument) await env.TOPIC_MAP.put(key, command.argument);
          else await env.TOPIC_MAP.delete(key);
          await sendGroupReply(msg, env, command.argument ? "话题备注已保存。" : "话题备注已清除。");
      } else {
          await sendGroupReply(msg, env, `话题备注：${await env.TOPIC_MAP.get(key) || "暂无"}`);
      }
      return;
  }
  if (command?.name === "verify") {
      const setting = command.argument.toLowerCase();
      if (setting === "true" || setting === "false") {
          if (setting === "true") {
              await captcha.saveVerified(env, userId);
              await env.TOPIC_MAP.delete(`needs_verify:${userId}`);
          } else {
              await env.TOPIC_MAP.delete(`verified:${userId}`);
          }
          await sendGroupReply(msg, env, setting === "true" ? "已将用户标记为通过验证。" : "已撤销用户的验证状态。");
      } else {
          await sendGroupReply(msg, env, "用法：/verify true 或 /verify false。");
      }
      return;
  }

  if (text === "/close") {
      const key = `user:${userId}`;
      let rec = await safeGetJSON(env, key, null);
      if (rec) {
          rec.closed = true;
          await env.TOPIC_MAP.put(key, JSON.stringify(rec));
          await tgCall(env, "closeForumTopic", { chat_id: env.SUPERGROUP_ID, message_thread_id: threadId });
          await tgCall(env, "sendMessage", { chat_id: env.SUPERGROUP_ID, message_thread_id: threadId, text: "🚫 **对话已强制关闭**", parse_mode: "Markdown" });
      }
      return;
  }

  if (text === "/open") {
      const key = `user:${userId}`;
      let rec = await safeGetJSON(env, key, null);
      if (rec) {
          rec.closed = false;
          await env.TOPIC_MAP.put(key, JSON.stringify(rec));
          await tgCall(env, "reopenForumTopic", { chat_id: env.SUPERGROUP_ID, message_thread_id: threadId });
          await tgCall(env, "sendMessage", { chat_id: env.SUPERGROUP_ID, message_thread_id: threadId, text: "✅ **对话已恢复**", parse_mode: "Markdown" });
      }
      return;
  }

  if (text === "/reset") {
      await env.TOPIC_MAP.delete(`verified:${userId}`);
      await tgCall(env, "sendMessage", { chat_id: env.SUPERGROUP_ID, message_thread_id: threadId, text: "🔄 **验证重置**", parse_mode: "Markdown" });
      return;
  }

  if (text === "/trust") {
      await env.TOPIC_MAP.put(`verified:${userId}`, "trusted");
      await env.TOPIC_MAP.delete(`needs_verify:${userId}`);
      await tgCall(env, "sendMessage", { chat_id: env.SUPERGROUP_ID, message_thread_id: threadId, text: "🌟 **已设置永久信任**", parse_mode: "Markdown" });
      return;
  }

  if (text === "/ban") {
      await env.TOPIC_MAP.put(`banned:${userId}`, "1");
      await tgCall(env, "sendMessage", { chat_id: env.SUPERGROUP_ID, message_thread_id: threadId, text: "🚫 **用户已封禁**", parse_mode: "Markdown" });
      return;
  }

  if (text === "/unban") {
      await env.TOPIC_MAP.delete(`banned:${userId}`);
      await tgCall(env, "sendMessage", { chat_id: env.SUPERGROUP_ID, message_thread_id: threadId, text: "✅ **用户已解封**", parse_mode: "Markdown" });
      return;
  }

  if (text === "/info" || command?.name === "refresh") {
      const userKey = `user:${userId}`;
      const userRec = await safeGetJSON(env, userKey, null);
      const [verifyStatus, banStatus, note, tag] = await Promise.all([
          captcha.isVerified(env, userId), env.TOPIC_MAP.get(`banned:${userId}`),
          env.TOPIC_MAP.get(`visitor:note:${userId}`), env.TOPIC_MAP.get(`visitor:tag:${userId}`),
      ]);

      const info = [
          "👤 用户信息", `UID: ${userId}`, `Topic ID: ${threadId}`, `话题标题：${userRec?.title || "未知"}`,
          `验证状态：${verifyStatus ? "已验证" : "未验证"}`, `封禁状态：${banStatus ? "已封禁" : "正常"}`,
          `首次联系：${userRec?.createdAt || "未知"}`, `标签：${tag ? `#${tag}` : "暂无"}`, `备注：${note || "暂无"}`,
      ].join("\n");
      const sent = await sendGroupReply(msg, env, info);
      if (command?.name === "refresh" && sent.ok && sent.result?.message_id) {
          await tgCall(env, "pinChatMessage", { chat_id: env.SUPERGROUP_ID, message_id: sent.result.message_id, disable_notification: true });
      }
      return;
  }

  // 转发管理员消息给用户
  if (msg.media_group_id) {
    await handleMediaGroup(msg, env, ctx, { direction: "t2p", targetChat: userId, threadId: undefined });
    return;
  }
  const sent = await tgCall(env, "copyMessage", { chat_id: userId, from_chat_id: env.SUPERGROUP_ID, message_id: msg.message_id });
  if (sent.ok) {
      ctx.waitUntil(recordDelivery(env, "sent", userId, msg.message_id));
      ctx.waitUntil(ackDelivery(env, env.SUPERGROUP_ID, msg.message_id));
  }
}

// ---------------- 私聊垃圾消息过滤 ----------------

function normalizeSpamText(text) {
    return text.normalize("NFKC").replace(/\p{Cf}/gu, "").replace(/\s+/g, " ").trim().toLowerCase();
}

async function getSpamKeywords(env) {
    const cached = spamKeywordCache.get(env.TOPIC_MAP);
    if (cached && cached.expires > Date.now()) return cached.keywords;
    const keywords = new Set(DEFAULT_SPAM_KEYWORDS);
    for (const { metadata } of await getAllKeys(env, SPAM_RULE_PREFIX)) {
        if (!metadata?.keyword) continue;
        if (metadata.enabled) keywords.add(metadata.keyword);
        else keywords.delete(metadata.keyword);
    }
    const result = [...keywords].sort();
    spamKeywordCache.set(env.TOPIC_MAP, { expires: Date.now() + 30000, keywords: result });
    return result;
}

async function handleSpamCommand(msg, env, { name, argument }) {
    if (name === "spam") {
        await showAdminMenu(msg, env, "spam");
        return;
    }
    const keyword = normalizeSpamText(argument);
    if (!keyword || keyword.length > 40) {
        await sendGroupReply(msg, env, `用法：/${name} 关键词（最多 40 个字符）。`);
        return;
    }
    const add = name === "spamadd";
    const key = SPAM_RULE_PREFIX + encodeURIComponent(keyword);
    const keywords = await getSpamKeywords(env);
    if (keywords.includes(keyword) === add) {
        await sendGroupReply(msg, env, add ? "该关键词已存在。" : "没有这条关键词。");
        return;
    }
    if (add || DEFAULT_SPAM_KEYWORDS.includes(keyword)) {
        await env.TOPIC_MAP.put(key, add ? "1" : "0", { metadata: { keyword, enabled: add } });
    } else {
        await env.TOPIC_MAP.delete(key);
    }
    spamKeywordCache.delete(env.TOPIC_MAP);
    await sendGroupReply(msg, env, `已${add ? "添加" : "删除"}垃圾关键词：${keyword}`);
}

async function getSpamTopic(env, staleThreadId) {
    const key = spamTopicKey(env);
    let pending = spamTopicInFlight.get(key);
    if (!pending) {
        pending = (async () => {
            const saved = Number(await env.TOPIC_MAP.get(key));
            if (saved > 1 && saved !== staleThreadId) return saved;
            const created = await tgCall(env, "createForumTopic", { chat_id: env.SUPERGROUP_ID, name: "垃圾消息" });
            const threadId = created.result?.message_thread_id;
            if (!created.ok || !(threadId > 1)) throw new Error("无法创建垃圾消息话题");
            await env.TOPIC_MAP.put(key, String(threadId));
            return threadId;
        })();
        spamTopicInFlight.set(key, pending);
    }
    try {
        return await pending;
    } finally {
        if (spamTopicInFlight.get(key) === pending) spamTopicInFlight.delete(key);
    }
}

async function filterSpamMessage(msg, env) {
    const parts = [msg.text || msg.caption || ""];
    for (const entity of msg.entities || msg.caption_entities || []) {
        if (entity.type === "text_link" && entity.url) parts.push(entity.url);
    }
    const text = normalizeSpamText(parts.join(" "));
    if (!text || (await env.TOPIC_MAP.get(SPAM_DISABLED_KEY)) === "1") return false;
    const keywords = await getSpamKeywords(env).catch(() => {
        Logger.warn("spam_keywords_unavailable");
        return spamKeywordCache.get(env.TOPIC_MAP)?.keywords ?? DEFAULT_SPAM_KEYWORDS;
    });
    if (!keywords.some(keyword => text.includes(keyword))) return false;

    try {
        const forward = (threadId) => tgCall(env, "forwardMessage", {
            chat_id: env.SUPERGROUP_ID,
            from_chat_id: msg.chat.id,
            message_id: msg.message_id,
            message_thread_id: threadId,
            disable_notification: true,
        });
        let threadId = await getSpamTopic(env);
        let result = await forward(threadId);
        if (!result.ok && /message thread not found/i.test(result.description || "")) {
            threadId = await getSpamTopic(env, threadId);
            result = await forward(threadId);
        }
        if (result.ok && result.result?.message_thread_id !== threadId) {
            if (Number.isSafeInteger(result.result?.message_id)) {
                await tgCall(env, "deleteMessage", { chat_id: env.SUPERGROUP_ID, message_id: result.result.message_id });
            }
            Logger.warn("spam_routed_to_wrong_topic");
        } else if (!result.ok) {
            Logger.warn("spam_archive_failed", { code: result.error_code });
        }
    } catch (error) {
        Logger.error("spam_filter_archive_failed", error);
    }
    return true;
}

async function terminateTopic(msg, env, userId, threadId) {
    const key = `user:${userId}`;
    const record = await safeGetJSON(env, key, null);
    if (Number(record?.thread_id) !== threadId) {
        await sendGroupReply(msg, env, "对话已变更，请重新打开确认菜单。");
        return;
    }
    const deletion = await tgCall(env, "deleteForumTopic", { chat_id: env.SUPERGROUP_ID, message_thread_id: threadId });
    if (!deletion.ok && !isTopicMissingOrDeleted(deletion.description)) {
        await sendGroupReply(msg, env, "无法删除这个访客话题，请检查机器人的管理权限。");
        return;
    }
    await Promise.all([key, `thread:${threadId}`, `thread_ok:${threadId}`, `retry:${userId}`].map(item => env.TOPIC_MAP.delete(item)));
    threadHealthCache.delete(threadId);
    await sendGroupReply({}, env, `已结束用户 ${userId} 的对话。`);
}

async function statisticsDay(env) {
    const timeZone = await visitorSettings.getTimezone(env);
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts();
    const date = Object.fromEntries(parts.map(part => [part.type, part.value]));
    return `${date.year}-${date.month}-${date.day}`;
}

async function recordDelivery(env, direction, userId, messageId) {
    try {
        const date = await statisticsDay(env);
        await env.TOPIC_MAP.put(`stats:${date}:${direction}:${userId}:${messageId}`, "1", { expirationTtl: 172800 });
    } catch {
        Logger.warn("delivery_statistics_unavailable");
    }
}

async function ackDelivery(env, chatId, messageId) {
    try {
        const base = { chat_id: chatId, message_id: messageId };
        const result = await tgCall(env, "setMessageReaction", { ...base, reaction: [{ type: "emoji", emoji: "❤" }] }, 4000);
        if (!result.ok) return;
        await new Promise(resolve => setTimeout(resolve, 3000));
        await tgCall(env, "setMessageReaction", { ...base, reaction: [] }, 4000);
    } catch {
        Logger.debug("message_reaction_unavailable");
    }
}

async function statsReport(env) {
    const today = await statisticsDay(env);
    const receivedPrefix = `stats:${today}:received:`;
    const [users, verified, banned, received, sent, media] = await Promise.all([
        getAllKeys(env, "user:"), getAllKeys(env, "verified:"), getAllKeys(env, "banned:"),
        getAllKeys(env, receivedPrefix), getAllKeys(env, `stats:${today}:sent:`), getAllKeys(env, "mg:"),
    ]);
    const active = new Set(received.map(({ name }) => name.slice(receivedPrefix.length).split(":")[0]));
    const newUsers = users.filter(({ metadata }) => metadata?.createdDay === today).length;
    return ["机器人统计", `访客 ${users.length} 位`, `今日新增 ${newUsers} 位，活跃 ${active.size} 位`,
        `今日收到 ${received.length} 条，回复 ${sent.length} 条`, `验证记录 ${verified.length} 条，封禁 ${banned.length} 位`, `待发送媒体组 ${media.length} 个`].join("\n");
}

// ---------------- 验证模块 (纯本地) ----------------

function pendingMessageData(msg) {
    if (!msg) return {};
    return { text: msg.text, caption: msg.caption };
}

function legacyChallenge() {
    const question = LOCAL_QUESTIONS[secureRandomInt(0, LOCAL_QUESTIONS.length)];
    return {
        question: question.question,
        correct: question.correct_answer,
        options: shuffleArray([...question.incorrect_answers, question.correct_answer]),
        columns: CONFIG.BUTTON_COLUMNS,
    };
}

async function sendVerificationChallenge(userId, env, pendingMsgId, originalMessage) {
    // 【修复 #1】检查是否已有进行中的验证
    const existingChallenge = await env.TOPIC_MAP.get(`user_challenge:${userId}`);
    if (existingChallenge) {
        // 有正在进行的验证：仅将新消息加入待发送队列，避免重复下发题目/触发验证限速
        const chalKey = `chal:${existingChallenge}`;
        const state = await safeGetJSON(env, chalKey, null);

        // KV 可能存在不一致/过期：自愈清理后重新下发
        if (!state || state.userId !== userId) {
            await env.TOPIC_MAP.delete(`user_challenge:${userId}`);
        } else {
            if (pendingMsgId) {
                let pendingIds = [];
                if (Array.isArray(state.pending_ids)) {
                    pendingIds = state.pending_ids.slice();
                } else if (state.pending) {
                    pendingIds = [state.pending];
                }

                if (!pendingIds.includes(pendingMsgId)) {
                    pendingIds.push(pendingMsgId);
                    if (pendingIds.length > CONFIG.PENDING_MAX_MESSAGES) {
                        pendingIds = pendingIds.slice(pendingIds.length - CONFIG.PENDING_MAX_MESSAGES);
                    }
                    state.pending_ids = pendingIds;
                    const messages = { ...state.messages, [pendingMsgId]: pendingMessageData(originalMessage) };
                    state.messages = Object.fromEntries(pendingIds.flatMap(id => messages[id] ? [[id, messages[id]]] : []));
                    delete state.pending;
                    await env.TOPIC_MAP.put(chalKey, JSON.stringify(state), { expirationTtl: CONFIG.VERIFY_EXPIRE_SECONDS });
                }
            }
            Logger.debug('verification_duplicate_skipped', { userId, verifyId: existingChallenge, hasPending: !!pendingMsgId });
            return;
        }
    }

    // 验证请求速率限制：仅在需要创建新挑战时检查
    const verifyLimit = await checkRateLimit(userId, env, 'verify', CONFIG.RATE_LIMIT_VERIFY, 300);
    if (!verifyLimit.allowed) {
        await tgCall(env, "sendMessage", {
            chat_id: userId,
            text: "⚠️ 验证请求过于频繁，请5分钟后再试。"
        });
        return;
    }

    const challenge = legacyChallenge();

    // 【修复 #9】使用加密安全的ID生成
    const verifyId = secureRandomId(CONFIG.VERIFY_ID_LENGTH);

    // 【修复 #6】使用答案索引而非文本，避免截断问题
    const answerIndex = challenge.options.indexOf(challenge.correct);

    const state = {
        answerIndex: answerIndex,      // 存储索引
        options: challenge.options,     // 存储完整选项列表
        pending_ids: pendingMsgId ? [pendingMsgId] : [],
        messages: pendingMsgId ? { [pendingMsgId]: pendingMessageData(originalMessage) } : {},
        userId: userId                  // 添加用户ID验证
    };

    await env.TOPIC_MAP.put(`chal:${verifyId}`, JSON.stringify(state), { expirationTtl: CONFIG.VERIFY_EXPIRE_SECONDS });

    // 【修复 #1】标记用户正在验证中
    await env.TOPIC_MAP.put(`user_challenge:${userId}`, verifyId, { expirationTtl: CONFIG.VERIFY_EXPIRE_SECONDS });

    Logger.info('verification_sent', {
        userId,
        verifyId,
        question: challenge.question,
        pendingCount: state.pending_ids.length
    });

    // 【修复 #6】按钮使用索引而非文本
    const buttons = challenge.options.map((opt, idx) => ({
        text: opt,
        callback_data: `verify:${verifyId}:${idx}`  // 使用索引
    }));

    const keyboard = [];
    for (let i = 0; i < buttons.length; i += CONFIG.BUTTON_COLUMNS) {
        keyboard.push(buttons.slice(i, i + CONFIG.BUTTON_COLUMNS));
    }

    await tgCall(env, "sendMessage", {
        chat_id: userId,
        text: `🛡️ **人机验证**\n\n${challenge.question}\n\n请点击下方按钮回答 (回答正确后将自动发送您刚才的消息)。`,
        parse_mode: "Markdown",
        reply_markup: { inline_keyboard: keyboard }
    });
}

async function handleCallbackQuery(query, env, ctx) {
    try {
        const data = query.data;
        if (!data.startsWith("verify:")) return;

        const parts = data.split(":");
        if (parts.length !== 3) return;

        const verifyId = parts[1];
        const selectedIndex = parseInt(parts[2]);  // 【修复 #6】用户选择的索引
        const userId = query.from.id;

        const stateStr = await env.TOPIC_MAP.get(`chal:${verifyId}`);
        if (!stateStr) {
            await tgCall(env, "answerCallbackQuery", {
                callback_query_id: query.id,
                text: "❌ 验证已过期，请重发消息",
                show_alert: true
            });
            return;
        }

        let state;
        try {
            state = JSON.parse(stateStr);
        } catch(e) {
             await tgCall(env, "answerCallbackQuery", {
                 callback_query_id: query.id,
                 text: "❌ 数据错误",
                 show_alert: true
             });
             return;
        }

        // 【修复 #1】验证用户ID匹配
        if (state.userId && state.userId !== userId) {
            await tgCall(env, "answerCallbackQuery", {
                callback_query_id: query.id,
                text: "❌ 无效的验证",
                show_alert: true
            });
            return;
        }

        // 【修复 #6】验证索引有效性
        if (isNaN(selectedIndex) || selectedIndex < 0 || selectedIndex >= state.options.length) {
            await tgCall(env, "answerCallbackQuery", {
                callback_query_id: query.id,
                text: "❌ 无效选项",
                show_alert: true
            });
            return;
        }

        if (selectedIndex === state.answerIndex) {
            await tgCall(env, "answerCallbackQuery", {
                callback_query_id: query.id,
                text: "✅ 验证通过"
            });

            Logger.info('verification_passed', {
                userId,
                verifyId,
                selectedOption: state.options[selectedIndex]
            });

            await captcha.saveVerified(env, userId);

            // 【修复 #1】清理所有相关挑战
            await env.TOPIC_MAP.delete(`chal:${verifyId}`);
            await env.TOPIC_MAP.delete(`user_challenge:${userId}`);

            await tgCall(env, "editMessageText", {
                chat_id: userId,
                message_id: query.message.message_id,
                text: "✅ **验证成功**\n\n您现在可以自由对话了。",
                parse_mode: "Markdown"
            });

            const hasPending = (Array.isArray(state.pending_ids) && state.pending_ids.length > 0) || !!state.pending;
            if (hasPending) {
                try {
                    let pendingIds = [];
                    if (Array.isArray(state.pending_ids)) {
                        pendingIds = state.pending_ids.slice();
                    } else if (state.pending) {
                        pendingIds = [state.pending];
                    }

                    // 限制一次性转发量，避免用户恶意堆积导致执行超时
                    if (pendingIds.length > CONFIG.PENDING_MAX_MESSAGES) {
                        pendingIds = pendingIds.slice(pendingIds.length - CONFIG.PENDING_MAX_MESSAGES);
                    }

                    let forwardedCount = 0;
                    for (const pendingId of pendingIds) {
                        if (!pendingId) continue;
                        const forwardedKey = `forwarded:${userId}:${pendingId}`;
                        const alreadyForwarded = await env.TOPIC_MAP.get(forwardedKey);
                        if (alreadyForwarded) {
                            Logger.info('message_forward_duplicate_skipped', { userId, messageId: pendingId });
                            continue;
                        }

                        const fakeMsg = {
                            ...state.messages?.[pendingId],
                            message_id: pendingId,
                            chat: { id: userId, type: "private" },
                            from: query.from,
                        };

                        if (await visitorSettings.checkPermissions(fakeMsg, env) && !(await filterSpamMessage(fakeMsg, env)) && await deliverVisitorMessage(fakeMsg, userId, `user:${userId}`, env, ctx)) {
                            await env.TOPIC_MAP.put(forwardedKey, "1", { expirationTtl: 3600 });
                            forwardedCount++;
                        }
                    }

                    if (forwardedCount > 0) {
                        await tgCall(env, "sendMessage", {
                            chat_id: userId,
                            text: `📩 刚才的 ${forwardedCount} 条消息已帮您送达。`
                        });
                    }
                } catch (e) {
                    Logger.error('pending_message_forward_failed', e, { userId });
                    await tgCall(env, "sendMessage", {
                        chat_id: userId,
                        text: "⚠️ 自动发送失败，请重新发送您的消息。"
                    });
                }
            }
        } else {
            Logger.info('verification_failed', {
                userId,
                verifyId,
                selectedIndex,
                correctIndex: state.answerIndex
            });

            await tgCall(env, "answerCallbackQuery", {
                callback_query_id: query.id,
                text: "❌ 答案错误",
                show_alert: true
            });
        }
    } catch (e) {
        Logger.error('callback_query_error', e, {
            userId: query.from?.id,
            callbackData: query.data
        });
        await tgCall(env, "answerCallbackQuery", {
            callback_query_id: query.id,
            text: `⚠️ 系统错误，请重试`,
            show_alert: true
        });
    }
}

// ---------------- 辅助函数 ----------------

/**
 * 【修复 #8】批量清理命令处理函数（优化并发性能）
 *
 * 功能说明：
 * 1. 检查所有用户的话题记录
 * 2. 找出话题ID已不存在（被删除）的用户
 * 3. 删除这些用户的KV存储记录和验证状态
 * 4. 让他们下次发消息时重新验证并创建新话题
 *
 * 使用场景：
 * - 管理员手动删除了多个用户话题后
 * - 需要批量重置这些用户的状态
 *
 * @param {number} threadId - 当前话题ID（通常在General话题中调用）
 * @param {object} env - 环境变量对象
 */
async function handleCleanupCommand(threadId, env) {
    const lockKey = "cleanup:lock";
    const locked = await env.TOPIC_MAP.get(lockKey);
    if (locked) {
        await tgCall(env, "sendMessage", withMessageThreadId({
            chat_id: env.SUPERGROUP_ID,
            text: "⏳ **已有清理任务正在运行，请稍后再试。**",
            parse_mode: "Markdown"
        }, threadId));
        return;
    }

    await env.TOPIC_MAP.put(lockKey, "1", { expirationTtl: CONFIG.CLEANUP_LOCK_TTL_SECONDS });

    // 发送处理中的消息
    await tgCall(env, "sendMessage", withMessageThreadId({
        chat_id: env.SUPERGROUP_ID,
        text: "🔄 **正在扫描需要清理的用户...**",
        parse_mode: "Markdown"
    }, threadId));

    let cleanedCount = 0;
    let errorCount = 0;
    const cleanedUsers = [];
    let scannedCount = 0;

    try {
        // 逐页扫描，避免一次性拉取全部 keys 导致超时/内存膨胀
        let cursor = undefined;
        do {
            const result = await env.TOPIC_MAP.list({ prefix: "user:", cursor });
            const names = (result.keys || []).map(k => k.name);
            scannedCount += names.length;

            // 批量并发处理（限制并发数）
            for (let i = 0; i < names.length; i += CONFIG.CLEANUP_BATCH_SIZE) {
                const batch = names.slice(i, i + CONFIG.CLEANUP_BATCH_SIZE);

                const results = await Promise.allSettled(
                    batch.map(async (name) => {
                        const rec = await safeGetJSON(env, name, null);
                    if (!rec || !rec.thread_id) return null;

                    const userId = name.slice(5);
                    const topicThreadId = rec.thread_id;

                    // 检测话题是否存在：尝试向话题发送测试消息
                    const probe = await probeForumThread(env, topicThreadId, {
                        userId,
                        reason: "cleanup_check",
                        doubleCheckOnMissingThreadId: false
                    });

                    // cleanup 要求更保守：仅在明确缺失/重定向时清理，避免误删有效记录
                    if (probe.status === "redirected" || probe.status === "missing") {
                            await env.TOPIC_MAP.delete(name);
                            await env.TOPIC_MAP.delete(`verified:${userId}`);
                            await env.TOPIC_MAP.delete(`thread:${topicThreadId}`);

                            return {
                                userId,
                                threadId: topicThreadId,
                                title: rec.title || "未知"
                            };
                    } else if (probe.status === "probe_invalid") {
                        Logger.warn('cleanup_probe_invalid_message', {
                            userId,
                            threadId: topicThreadId,
                            errorDescription: probe.description
                        });
                    } else if (probe.status === "unknown_error") {
                        Logger.warn('cleanup_probe_failed_unknown', {
                            userId,
                            threadId: topicThreadId,
                            errorDescription: probe.description
                        });
                    } else if (probe.status === "missing_thread_id") {
                        Logger.warn('cleanup_probe_missing_thread_id', { userId, threadId: topicThreadId });
                    }

                    return null;
                })
            );

            // 处理结果
            results.forEach(result => {
                if (result.status === 'fulfilled' && result.value) {
                    cleanedCount++;
                    cleanedUsers.push(result.value);
                    Logger.info('cleanup_user', {
                        userId: result.value.userId,
                        threadId: result.value.threadId
                    });
                } else if (result.status === 'rejected') {
                    errorCount++;
                    Logger.error('cleanup_batch_error', result.reason);
                }
            });

                // 防止速率限制
                if (i + CONFIG.CLEANUP_BATCH_SIZE < names.length) {
                    await new Promise(r => setTimeout(r, 600));
                }
            }

            cursor = result.list_complete ? undefined : result.cursor;

            // 在分页之间让出时间片，降低单次执行压力
            if (cursor) {
                await new Promise(r => setTimeout(r, 200));
            }
        } while (cursor);

        // 生成并发送清理报告
        let reportText = `✅ **清理完成**\n\n`;
        reportText += `📊 **统计信息**\n`;
        reportText += `- 扫描用户数: ${scannedCount}\n`;
        reportText += `- 已清理用户数: ${cleanedCount}\n`;
        reportText += `- 错误数: ${errorCount}\n\n`;

        if (cleanedCount > 0) {
            reportText += `🗑️ **已清理的用户** (话题已删除):\n`;
            for (const user of cleanedUsers.slice(0, CONFIG.MAX_CLEANUP_DISPLAY)) {
                reportText += `- UID: \`${user.userId}\` | 话题: ${user.title}\n`;
            }
            if (cleanedUsers.length > CONFIG.MAX_CLEANUP_DISPLAY) {
                reportText += `\n...(还有 ${cleanedUsers.length - CONFIG.MAX_CLEANUP_DISPLAY} 个用户)\n`;
            }
            reportText += `\n💡 这些用户下次发消息时将重新进行人机验证并创建新话题。`;
        } else {
            reportText += `✨ 没有发现需要清理的用户记录。`;
        }

        Logger.info('cleanup_completed', {
            cleanedCount,
            errorCount,
            totalUsers: scannedCount
        });

        await tgCall(env, "sendMessage", withMessageThreadId({
            chat_id: env.SUPERGROUP_ID,
            text: reportText,
            parse_mode: "Markdown"
        }, threadId));

    } catch (e) {
        Logger.error('cleanup_failed', e, { threadId });
        await tgCall(env, "sendMessage", withMessageThreadId({
            chat_id: env.SUPERGROUP_ID,
            text: `❌ **清理过程出错**\n\n错误信息: \`${e.message}\``,
            parse_mode: "Markdown"
        }, threadId));
    } finally {
        await env.TOPIC_MAP.delete(lockKey);
    }
}

// ---------------- 其他辅助函数 ----------------

// 为话题建立 thread->user 映射，避免管理员命令时全量 KV 反查
async function createTopic(from, key, env, userId) {
    const title = buildTopicTitle(from);
    if (!env.SUPERGROUP_ID.toString().startsWith("-100")) throw new Error("SUPERGROUP_ID必须以-100开头");
    const res = await tgCall(env, "createForumTopic", { chat_id: env.SUPERGROUP_ID, name: title });
    if (!res.ok) throw new Error(`创建话题失败: ${res.description}`);
    const rec = { thread_id: res.result.message_thread_id, title, closed: false, createdAt: new Date().toISOString() };
    await env.TOPIC_MAP.put(key, JSON.stringify(rec), { metadata: { createdDay: await statisticsDay(env) } });
    if (userId) {
        await env.TOPIC_MAP.put(`thread:${rec.thread_id}`, String(userId));
    }
    return rec;
}

// 【修复 #2】更新话题状态 - 修复异步操作未等待
async function updateThreadStatus(threadId, isClosed, env) {
    try {
        const mappedUser = await env.TOPIC_MAP.get(`thread:${threadId}`);
        if (mappedUser) {
            const userKey = `user:${mappedUser}`;
            const rec = await safeGetJSON(env, userKey, null);
            if (rec && Number(rec.thread_id) === Number(threadId)) {
                rec.closed = isClosed;
                await env.TOPIC_MAP.put(userKey, JSON.stringify(rec));
                Logger.info('thread_status_updated', { threadId, isClosed, updatedCount: 1 });
                return;
            }

            // 映射失效：清理后降级全量扫描
            await env.TOPIC_MAP.delete(`thread:${threadId}`);
        }

        const allKeys = await getAllKeys(env, "user:");
        const updates = [];

        for (const { name } of allKeys) {
            const rec = await safeGetJSON(env, name, null);
            if (rec && Number(rec.thread_id) === Number(threadId)) {
                rec.closed = isClosed;
                updates.push(env.TOPIC_MAP.put(name, JSON.stringify(rec)));
            }
        }

        await Promise.all(updates);
        Logger.info('thread_status_updated', { threadId, isClosed, updatedCount: updates.length });
    } catch (e) {
        Logger.error('thread_status_update_failed', e, { threadId, isClosed });
        throw e;
    }
}

// 改进的话题标题构建（清理特殊字符）
function buildTopicTitle(from) {
  const firstName = (from.first_name || "").trim().substring(0, CONFIG.MAX_NAME_LENGTH);
  const lastName = (from.last_name || "").trim().substring(0, CONFIG.MAX_NAME_LENGTH);

  // 清理 username
  let username = "";
  if (from.username) {
      username = from.username
          .replace(/[^\w]/g, '')  // 只保留字母数字下划线
          .substring(0, 20);
  }

  // 移除控制字符和换行符
  const cleanName = (firstName + " " + lastName)
      .replace(/[\u0000-\u001F\u007F-\u009F]/g, '')
      .replace(/\s+/g, ' ')
      .trim();

  const name = cleanName || "User";
  const usernameStr = username ? ` @${username}` : "";

  // Telegram 话题标题最大长度为 128 字符
  const title = (name + usernameStr).substring(0, CONFIG.MAX_TITLE_LENGTH);

  return title;
}

// 改进的 Telegram API 调用（添加超时和 HTTPS 强制）
async function tgCall(env, method, body, timeout = CONFIG.API_TIMEOUT_MS) {
  let base = env.API_BASE || "https://api.telegram.org";

  // 【修复 #20】强制 HTTPS
  if (base.startsWith("http://")) {
      Logger.warn('api_http_upgraded', { originalBase: base });
      base = base.replace("http://", "https://");
  }

  // 验证 URL 格式
  try {
      new URL(`${base}/test`);
  } catch (e) {
      Logger.error('api_base_invalid', e, { base });
      base = "https://api.telegram.org";
  }

  // 【修复 #13】添加超时控制
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeout);

  try {
      const resp = await fetch(`${base}/bot${env.BOT_TOKEN}/${method}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
          signal: controller.signal
      });

      clearTimeout(timeoutId);

      if (!resp.ok && resp.status >= 500) {
          Logger.warn('telegram_api_server_error', {
              method,
              status: resp.status
          });
      }

      const result = await resp.json();

      // 记录速率限制
      if (!result.ok && result.description && result.description.includes('Too Many Requests')) {
          const retryAfter = result.parameters?.retry_after || 5;
          Logger.warn('telegram_api_rate_limit', {
              method,
              retryAfter
          });
      }

      return result;
  } catch (e) {
      clearTimeout(timeoutId);

      if (e.name === 'AbortError') {
          Logger.error('telegram_api_timeout', e, { method, timeout });
          return { ok: false, description: 'Request timeout' };
      }

      Logger.error('telegram_api_failed', e, { method });
      throw e;
  }
}

async function handleMediaGroup(msg, env, ctx, { direction, targetChat, threadId }) {
    const groupId = msg.media_group_id;
    const key = `mg:${direction}:${groupId}`;
    const item = extractMedia(msg);
    if (!item) {
        await tgCall(env, "copyMessage", withMessageThreadId({
            chat_id: targetChat,
            from_chat_id: msg.chat.id,
            message_id: msg.message_id
        }, threadId));
        return;
    }
    let rec = await safeGetJSON(env, key, null);
    if (!rec) rec = { direction, targetChat, threadId: (threadId === null ? undefined : threadId), items: [], last_ts: Date.now() };
    rec.items.push({ ...item, msg_id: msg.message_id });
    rec.last_ts = Date.now();
    await env.TOPIC_MAP.put(key, JSON.stringify(rec), { expirationTtl: CONFIG.MEDIA_GROUP_EXPIRE_SECONDS });
    ctx.waitUntil(delaySend(env, key, rec.last_ts));
}

// 【修复 #15, #19】改进的媒体提取（支持更多类型，不修改原数组）
function extractMedia(msg) {
    // 图片
    if (msg.photo && msg.photo.length > 0) {
        const highestResolution = msg.photo[msg.photo.length - 1];  // 不使用 pop()
        return {
            type: "photo",
            id: highestResolution.file_id,
            cap: msg.caption || ""
        };
    }

    // 视频
    if (msg.video) {
        return {
            type: "video",
            id: msg.video.file_id,
            cap: msg.caption || ""
        };
    }

    // 文档
    if (msg.document) {
        return {
            type: "document",
            id: msg.document.file_id,
            cap: msg.caption || ""
        };
    }

    // 音频
    if (msg.audio) {
        return {
            type: "audio",
            id: msg.audio.file_id,
            cap: msg.caption || ""
        };
    }

    // 动图
    if (msg.animation) {
        return {
            type: "animation",
            id: msg.animation.file_id,
            cap: msg.caption || ""
        };
    }

    // 语音和视频消息不支持 media group
    return null;
}

// 【修复 #21】实现媒体组清理
async function flushExpiredMediaGroups(env, now) {
    try {
        const prefix = "mg:";
        const allKeys = await getAllKeys(env, prefix);
        let deletedCount = 0;

        for (const { name } of allKeys) {
            const rec = await safeGetJSON(env, name, null);
            if (rec && rec.last_ts && (now - rec.last_ts > 300000)) { // 超过 5 分钟
                await env.TOPIC_MAP.delete(name);
                deletedCount++;
            }
        }

        if (deletedCount > 0) {
            Logger.info('media_groups_cleaned', { deletedCount });
        }
    } catch (e) {
        Logger.error('media_group_cleanup_failed', e);
    }
}

// 【修复 #12, #28】改进媒体组延迟发送
async function delaySend(env, key, ts) {
    await new Promise(r => setTimeout(r, CONFIG.MEDIA_GROUP_DELAY_MS));

    const rec = await safeGetJSON(env, key, null);

    if (rec && rec.last_ts === ts) {
        // 验证媒体数组
        if (!rec.items || rec.items.length === 0) {
            Logger.warn('media_group_empty', { key });
            await env.TOPIC_MAP.delete(key);
            return;
        }

        const media = rec.items.map((it, i) => {
            if (!it.type || !it.id) {
                Logger.warn('media_group_invalid_item', { key, item: it });
                return null;
            }
            // 【修复 #28】限制 caption 长度
            const caption = i === 0 ? (it.cap || "").substring(0, 1024) : "";
            return { 
                type: it.type,
                media: it.id,
                caption
            };
        }).filter(Boolean);  // 过滤掉无效项

        if (media.length > 0) {
            try {
                const result = await tgCall(env, "sendMediaGroup", withMessageThreadId({
                    chat_id: rec.targetChat,
                    media
                }, rec.threadId));

                if (!result.ok) {
                    Logger.error('media_group_send_failed', result.description, {
                        key,
                        mediaCount: media.length
                    });
                } else {
                    Logger.info('media_group_sent', {
                        key,
                        mediaCount: media.length,
                        targetChat: rec.targetChat
                    });
                }
            } catch (e) {
                Logger.error('media_group_send_exception', e, { key });
            }
        }

        await env.TOPIC_MAP.delete(key);
    }
}
