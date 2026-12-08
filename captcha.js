const SETTINGS_KEY = "settings:captcha";
const CHALLENGE_SECONDS = 300;
const MAX_PENDING_MESSAGES = 10;
const DAY_MS = 86400000;
const PREVIEW_HEADING = "验证码测试\n";
const METHODS = {
    legacy: "原项目选择题",
    math: "数学题验证",
    button: "按钮验证",
    emoji: "Emoji 验证",
    qa: "自定义问答",
    sticker: "贴纸验证",
    tguard: "TGuard 验证",
};
const EMOJIS = ["🍎", "🍌", "🍉", "🍒", "🥝", "🐱", "🐶", "🌻", "🐢", "⭐", "🚀", "🎈"];
const PROMPTS = {
    days: "请输入有效期天数，0 表示永久有效。",
    qaadd: "第一行发送问题，第二行发送答案。多个答案可用 | 分隔。",
    stickerfile: "请发送一张作为验证目标的贴纸。",
    tguardurl: "请输入 TGuard 的 HTTPS API 地址，发送 - 清除菜单中保存的地址。",
};

function defaultSettings() {
    return { methods: ["legacy"], days: 30, questions: [], sticker: { mode: "any" } };
}

function normalizeAnswer(answer) {
    return String(answer ?? "").normalize("NFKC").trim().toLowerCase();
}

function challengeKey(userId) {
    return `captcha:challenge:${userId}`;
}

function previewKey(userId) {
    return `captcha:preview:${userId}`;
}

function pendingPrefix(userId, challengeId) {
    return `captcha:pending:${userId}:${challengeId}:`;
}

function snapshotMessage(message) {
    if (!message) return undefined;
    const fields = ["text", "entities", "caption", "caption_entities", "media_group_id", "photo", "video", "document", "audio", "animation", "sticker", "voice", "video_note"];
    return Object.fromEntries(fields.filter(field => message[field] !== undefined).map(field => [field, message[field]]));
}

function safeHttpsUrl(value) {
    try {
        const url = new URL(value);
        const host = url.hostname.toLowerCase();
        const publicHost = /\.[a-z][a-z0-9-]*\.?$/i.test(host) && !/\.(?:internal|local|localhost|test|invalid|example)\.?$/i.test(host);
        if (url.protocol === "https:" && publicHost && !url.username && !url.password) return url;
    } catch {
        return null;
    }
    return null;
}

function safeTGuardAddress(value) {
    const url = safeHttpsUrl(value);
    return url && !url.search && !url.hash ? url.href.replace(/\/+$/, "") : null;
}

function tguardConfig(env) {
    const address = safeTGuardAddress(env.TGUARD_API_URL);
    return address && env.TGUARD_API_KEY ? { address, key: env.TGUARD_API_KEY } : null;
}

function usableMethods(env, settings) {
    return settings.methods.filter(method => Object.hasOwn(METHODS, method) &&
        (method !== "qa" || settings.questions.length > 0) &&
        (method !== "sticker" || settings.sticker.mode !== "match" || settings.sticker.uniqueId) &&
        (method !== "tguard" || tguardConfig(env)));
}

function activeChallenge(state, settings) {
    return state && (settings.methods.includes(state.method) || (state.method === "math" && state.fallback));
}

function matchesAnswer(state, msg) {
    if (["math", "qa"].includes(state.method)) return [state.answer].flat().includes(normalizeAnswer(msg.text));
    return state.method === "sticker" && Boolean(msg.sticker && (state.answer === "any" || msg.sticker.file_unique_id === state.answer));
}

function matchesChoice(state, option) {
    return (state.method === "button" && option === "ok") || (["legacy", "emoji"].includes(state.method) && state.answer === option);
}

