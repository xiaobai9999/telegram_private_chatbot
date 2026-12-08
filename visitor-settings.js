const settingsKey = "visitor:setting:";
const rulePrefix = "visitor:autoreply:";
const builtInWelcome = "你好，请在这里发送你的消息，管理员会通过机器人回复。";
const builtInRestriction = "你暂时不能发送{permission}类型的消息。如需解除限制，请联系管理员。";
const defaultTimezone = "Europe/London";
const rulePageSize = 5;
const maxRules = 100;

const permissionLabels = {
    photo: "图片",
    sticker: "贴纸和动图",
    video: "视频",
    voice: "语音",
    file: "文件",
    link: "链接",
    username: "@用户名",
};
const permissionKeys = Object.keys(permissionLabels);
const mediaPermissions = {
    photo: "photo", sticker: "sticker", animation: "sticker", video: "video",
    video_note: "video", voice: "voice", audio: "file", document: "file",
};
const autoMediaMethods = { photo: "sendPhoto", video: "sendVideo", document: "sendDocument", sticker: "sendSticker" };

const pageButton = (label, section) => [label, `vis:page:${section}`];
const ask = (label, operation) => [label, `vis:ask:${operation}`];
const set = (label, operation) => [label, `vis:set:${operation}`];
const back = ["⬅️ 返回", "menu"];
const result = (text, page) => ({ text, page });
const shorten = (text, length = 160) => text.length > length ? `${text.slice(0, length)}…` : text;
const permissionKey = (userId, type) => `visitor:permission:${userId}:${type}`;

function messagePermissions(msg) {
    const requirements = Object.entries(mediaPermissions).filter(([field]) => msg[field]).map(([, type]) => type);
    const text = `${msg.text ?? ""}\n${msg.caption ?? ""}`;
    const entities = [...(msg.entities ?? []), ...(msg.caption_entities ?? [])];
    if (entities.some(entity => entity.type === "url" || entity.type === "text_link") || /https?:\/\/[^\s<>]+/i.test(text)) {
        requirements.push("link");
    }
    if (entities.some(entity => entity.type === "mention") || /(?:^|[^\p{L}\p{N}_@])@[a-z0-9][a-z0-9_]{0,31}\b/iu.test(text)) {
        requirements.push("username");
    }
    return [...new Set(requirements)];
}

function parseClock(value) {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return null;
    const [hour, minute] = value.split(":").map(Number);
    return hour * 60 + minute;
}

function isActive(rule, minute) {
    if (rule.start === null) return true;
    if (rule.start <= rule.end) return minute >= rule.start && minute <= rule.end;
    return minute >= rule.start || minute <= rule.end;
}

