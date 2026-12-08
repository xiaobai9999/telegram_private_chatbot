const PAGE_SIZE = 10;
const BANNED_PREFIX = 'banned:';
const TEMPLATE_PREFIX = 'bf:template:';

const backToMenu = [['⬅️ 返回', 'menu']];
const buttonRow = (label, action) => [[label, action]];
const go = (page) => `manage:page:${page}`;
const ask = (operation) => `manage:ask:${operation}`;
const set = (operation) => `manage:set:${operation}`;

function userIdFrom(value) {
    const id = Number(value);
    return /^\d+$/.test(String(value)) && Number.isSafeInteger(id) && id > 0 ? id : null;
}

function positiveNumber(value, fallback = 1) {
    return userIdFrom(value) ?? fallback;
}

function limitText(text, length) {
    return text.length > length ? `${text.slice(0, length - 1)}…` : text;
}

async function listKeys(env, prefix) {
    const keys = [];
    let cursor;
    do {
        const page = await env.TOPIC_MAP.list({ prefix, cursor });
        keys.push(...page.keys);
        cursor = page.list_complete ? undefined : page.cursor;
    } while (cursor);
    return keys;
}

async function getJson(env, key) {
    try {
        return await env.TOPIC_MAP.get(key, { type: 'json' });
    } catch (error) {
        if (error instanceof SyntaxError) return null;
        throw error;
    }
}

function paginate(items, requested, section) {
    const total = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
    const page = Math.min(positiveNumber(requested), total);
    const offset = (page - 1) * PAGE_SIZE;
    const navigation = [];
    if (page > 1) navigation.push(['⬅️ 上一页', go(`${section}:${page - 1}`)]);
    if (page < total) navigation.push(['下一页 ➡️', go(`${section}:${page + 1}`)]);
    return { items: items.slice(offset, offset + PAGE_SIZE), offset, label: `${page}/${total}`, page, navigation };
}

function templateKey(groupId, messageId) {
    return `${TEMPLATE_PREFIX}${groupId}:${String(messageId).padStart(16, '0')}`;
}

async function templates(env) {
    const keys = await listKeys(env, `${TEMPLATE_PREFIX}${env.SUPERGROUP_ID}:`);
    return keys.sort((left, right) => left.name.localeCompare(right.name));
}

async function bannedPage(env, requested) {
    const keys = (await listKeys(env, BANNED_PREFIX)).filter(key => userIdFrom(key.name.slice(BANNED_PREFIX.length)));
    keys.sort((left, right) => (right.metadata?.at || 0) - (left.metadata?.at || 0));
    const { items, label, page, navigation } = paginate(keys, requested, 'banned');
    const text = ['已封禁用户', `共 ${keys.length} 人 · 第 ${label} 页`];
    const rows = [];
    for (const key of items) {
        const userId = key.name.slice(BANNED_PREFIX.length);
        const user = await getJson(env, `user:${userId}`);
        const blockedAt = key.metadata?.at ? ` · ${new Date(key.metadata.at).toISOString().slice(0, 10)}` : '';
        text.push(`ID ${userId}${user?.title ? ` · ${limitText(user.title, 75)}` : ''}${blockedAt}`);
        rows.push(buttonRow(`ID ${userId}`, go(`banuser:${userId}:${page}`)));
    }
    if (!items.length) text.push('暂无封禁用户。');
    return {
        text: text.join('\n'),
        rows: [...rows, ...(navigation.length ? [navigation] : []), buttonRow('➕ 按 ID 封禁', ask('banadd')), backToMenu],
    };
}

async function bannedDetail(env, id, listPage) {
    const userId = userIdFrom(id);
    const back = buttonRow('⬅️ 返回', go(`banned:${positiveNumber(listPage)}`));
    if (!userId || !(await env.TOPIC_MAP.get(`banned:${userId}`))) return { text: '该用户当前未封禁。', rows: [back] };
    const user = await getJson(env, `user:${userId}`);
    return {
        text: `封禁用户详情\n\n用户 ID：${userId}${user?.title ? `\n名称：${limitText(user.title, 128)}` : ''}`,
        rows: [buttonRow('❌ 解除封禁', set(`unban:${userId}`)), back],
    };
}