export function createCaptcha({ tgCall, randomId, randomInt, legacyChallenge }) {
    const running = new Map();
    const recentTGuardChecks = new Map();

    async function serial(userId, operation) {
        const prior = running.get(userId);
        const current = (prior ? prior.catch(() => {}) : Promise.resolve()).then(operation);
        running.set(userId, current);
        try {
            return await current;
        } finally {
            if (running.get(userId) === current) running.delete(userId);
        }
    }

    async function read(env) {
        return (await env.TOPIC_MAP.get(SETTINGS_KEY, { type: "json" })) ?? null;
    }

    async function isEnabled(env) {
        const settings = await read(env);
        return settings === null || settings.methods.length > 0;
    }

    async function isVerified(env, userId) {
        const marker = await env.TOPIC_MAP.get(`verified:${userId}`);
        if (!marker || !marker.startsWith("v:")) return Boolean(marker);
        const timestamp = Number(marker.slice(2));
        const settings = await read(env) ?? defaultSettings();
        return Number.isFinite(timestamp) && (settings.days === 0 || Date.now() < timestamp + settings.days * DAY_MS);
    }

    async function saveVerified(env, userId) {
        const key = `verified:${userId}`;
        if (await env.TOPIC_MAP.get(key) !== "trusted") {
            await env.TOPIC_MAP.put(key, `v:${Date.now()}`);
        }
        await env.TOPIC_MAP.delete(`needs_verify:${userId}`);
    }

    function prompt(operation) {
        const instructions = PROMPTS[operation];
        return instructions && `${instructions}\n请回复这条提示，或回复 /cancel 取消。`;
    }

    async function page(env, section = "captcha") {
        const stored = await read(env);
        const settings = stored ?? defaultSettings();
        const back = ["⬅️ 返回", section === "captcha" ? "home" : "cap:page:captcha"];
        if (section === "qa") {
            return {
                text: "自定义问答\n选择问题即可删除。最多保存 10 道题。",
                rows: [
                    ...settings.questions.map(question => [[`删除 · ${question.question.slice(0, 32)}`, `cap:set:qadel:${question.id}`]]),
                    [["➕ 添加问答", "cap:ask:qaadd"]], [back],
                ],
            };
        }
        if (section === "sticker") {
            return {
                text: `配置贴纸验证码\n当前：${settings.sticker.mode === "match" ? "指定贴纸" : "任意贴纸"}。${settings.sticker.uniqueId ? " 已设置目标贴纸。" : ""}`,
                rows: [
                    [["任意贴纸", "cap:set:sticker:any"], ["指定贴纸", "cap:set:sticker:match"]],
                    [["设置目标贴纸", "cap:ask:stickerfile"]], [back],
                ],
            };
        }
        if (section === "tguard") {
            return {
                text: [
                    "TGuard API设置",
                    `API 地址：${safeTGuardAddress(env.TGUARD_API_URL) || "未配置"}`,
                    `待确认地址：${settings.tguardUrl || "暂无"}`,
                    `API 密钥：${env.TGUARD_API_KEY ? "已在 Cloudflare 配置" : "未配置"}`,
                    "在 Cloudflare 生产环境设置 TGUARD_API_URL 和 Secret TGUARD_API_KEY 后即可启用。",
                ].join("\n"),
                rows: [[["设置 API 地址", "cap:ask:tguardurl"]], [back]],
            };
        }
        const description = settings.methods.map(method => METHODS[method]).filter(Boolean).join("、") || "关闭";
        return {
            text: `验证码设置\n从启用且已配置的方法中随机选取一种。\n当前：${description}\n验证有效期：${settings.days ? `${settings.days} 天` : "永久"}`,
            rows: [
                [[`${settings.methods.length === 0 ? "✅ " : ""}关闭验证码`, "cap:set:disable"]],
                ...Object.entries(METHODS).map(([method, label]) => [[`${settings.methods.includes(method) ? "✅ " : ""}${label}`, `cap:set:method:${method}`]]),
                [["🧪 测试当前验证码", "cap:preview"]],
                [["配置自定义问答", "cap:page:qa"]], [["配置贴纸验证码", "cap:page:sticker"]],
                [["TGuard API设置", "cap:page:tguard"]], [["验证有效期", "cap:ask:days"]], [back],
            ],
        };
    }

    async function apply(env, operation, message) {
        const stored = await read(env);
        const settings = stored ?? defaultSettings();
        const raw = message?.text?.trim() ?? "";
        const [action, value] = operation.split(":");
        let section = "captcha";
        const reject = (text) => ({ ok: false, text, section });
        switch (action) {
            case "disable":
                settings.methods = [];
                break;
            case "method": {
                if (!Object.hasOwn(METHODS, value)) return reject("不支持这个验证方式。");
                if (settings.methods.includes(value)) {
                    settings.methods = settings.methods.filter(method => method !== value);
                    break;
                }
                if (!usableMethods(env, { ...settings, methods: [value] }).length) {
                    return reject(`${METHODS[value]}需要先完成对应设置。`);
                }
                settings.methods.push(value);
                break;
            }
            case "days": {
                const days = Number(raw);
                if (!/^\d+$/.test(raw) || !Number.isSafeInteger(days) || days > 36500) return reject("请输入 0 至 36500 之间的整数。");
                settings.days = days;
                break;
            }
            case "qaadd": {
                section = "qa";
                if (settings.questions.length >= 10) return reject("最多可保存 10 道题。");
                const [firstLine, ...answerLines] = raw.split(/\r?\n/);
                const question = firstLine.trim();
                const answers = [...new Set(answerLines.join("|").split("|").map(normalizeAnswer).filter(Boolean))];
                if (!question || question.length > 200 || !answers.length || answers.length > 10 || answers.some(answer => answer.length > 80)) {
                    return reject("请发最多 200 字的问题，以及 1 到 10 个不超过 80 字的答案。");
                }
                settings.questions.push({ id: randomId(8), question, answers });
                break;
            }
            case "qadel":
                section = "qa";
                settings.questions = settings.questions.filter(question => question.id !== value);
                if (!settings.questions.length && settings.methods.includes("qa")) {
                    settings.methods = settings.methods.filter(method => method !== "qa");
                    if (!settings.methods.length) settings.methods = ["math"];
                }
                break;
            case "sticker":
                section = "sticker";
                if (value !== "any" && value !== "match") return reject("不支持这个贴纸模式。");
                if (value === "match" && !settings.sticker.uniqueId) return reject("请先设置目标贴纸。");
                settings.sticker.mode = value;
                break;
            case "stickerfile":
                section = "sticker";
                if (!message?.sticker?.file_id || !message.sticker.file_unique_id) return reject("请发送一张贴纸。");
                settings.sticker.fileId = message.sticker.file_id;
                settings.sticker.uniqueId = message.sticker.file_unique_id;
                break;
            case "tguardurl": {
                section = "tguard";
                if (env.TGUARD_API_URL) return reject("API 地址已由 Cloudflare 的 TGUARD_API_URL 指定，请在 Cloudflare 修改。");
                if (raw === "-") {
                    delete settings.tguardUrl;
                    if (settings.methods.includes("tguard")) {
                        settings.methods = settings.methods.filter(method => method !== "tguard");
                        if (!settings.methods.length) settings.methods = ["math"];
                    }
                    break;
                }
                const address = safeTGuardAddress(raw);
                if (!address || raw.length > 240) return reject("请输入带公共域名的 HTTPS 地址。");
                settings.tguardUrl = address;
                break;
            }
            default:
                return reject("该设置已失效，请重新打开菜单。");
        }
        await env.TOPIC_MAP.put(SETTINGS_KEY, JSON.stringify(settings));
        return { ok: true, text: "已更新验证码设置。", section };
    }

    async function newTGuardSession(env, userId, preview) {
        const config = tguardConfig(env);
        const throttleKey = `captcha:${preview ? "tguard-preview" : "tguard-create"}:${userId}`;
        if (!config) return null;
        try {
            if (await env.TOPIC_MAP.get(throttleKey)) return null;
            await env.TOPIC_MAP.put(throttleKey, "1", { expirationTtl: 60 });
            const bot = await tgCall(env, "getMe", {});
            const username = bot.result?.username;
            const payload = { user_id: userId };
            if (/^[A-Za-z0-9_]{5,32}$/.test(username || "")) payload.bot_username = username;
            const response = await fetch(`${config.address}/api/verification/create`, {
                method: "POST",
                headers: { "Content-Type": "application/json", "X-API-Key": config.key },
                body: JSON.stringify(payload),
                redirect: "manual",
                signal: AbortSignal.timeout(10000),
            });
            if (!response.ok) return null;
            const result = await response.json();
            const verificationUrl = safeHttpsUrl(result.verification_url);
            const expiresAt = result.expires_at ? Date.parse(result.expires_at) : Date.now() + 600000;
            const ttl = Math.min(3600, Math.floor((expiresAt - Date.now()) / 1000));
            if (!verificationUrl || !/^[A-Za-z0-9_-]{1,128}$/.test(result.token || "") || ttl <= 0 || !Number.isFinite(ttl)) return null;
            return { address: config.address, token: result.token, verificationUrl: verificationUrl.href, ttl };
        } catch {
            return null;
        }
    }

    async function checkTGuard(userId, session) {
        const now = Date.now();
        if (now - (recentTGuardChecks.get(userId) ?? 0) < 3000) return false;
        if (recentTGuardChecks.size >= 512) recentTGuardChecks.clear();
        recentTGuardChecks.set(userId, now);
        try {
            const response = await fetch(`${session.address}/api/v1/verification-status/${encodeURIComponent(session.token)}`, {
                redirect: "manual",
                signal: AbortSignal.timeout(5000),
            });
            if (!response.ok) return false;
            const result = await response.json();
            return result.completed === true && result.expired !== true;
        } catch {
            return false;
        }
    }

    async function getChallenge(env, userId) {
        const state = await env.TOPIC_MAP.get(challengeKey(userId), { type: "json" });
        return state?.expiresAt > Date.now() ? state : null;
    }

    function replayEnabled(env) {
        return String(env.CAPTCHA_REPLAY || "enable").toLowerCase() !== "disable";
    }

    async function remember(env, userId, state, messageId, message) {
        if (!replayEnabled(env) || !Number.isSafeInteger(messageId) || messageId === state.firstMessageId) return;
        const ttl = Math.max(60, Math.ceil((state.expiresAt - Date.now()) / 1000));
        const key = pendingPrefix(userId, state.id) + String(messageId).padStart(16, "0");
        await env.TOPIC_MAP.put(key, JSON.stringify(snapshotMessage(message) || {}), { expirationTtl: ttl });
    }

    async function buildChallenge(env, settings, userId, preview = false) {
        const id = randomId(10);
        const options = usableMethods(env, settings);
        let method = options.length ? options[randomInt(0, options.length)] : "math";
        const session = method === "tguard" ? await newTGuardSession(env, userId, preview) : null;
        const tguardUnavailable = method === "tguard" && !session;
        if (tguardUnavailable) method = "math";
        const ttl = session?.ttl ?? CHALLENGE_SECONDS;
        const state = { id, method, fallback: !settings.methods.includes(method), expiresAt: Date.now() + ttl * 1000 };
        const button = (text, option) => ({ text, callback_data: `${preview ? "captest" : "capv"}:${id}:${option}` });
        let payload;
        switch (method) {
            case "legacy": {
                const question = legacyChallenge();
                const buttons = question.options.map((answer, index) => button(answer, index));
                const keyboard = [];
                for (let index = 0; index < buttons.length; index += question.columns) {
                    keyboard.push(buttons.slice(index, index + question.columns));
                }
                state.answer = String(question.options.indexOf(question.correct));
                payload = {
                    text: `🛡️ 人机验证\n\n${question.question}\n\n请点击下方按钮回答。`,
                    reply_markup: { inline_keyboard: keyboard },
                };
                break;
            }
            case "math": {
                const left = randomInt(1, 11);
                const right = randomInt(1, 11);
                state.answer = String(left + right);
                payload = { text: `请直接回复算式的结果。\n${left} + ${right} = ?` };
                break;
            }
            case "button":
                payload = { text: "请点击下方按钮完成人机验证。", reply_markup: { inline_keyboard: [[button("点击验证", "ok")]] } };
                break;
            case "emoji": {
                const pool = EMOJIS.slice();
                const selected = Array.from({ length: 6 }, () => pool.splice(randomInt(0, pool.length), 1)[0]);
                state.answer = String(randomInt(0, selected.length));
                const buttons = selected.map((emoji, index) => button(emoji, index));
                payload = { text: `请点击匹配的表情：${selected[Number(state.answer)]}`, reply_markup: { inline_keyboard: [buttons.slice(0, 3), buttons.slice(3)] } };
                break;
            }
            case "qa": {
                const item = settings.questions[randomInt(0, settings.questions.length)];
                state.answer = item.answers;
                payload = { text: `请回复以下问题的答案。\n${item.question}` };
                break;
            }
            case "sticker":
                state.answer = settings.sticker.mode === "match" ? settings.sticker.uniqueId : "any";
                if (state.answer !== "any") {
                    await tgCall(env, "sendSticker", { chat_id: userId, sticker: settings.sticker.fileId });
                }
                payload = { text: state.answer === "any" ? "请发送任意贴纸进行验证。" : "请发回上面的贴纸进行验证。" };
                break;
            case "tguard":
                state.session = { address: session.address, token: session.token };
                payload = {
                    text: "请在 TGuard 完成验证，返回后可点击「检查验证」。",
                    reply_markup: { inline_keyboard: [[{ text: "完成验证", web_app: { url: session.verificationUrl } }], [button("检查验证", "check")]] },
                };
                break;
        }
        return { state, payload, ttl, tguardUnavailable };
    }

    async function begin(env, settings, userId, pendingMessageId, message) {
        const { state, payload, ttl } = await buildChallenge(env, settings, userId);
        if (replayEnabled(env) && Number.isSafeInteger(pendingMessageId)) {
            state.firstMessageId = pendingMessageId;
            state.firstMessage = snapshotMessage(message);
        }
        const sent = await tgCall(env, "sendMessage", { chat_id: userId, ...payload });
        if (sent.ok) {
            state.promptId = sent.result?.message_id;
            await env.TOPIC_MAP.put(challengeKey(userId), JSON.stringify(state), { expirationTtl: Math.max(60, ttl) });
        }
        return true;
    }

    async function finish(env, userId, from, state, currentMessage) {
        const pending = [];
        const messages = {};
        let keys = [];
        if (replayEnabled(env)) {
            if (state.firstMessageId) {
                pending.push(state.firstMessageId);
                messages[state.firstMessageId] = state.firstMessage;
            }
            const prefix = pendingPrefix(userId, state.id);
            ({ keys } = await env.TOPIC_MAP.list({ prefix, limit: MAX_PENDING_MESSAGES - 1 }));
            await Promise.all(keys.slice(0, MAX_PENDING_MESSAGES - 1).map(async ({ name }) => {
                const id = Number(name.slice(prefix.length));
                if (Number.isSafeInteger(id)) messages[id] = await env.TOPIC_MAP.get(name, { type: "json" });
            }));
            pending.push(...Object.keys(messages).map(Number).sort((left, right) => left - right));
        }
        if (Number.isSafeInteger(currentMessage?.message_id)) {
            pending.push(currentMessage.message_id);
            messages[currentMessage.message_id] = snapshotMessage(currentMessage);
        }
        const distinct = [...new Set(pending)];
        const retained = distinct.length > MAX_PENDING_MESSAGES ? [distinct[0], ...distinct.slice(-(MAX_PENDING_MESSAGES - 1))] : distinct;
        await saveVerified(env, userId);
        const success = { chat_id: userId, text: state.method === "legacy" ? "✅ 验证成功\n\n您现在可以自由对话了。" : "✅ 验证成功，可以继续发送消息。" };
        const notification = state.promptId && ["legacy", "button", "emoji", "tguard"].includes(state.method)
            ? tgCall(env, "editMessageText", { ...success, message_id: state.promptId })
            : tgCall(env, "sendMessage", success);
        await Promise.allSettled([notification, env.TOPIC_MAP.delete(challengeKey(userId)), ...keys.map(({ name }) => env.TOPIC_MAP.delete(name))]);
        return { handled: true, pending: retained, messages, userId, from, deliveryNotice: state.method === "legacy" };
    }

    async function start(env, userId, pendingMessageId, message) {
        const settings = await read(env);
        if (!settings?.methods.length) return false;
        return serial(userId, async () => {
            const state = await getChallenge(env, userId);
            if (activeChallenge(state, settings)) await remember(env, userId, state, pendingMessageId, message);
            else await begin(env, settings, userId, pendingMessageId, message);
            return true;
        });
    }

    async function isAnswer(msg, env) {
        const settings = await read(env);
        if (!settings?.methods.length || await isVerified(env, msg.chat.id)) return false;
        const state = await getChallenge(env, msg.chat.id);
        if (!activeChallenge(state, settings)) return false;
        if (state.method === "sticker") return Boolean(msg.sticker);
        return ["math", "qa"].includes(state.method) && Boolean(msg.text && !msg.text.startsWith("/"));
    }

    async function intercept(msg, env, { verified = false } = {}) {
        const settings = await read(env);
        if (!settings?.methods.length || verified) return null;
        const userId = msg.chat.id;
        const text = msg.text?.trim() || "";
        const command = text.startsWith("/");
        const returnToken = /^\/start\s+tg_([a-z0-9_-]+)$/i.exec(text)?.[1];
        return serial(userId, async () => {
            if (await isVerified(env, userId)) return null;
            const state = await getChallenge(env, userId);
            if (!activeChallenge(state, settings)) {
                if (returnToken) return { handled: true };
                await begin(env, settings, userId, command ? null : msg.message_id, command ? undefined : msg);
                return { handled: true };
            }
            let passed = false;
            switch (state.method) {
                case "math":
                case "qa":
                case "sticker":
                    passed = !command && matchesAnswer(state, msg);
                    break;
                case "tguard":
                    if (!returnToken || returnToken === state.session.token) passed = await checkTGuard(userId, state.session);
                    break;
            }
            if (passed) {
                return finish(env, userId, msg.from, state, state.method === "tguard" && !command ? msg : undefined);
            }
            if (!command && ["legacy", "button", "emoji", "tguard"].includes(state.method)) {
                await remember(env, userId, state, msg.message_id, msg);
            } else if (!command && (text || msg.sticker)) {
                await tgCall(env, "sendMessage", { chat_id: userId, text: "验证答案不正确，请按提示再试一次。" });
            }
            return { handled: true };
        });
    }

    async function verifyCallback(query, env) {
        if (!query.data?.startsWith("capv:")) return null;
        const [, id, option] = query.data.split(":");
        const userId = query.from?.id;
        const acknowledge = (text) => tgCall(env, "answerCallbackQuery", { callback_query_id: query.id, text });
        if (query.message?.chat?.type !== "private" || query.message.chat.id !== userId || !Number.isSafeInteger(userId)) {
            await acknowledge("请在机器人私聊中验证。");
            return { handled: true };
        }
        return serial(userId, async () => {
            const state = await getChallenge(env, userId);
            const settings = await read(env);
            if (!state || state.id !== id || state.promptId !== query.message.message_id || !settings?.methods.includes(state.method)) {
                await acknowledge("验证码已失效，请重新发送消息。");
                return { handled: true };
            }
            if (await env.TOPIC_MAP.get(`banned:${userId}`)) {
                await acknowledge("无法验证。");
                return { handled: true };
            }
            let passed = matchesChoice(state, option);
            if (state.method === "tguard" && option === "check") passed = await checkTGuard(userId, state.session);
            if (!passed) {
                await acknowledge(state.method === "tguard" ? "尚未完成，请稍后重试。" : "选择不正确，请重试。");
                return { handled: true };
            }
            await acknowledge("验证通过");
            return finish(env, userId, query.from, state);
        });
    }

    async function startPreview(env, userId) {
        const settings = await read(env) ?? defaultSettings();
        if (!settings.methods.length) {
            await tgCall(env, "sendMessage", { chat_id: userId, text: "验证码已关闭。请在管理群的验证码设置中启用一种方式。" });
            return;
        }
        await serial(`preview:${userId}`, async () => {
            const { state, payload, ttl, tguardUnavailable } = await buildChallenge(env, settings, userId, true);
            const note = tguardUnavailable ? "\nTGuard 暂不可用，已改用数学题测试。" : "";
            const text = `${PREVIEW_HEADING}${METHODS[state.method]}${note}\n\n${payload.text}\n\n发送 /cancel 结束测试。`;
            const sent = await tgCall(env, "sendMessage", { ...payload, chat_id: userId, text });
            if (sent.ok && sent.result?.message_id) {
                state.promptId = sent.result.message_id;
                await env.TOPIC_MAP.put(previewKey(userId), JSON.stringify(state), { expirationTtl: Math.max(60, ttl) });
            }
        });
    }

    async function interceptPreview(msg, env, command) {
        const userId = msg.chat.id;
        const key = previewKey(userId);
        const returnToken = command?.name === "start" && /^tg_([a-z0-9_-]+)$/i.exec(command.argument)?.[1];
        if (msg.text?.trim().startsWith("/") && command?.name !== "cancel" && !returnToken) return false;

        const saved = await env.TOPIC_MAP.get(key, { type: "json" });
        const reply = msg.reply_to_message;
        const oldPrompt = reply?.from?.is_bot && String(reply.from.id) === env.BOT_TOKEN.split(":", 1)[0]
            && !reply.forward_origin && reply.text?.startsWith(PREVIEW_HEADING);
        if (!saved && !oldPrompt) return false;
        return serial(`preview:${userId}`, async () => {
            const state = await env.TOPIC_MAP.get(key, { type: "json" });
            if (returnToken && (state?.method !== "tguard" || returnToken !== state.session.token)) return false;

            let text;
            if (!(state?.expiresAt > Date.now()) || (oldPrompt && reply.message_id !== state.promptId)) {
                text = "验证码测试已结束。请从验证码设置重新打开测试。";
            } else if (command?.name === "cancel") {
                await env.TOPIC_MAP.delete(key);
                text = "已取消验证码测试。";
            } else if (matchesAnswer(state, msg) || (returnToken && await checkTGuard(`preview:${userId}`, state.session))) {
                await env.TOPIC_MAP.delete(key);
                text = "✅ 验证码测试通过。";
            } else {
                text = state.method === "tguard" ? "TGuard 尚未完成。请完成验证后点「检查验证」。" : "测试答案不正确，请按测试提示再试一次。";
            }
            await tgCall(env, "sendMessage", { chat_id: userId, text });
            return true;
        });
    }

    async function verifyPreview(query, env) {
        const [, id, option] = query.data.split(":");
        const userId = query.from?.id;
        const acknowledge = text => tgCall(env, "answerCallbackQuery", { callback_query_id: query.id, text });
        if (query.message?.chat?.type !== "private" || query.message.chat.id !== userId) {
            await acknowledge("请在机器人私聊中测试。");
            return;
        }
        await serial(`preview:${userId}`, async () => {
            const key = previewKey(userId);
            const state = await env.TOPIC_MAP.get(key, { type: "json" });
            if (!(state?.expiresAt > Date.now()) || state.id !== id || state.promptId !== query.message.message_id) {
                await acknowledge("验证码测试已结束。");
                return;
            }
            const passed = matchesChoice(state, option) || (state.method === "tguard" && option === "check" && await checkTGuard(`preview:${userId}`, state.session));
            if (!passed) {
                await acknowledge(state.method === "tguard" ? "尚未完成，请稍后重试。" : "选择不正确，请重试。");
                return;
            }
            await env.TOPIC_MAP.delete(key);
            await acknowledge("验证码测试通过。");
            await tgCall(env, "editMessageText", { chat_id: userId, message_id: state.promptId, text: "✅ 验证码测试通过。" });
        });
    }

    return { read, page, prompt, apply, start, intercept, isAnswer, isEnabled, isVerified, verifyCallback, saveVerified, startPreview, interceptPreview, verifyPreview };
}