// Anchor regex matching at the start, as in BetterForward. Bound the input and
// reject syntax that allows unbounded backtracking across groups or backreferences.
function compileRule(pattern) {
    if (pattern.length > 96 || /\\(?:[1-9k]|[pP]\{)/.test(pattern)) return null;
    const operators = pattern.replace(/\\[\s\S]/g, "x").replace(/\[[^\]]*\]/g, "x");
    if (/\(\?(?!:)|\)[+*?{]|[{}]/.test(operators)) return null;
    const repetitions = operators.match(/[*+]/g)?.length ?? 0;
    const optionals = operators.replace(/\(\?:/g, "(").match(/\?/g)?.length ?? 0;
    if (repetitions > 1 || optionals > 3) return null;
    try {
        return new RegExp(pattern, "uy");
    } catch {
        return null;
    }
}

function parsePattern(text) {
    if (!text) return null;
    const prefixed = /^(正则|关键词|regex|exact)[:：]\s*/iu.exec(text);
    const pattern = prefixed ? text.slice(prefixed[0].length) : text;
    const regex = prefixed ? /^(正则|regex)$/iu.test(prefixed[1]) : /[.^$*+?()[\]{}|\\]/u.test(pattern);
    if (!pattern || pattern.length > 96 || (regex && !compileRule(pattern))) return null;
    return { pattern, regex };
}

function parseWindow(text) {
    if (!text) return null;
    if (["全天", "all", "*"].includes(text.toLowerCase())) return { start: null, end: null };
    const parts = text.split(/[-–]/u);
    if (parts.length !== 2) return null;
    const [start, end] = parts.map(part => parseClock(part.trim()));
    if (start === null || end === null) return null;
    return { start, end };
}

function parseAutoReply(message) {
    const reply = (message?.text ?? message?.caption ?? "").trim();
    if (!message) return null;
    const media = Object.keys(autoMediaMethods).find(field => message[field]);
    if (!media && (!reply || reply.length > 3500)) return null;
    if (media && reply.length > 1000) return null;
    const file = media === "photo" ? message.photo.at(-1) : message[media];
    if (media && !file?.file_id) return null;
    const method = media ? autoMediaMethods[media] : "sendMessage";
    const payload = media ? { [media]: file.file_id } : { text: reply };
    if (media && media !== "sticker" && reply) payload.caption = reply;
    return { method, payload };
}

function formatWindow(rule) {
    if (rule.start === null) return "全天";
    const clock = minute => `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
    return `${clock(rule.start)}–${clock(rule.end)}`;
}

async function listRules(env) {
    const { keys } = await env.TOPIC_MAP.list({ prefix: rulePrefix, limit: maxRules });
    return keys.filter(key => typeof key.metadata?.pattern === "string");
}

export function createVisitorSettings({ tgCall }) {
    const pendingWelcome = new Set();
    const get = (env, key) => env.TOPIC_MAP.get(settingsKey + key);
    const put = (env, key, value) => env.TOPIC_MAP.put(settingsKey + key, value);
    const clear = (env, key) => env.TOPIC_MAP.delete(settingsKey + key);
    const send = (env, chat_id, text) => tgCall(env, "sendMessage", { chat_id, text });
    const getTimezone = async env => await get(env, "timezone") || defaultTimezone;

    async function loadAutoPage(env, section) {
        if (section === "auto") {
            return { text: "自动回复\n为访客添加关键词或正则回复，可设为全天或指定时段。", rows: [[ask("➕ 添加自动回复", "autoPattern")], [pageButton("📋 管理自动回复", "autoList:1")], [back]] };
        }
        const rules = await listRules(env);
        const [, param] = section.split(":");
        if (section.startsWith("autoRule:")) {
            const rule = rules.find(entry => entry.name === rulePrefix + param);
            if (!rule) return { text: "这条自动回复已删除。", rows: [[pageButton("⬅️ 返回列表", "autoList:1")]] };
            const { metadata } = rule;
            const response = JSON.parse(await env.TOPIC_MAP.get(rule.name));
            const label = metadata.regex ? "正则" : "关键词";
            const preview = response?.payload.text ?? response?.payload.caption ?? "媒体消息";
            return {
                text: `自动回复\n${label}：${metadata.pattern}\n时段：${formatWindow(metadata)}\n回复：${shorten(preview)}`,
                rows: [[set("🗑️ 删除规则", `autoDelete:${param}`)], [pageButton("⬅️ 返回列表", "autoList:1")]],
            };
        }
        const total = Math.max(1, Math.ceil(rules.length / rulePageSize));
        const current = Math.min(total, Math.max(1, Number(param) || 1));
        const names = rules.slice((current - 1) * rulePageSize, current * rulePageSize);
        const rows = names.map(({ name, metadata }) => [pageButton(`${metadata.regex ? "正则" : "关键词"} · ${shorten(metadata.pattern, 32)}`, `autoRule:${name.slice(rulePrefix.length)}`)]);
        const navigation = [];
        if (current > 1) navigation.push(pageButton("上一页", `autoList:${current - 1}`));
        if (current < total) navigation.push(pageButton("下一页", `autoList:${current + 1}`));
        if (navigation.length) rows.push(navigation);
        rows.push([pageButton("⬅️ 返回", "auto")]);
        return { text: `自动回复列表（${current}/${total}）\n${rules.length ? "选择一条规则查看详情。" : "暂无规则。"}`, rows };
    }

    async function page(env, section) {
        if (section === "auto" || section.startsWith("autoList:") || section.startsWith("autoRule:")) return loadAutoPage(env, section);
        switch (section) {
            case "welcome": {
                const message = await get(env, "welcome");
                return {
                    text: `默认消息\n访客私聊发送 /start 或 /help 时收到。\n当前消息：${shorten(message || builtInWelcome)}`,
                    rows: [[ask("✏️ 编辑消息", "welcomeEdit")], [set("🔄 恢复默认", "welcomeReset")], [back]],
                };
            }
            case "blocked": {
                const [enabled, message] = await Promise.all([get(env, "blockedEnabled"), get(env, "blocked")]);
                return {
                    text: `拉黑用户回复\n状态：${enabled === "1" ? "已开启" : "已关闭"}\n当前回复：${message ? shorten(message) : "未设置"}`,
                    rows: [[set(enabled === "1" ? "关闭回复" : "开启回复", enabled === "1" ? "blocked:off" : "blocked:on")], [ask("✏️ 编辑回复", "blockedEdit")], [set("🗑️ 清空回复", "blockedReset")], [back]],
                };
            }
            case "permissions":
                return {
                    text: "权限设置\n默认权限适用于访客，也可以在访客话题内单独设置。",
                    rows: [[pageButton("🔐 默认权限设置", "permissionDefaults")], [pageButton("💬 权限限制时的回复消息", "permissionReply")], [back]],
                };
            case "permissionDefaults": {
                const statuses = await Promise.all(permissionKeys.map(type => env.TOPIC_MAP.get(permissionKey("default", type))));
                const rows = permissionKeys.map((type, index) => {
                    const allowed = statuses[index] !== "deny";
                    return [set(`${allowed ? "✅" : "🚫"} ${permissionLabels[type]}：${allowed ? "允许" : "禁止"}`, `permission:${type}:${allowed ? "deny" : "allow"}`)];
                });
                rows.push([pageButton("⬅️ 返回", "permissions")]);
                return { text: "默认权限设置\n点击经常使用的消息类型切换允许或禁止。", rows };
            }
            case "permissionReply": {
                const [enabled, message] = await Promise.all([get(env, "restrictedEnabled"), get(env, "restricted")]);
                const active = enabled !== "0";
                return {
                    text: `权限限制时的回复消息\n状态：${active ? "已开启" : "已关闭"}\n当前回复：${shorten(message || builtInRestriction)}\n{permission} 会替换为被限制的消息类型。`,
                    rows: [[set(active ? "关闭回复" : "开启回复", active ? "restricted:off" : "restricted:on")], [ask("✏️ 编辑回复", "restrictedEdit")], [set("🔄 恢复默认", "restrictedReset")], [pageButton("⬅️ 返回", "permissions")]],
                };
            }
            case "timezone":
                return { text: `时区设置\n当前时区：${await getTimezone(env)}\n自动回复时段和统计按该时区计算。`, rows: [[ask("✏️ 修改时区", "timezoneEdit")], [back]] };
            default:
                return null;
        }
    }

    function prompt(op) {
        const messages = {
            autoPattern: "请回复触发自动回复的关键词或正则表达式（最多 96 字符）。关键词按整条文字匹配。可用「关键词：」或「正则：」明确指定类型。",
            autoContent: "请回复访客会收到的内容，可发送文字、图片、视频、文件或贴纸。",
            autoWindow: "请回复生效时段，例如 09:00-18:00。回复「全天」可持续生效。",
            welcomeEdit: "请回复新的默认消息。",
            blockedEdit: "请回复要发给被封禁访客的文字。",
            restrictedEdit: "请回复新的权限提示。可在文字中加入 {permission}。",
            timezoneEdit: "请回复 IANA 时区名称，例如 Asia/Shanghai 或 Europe/London。",
        };
        return messages[op.split(":")[0]];
    }

    async function apply(env, op, message) {
        const value = message?.text?.trim();
        const [action, first, second] = op.split(":");
        const author = message?.from?.id;
        const draftKey = `visitor:auto-draft:${author}:${first}`;
        const draftOptions = { expirationTtl: 600 };
        switch (action) {
            case "autoPattern": {
                const match = parsePattern(value);
                if (!match || !author) return { text: "关键词为空、过长，或正则语法无效或过于复杂。", next: "autoPattern" };
                const id = crypto.randomUUID().slice(0, 12);
                await env.TOPIC_MAP.put(`visitor:auto-draft:${author}:${id}:pattern`, JSON.stringify(match), draftOptions);
                return { next: `autoContent:${id}` };
            }
            case "autoContent": {
                if (!author || !(await env.TOPIC_MAP.get(`${draftKey}:pattern`))) return result("该草稿已过期，请重新添加。", "auto");
                const response = parseAutoReply(message);
                if (!response) return { text: "发送的内容为空、过长或类型不支持。", next: op };
                await env.TOPIC_MAP.put(`${draftKey}:content`, JSON.stringify(response), draftOptions);
                return { next: `autoWindow:${first}` };
            }
            case "autoWindow": {
                if (!author) return result("该草稿已过期，请重新添加。", "auto");
                const window = parseWindow(value);
                if (!window) return { text: "时段格式无效。", next: op };
                const [pattern, content] = await Promise.all([env.TOPIC_MAP.get(`${draftKey}:pattern`), env.TOPIC_MAP.get(`${draftKey}:content`)]);
                if (!pattern || !content) return result("该草稿已过期，请重新添加。", "auto");
                if ((await listRules(env)).length >= maxRules) return result("自动回复已达到 100 条。请先移除旧规则。", "auto");
                const id = `${Number(author).toString(36)}-${first.slice(0, 8)}`;
                await env.TOPIC_MAP.put(rulePrefix + id, content, { metadata: { ...JSON.parse(pattern), ...window } });
                await Promise.all([env.TOPIC_MAP.delete(`${draftKey}:pattern`), env.TOPIC_MAP.delete(`${draftKey}:content`)]);
                return result("已添加自动回复。", "autoList:1");
            }
            case "autoDelete":
                if (!/^[0-9a-z]+-[0-9a-f]{8}$/.test(first ?? "")) return result("无效的自动回复编号。", "autoList:1");
                await env.TOPIC_MAP.delete(rulePrefix + first);
                return result("已删除自动回复。", "autoList:1");
            case "timezoneEdit": {
                try {
                    if (!value || value.length > 80) throw new RangeError();
                    new Intl.DateTimeFormat("en", { timeZone: value });
                } catch {
                    return result("时区无效，例如可使用 Asia/Shanghai。", "timezone");
                }
                await put(env, "timezone", value);
                return result(`时区已更新为 ${value}。`, "timezone");
            }
            case "welcomeEdit":
            case "blockedEdit":
            case "restrictedEdit": {
                const key = action.slice(0, -4);
                const section = key === "restricted" ? "permissionReply" : key;
                if (!value || value.length > 3500) return result("请输入 1 至 3500 个字符的文字。", section);
                await put(env, key, value);
                return result("回复消息已更新。", section);
            }
            case "welcomeReset":
            case "blockedReset":
            case "restrictedReset": {
                const key = action.slice(0, -5);
                await clear(env, key);
                return result(key === "blocked" ? "封禁回复已清空。" : "已恢复默认回复。", key === "restricted" ? "permissionReply" : key);
            }
            case "blocked":
            case "restricted": {
                const section = action === "restricted" ? "permissionReply" : action;
                if (!["on", "off"].includes(first)) return result("无效的回复设置。", section);
                await put(env, `${action}Enabled`, first === "on" ? "1" : "0");
                return result(first === "on" ? "已开启回复。" : "已关闭回复。", section);
            }
            case "permission": {
                if (!Object.hasOwn(permissionLabels, first) || !["allow", "deny"].includes(second)) return result("无效的权限设置。", "permissionDefaults");
                await env.TOPIC_MAP.put(permissionKey("default", first), second);
                return result(`已${second === "allow" ? "允许" : "禁止"}${permissionLabels[first]}。`, "permissionDefaults");
            }
            default:
                return null;
        }
    }

    async function resolvePermission(env, userId, type) {
        const override = await env.TOPIC_MAP.get(permissionKey(userId, type));
        if (override === "deny" || override === "allow") return { allowed: override === "allow", override: true };
        return { allowed: (await env.TOPIC_MAP.get(permissionKey("default", type))) !== "deny", override: false };
    }

    async function checkPermissions(msg, env) {
        const required = messagePermissions(msg);
        if (!required.length) return true;
        const permissions = await Promise.all(required.map(type => resolvePermission(env, msg.chat.id, type)));
        const denied = required.filter((_, index) => !permissions[index].allowed);
        if (!denied.length) return true;
        if (await get(env, "restrictedEnabled") !== "0") {
            const template = await get(env, "restricted") || builtInRestriction;
            await send(env, msg.chat.id, template.replaceAll("{permission}", denied.map(type => permissionLabels[type]).join("、")));
        }
        return false;
    }

    async function handlePermissionCommand(command, _msg, userId, env) {
        const { name, argument = "" } = command;
        if (!["permissions", "allow", "disallow", "resetpermissions"].includes(name)) return null;
        if (!userId) return "请在访客对应的话题中使用这条指令。";
        if (name !== "permissions") {
            const types = argument.toLowerCase().split(/[\s,，]+/u).filter(Boolean);
            const invalid = types.find(type => type !== "all" && !Object.hasOwn(permissionLabels, type));
            if (!types.length || invalid) return `用法：/${name} ${permissionKeys.join("|")}|all。可以填写多个类型。`;
            const selected = types.includes("all") ? permissionKeys : [...new Set(types)];
            await Promise.all(selected.map(type => name === "resetpermissions"
                ? env.TOPIC_MAP.delete(permissionKey(userId, type))
                : env.TOPIC_MAP.put(permissionKey(userId, type), name === "allow" ? "allow" : "deny")));
        }
        const states = await Promise.all(permissionKeys.map(type => resolvePermission(env, userId, type)));
        return ["访客发送权限", ...permissionKeys.map((type, i) => {
            const { allowed, override } = states[i];
            return `${allowed ? "✅" : "🚫"} ${permissionLabels[type]}（${type}） · ${override ? "单独设置" : "继承默认"}`;
        })].join("\n");
    }

    async function onBlocked(msg, env) {
        if (await get(env, "blockedEnabled") !== "1") return;
        const message = await get(env, "blocked");
        if (message) await send(env, msg.chat.id, message);
    }

    async function onPrivateHelp(msg, env) {
        const message = await get(env, "welcome") || builtInWelcome;
        const sent = await send(env, msg.chat.id, message);
        const key = `visitor:welcomed:${msg.chat.id}`;
        if (sent?.ok !== false && !(await env.TOPIC_MAP.get(key))) await env.TOPIC_MAP.put(key, "1");
    }

    async function onFirstContact(msg, env) {
        const key = `visitor:welcomed:${msg.chat.id}`;
        if (pendingWelcome.has(key)) return;
        pendingWelcome.add(key);
        try {
            if (await env.TOPIC_MAP.get(key)) return;
            const message = await get(env, "welcome");
            if (!message) return;
            const sent = await send(env, msg.chat.id, message);
            if (sent?.ok !== false) await env.TOPIC_MAP.put(key, "1");
        } finally {
            pendingWelcome.delete(key);
        }
    }

    async function onVerifiedMessage(msg, env, now = new Date()) {
        if (!msg.text || msg.text.startsWith("/")) return;
        const rules = await listRules(env);
        if (!rules.length) return;
        let minute = null;
        if (rules.some(({ metadata }) => metadata.start !== null)) {
            const formats = new Intl.DateTimeFormat("en-GB", { timeZone: await getTimezone(env), hourCycle: "h23", hour: "2-digit", minute: "2-digit" });
            minute = parseClock(formats.format(now));
        }
        const active = rules.filter(rule => isActive(rule.metadata, minute));
        const rule = active.find(({ metadata }) => !metadata.regex && metadata.pattern === msg.text)
            ?? (msg.text.length <= 256 ? active.find(({ metadata }) => metadata.regex && compileRule(metadata.pattern)?.test(msg.text)) : undefined);
        if (!rule) return;
        const response = JSON.parse(await env.TOPIC_MAP.get(rule.name));
        if (!response?.method) return;
        const sent = await tgCall(env, response.method, { chat_id: msg.chat.id, ...response.payload });
        return sent?.ok ? response : undefined;
    }

    return { page, apply, prompt, getTimezone, onBlocked, checkPermissions, onVerifiedMessage, onPrivateHelp, onFirstContact, handlePermissionCommand };
}