async function templatesPage(env, requested) {
    const keys = await templates(env);
    const { items, offset, label, page, navigation } = paginate(keys, requested, 'templates');
    const text = ['回复模板', `第 ${label} 页`, ''];
    const buttons = [];
    for (const [index, key] of items.entries()) {
        const number = offset + index + 1;
        const id = Number(key.name.split(':').at(-1));
        const preview = key.metadata?.preview ?? await env.TOPIC_MAP.get(key.name);
        text.push(`${number}. ${limitText(preview ?? '', 80)}`);
        buttons.push([`#${number}`, go(`template:${id}:${page}`)]);
    }
    if (!items.length) text.push('暂无回复模板。');
    text.push('', '在访客话题发送 /r <编号> 使用模板。');
    const rows = [buttons.slice(0, 5), buttons.slice(5), navigation].filter(row => row.length);
    return { text: text.join('\n'), rows: [...rows, buttonRow('➕ 添加模板', ask('templateadd')), backToMenu] };
}

async function templateDetail(env, id, listPage) {
    const back = buttonRow('⬅️ 返回', go(`templates:${positiveNumber(listPage)}`));
    const messageId = userIdFrom(id);
    const value = messageId && await env.TOPIC_MAP.get(templateKey(env.SUPERGROUP_ID, messageId));
    if (!value) return { text: '找不到这条回复模板。', rows: [back] };
    return {
        text: `${limitText(value, 3950)}\n\n请选择操作。`,
        rows: [buttonRow('❌ 删除', set(`templatedel:${messageId}:${positiveNumber(listPage)}`)), back],
    };
}

export function createUserManagement({ tgCall }) {
    function prompt(operation) {
        const prompts = {
            banadd: '请回复这条消息，发送要封禁的 Telegram 用户 ID。',
            templateadd: '请回复这条消息，输入回复模板的完整文字。',
        };
        return prompts[operation] && `${prompts[operation]}发送 /cancel 取消。`;
    }

    async function page(env, section) {
        const [name, first, second] = section.split(':');
        if (name === 'banned') return bannedPage(env, first);
        if (name === 'banuser') return bannedDetail(env, first, second);
        if (name === 'templates') return templatesPage(env, first);
        if (name === 'template') return templateDetail(env, first, second);
        return { text: '菜单已过期。', rows: [backToMenu] };
    }

    async function handleTemplate(command, userId, env) {
        const keys = await templates(env);
        if (!keys.length) return { text: '暂无回复模板，请在 /help → 回复模板 中添加。' };
        if (!command.argument) {
            const lines = await Promise.all(keys.slice(0, 30).map(async (key, index) => {
                const preview = key.metadata?.preview ?? await env.TOPIC_MAP.get(key.name);
                return `${index + 1}. ${limitText(preview ?? '', 75)}`;
            }));
            const footer = keys.length > 30 ? `\n完整列表共 ${keys.length} 条，见「回复模板」。` : '';
            return { text: `回复模板\n\n${lines.join('\n')}${footer}\n\n发送 /r <编号> 使用模板。` };
        }
        const number = userIdFrom(command.argument);
        const key = number && keys[number - 1];
        const value = key && await env.TOPIC_MAP.get(key.name);
        if (!value) return { text: '没有这个编号的回复模板。发送 /r 查看可用模板。' };
        const result = await tgCall(env, 'sendMessage', { chat_id: userId, text: value });
        return { text: result.ok ? `已发送回复模板 #${number}。` : `回复模板 #${number} 发送失败。` };
    }

    async function apply(env, operation, message) {
        const [action, id, listPage] = operation.split(':');
        if (action === 'banadd') {
            const userId = userIdFrom(message?.text?.trim());
            if (!userId) return { text: '请输入有效的 Telegram 用户 ID。', page: 'banned' };
            await env.TOPIC_MAP.put(`banned:${userId}`, '1', { metadata: { at: Date.now() } });
            return { text: `已封禁用户 ${userId}。`, page: 'banned' };
        }
        if (action === 'unban') {
            const userId = userIdFrom(id);
            if (!userId) return { text: '无效的 Telegram 用户 ID。', page: 'banned' };
            await env.TOPIC_MAP.delete(`banned:${userId}`);
            return { text: `已解除用户 ${userId} 的封禁。`, page: 'banned' };
        }
        if (action === 'templateadd') {
            const text = message?.text?.trim();
            const messageId = userIdFrom(message?.message_id);
            if (!text || text.length > 4096 || !messageId) return { text: '请输入不超过 4096 个字符的模板文字。', page: 'templates' };
            await env.TOPIC_MAP.put(templateKey(env.SUPERGROUP_ID, messageId), text, { metadata: { preview: limitText(text, 80) } });
            return { text: '已添加回复模板。', page: 'templates' };
        }
        if (action === 'templatedel') {
            const messageId = userIdFrom(id);
            if (messageId) await env.TOPIC_MAP.delete(templateKey(env.SUPERGROUP_ID, messageId));
            return { text: '已删除回复模板。', page: `templates:${positiveNumber(listPage)}` };
        }
        return { text: '菜单操作已过期。' };
    }

    return { page, apply, prompt, handleTemplate };
}
