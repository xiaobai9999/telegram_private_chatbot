const PAGE_SIZE = 10;
const BROADCAST_BATCH_SIZE = 25;
const BROADCAST_TTL_SECONDS = 300;
const BANNED_PREFIX = 'banned:';
const TEMPLATE_PREFIX = 'bf:template:';
const BROADCAST_PREFIX = 'bf:broadcast:';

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

function forumThread(threadId) {
    return Number(threadId) > 1 ? Number(threadId) : undefined;
}

function groupTarget(env, threadId) {
    return { chat_id: env.SUPERGROUP_ID, message_thread_id: forumThread(threadId) };
}

function keyboard(rows) {
    return { inline_keyboard: rows.map(row => row.map(([text, action]) => ({ text, callback_data: `admin:${action}` }))) };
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

export function createUserManagement({ tgCall, randomId }) {
    const activeBroadcasts = new Set();

    function prompt(operation) {
        const prompts = {
            banadd: '请回复这条消息，发送要封禁的 Telegram 用户 ID。',
            templateadd: '请回复这条消息，输入回复模板的完整文字。',
            broadcast: '请在这条消息上选择「回复」，发送要广播的文字、图片、视频、文件或贴纸。',
        };
        return prompts[operation] && `${prompts[operation]}发送 /cancel 取消。`;
    }

    async function page(env, section) {
        const [name, first, second] = section.split(':');
        if (name === 'banned') return bannedPage(env, first);
        if (name === 'banuser') return bannedDetail(env, first, second);
        if (name === 'templates') return templatesPage(env, first);
        if (name === 'template') return templateDetail(env, first, second);
        if (name === 'broadcast') {
            return {
                text: '广播消息\n\n向已有访客话题的用户发送一条消息。支持文字、图片、视频、文件或贴纸，确认预览后才会发送。',
                rows: [buttonRow('发送广播内容', ask('broadcast')), backToMenu],
            };
        }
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

    async function prepareBroadcast(env, message, { operatorId, threadId }) {
        if (!operatorId || !message?.message_id || !(message.text || message.photo || message.video || message.document || message.sticker)) {
            return { text: '请发送文字、图片、视频、文件或贴纸。', page: 'broadcast' };
        }
        const id = randomId(12);
        const rows = [[['✅ 确认广播', set(`broadcastsend:${id}`)], ['取消', set(`broadcastcancel:${id}`)]]];
        const preview = await tgCall(env, 'copyMessage', {
            ...groupTarget(env, threadId),
            from_chat_id: env.SUPERGROUP_ID,
            message_id: message.message_id,
            reply_markup: keyboard(rows),
        });
        if (!preview.ok || !preview.result?.message_id) return { text: '无法预览广播内容。', page: 'broadcast' };
        const draft = {
            groupId: env.SUPERGROUP_ID,
            operatorId,
            threadId: forumThread(threadId) ?? null,
            originalMessageId: message.message_id,
            previewId: preview.result.message_id,
            sent: 0,
            failed: 0,
        };
        await env.TOPIC_MAP.put(BROADCAST_PREFIX + id, JSON.stringify(draft), { expirationTtl: BROADCAST_TTL_SECONDS });
        return { text: '上方是广播预览。请核对内容，再点「确认广播」。' };
    }

    async function deliverBroadcastBatch(env, id, draft, scope) {
        const key = BROADCAST_PREFIX + id;
        const target = groupTarget(env, scope.threadId);
        try {
            const batch = await env.TOPIC_MAP.list({ prefix: 'user:', cursor: draft.cursor, limit: BROADCAST_BATCH_SIZE });
            const recipients = batch.keys.map(item => userIdFrom(item.name.slice('user:'.length))).filter(Boolean);
            for (let offset = 0; offset < recipients.length; offset += 6) {
                const delivered = await Promise.allSettled(recipients.slice(offset, offset + 6).map(chatId => tgCall(env, 'copyMessage', {
                    chat_id: chatId,
                    from_chat_id: env.SUPERGROUP_ID,
                    message_id: draft.originalMessageId,
                }, 4500)));
                for (const result of delivered) {
                    if (result.status === 'fulfilled' && result.value.ok) draft.sent++;
                    else draft.failed++;
                }
            }
            const summary = `已发送 ${draft.sent} 人，失败 ${draft.failed} 人。`;
            if (batch.list_complete) {
                await env.TOPIC_MAP.delete(key);
                await tgCall(env, 'sendMessage', { ...target, text: `广播完成。${summary}` });
                return;
            }
            // Use a new callback message for the next batch, so an old confirm button cannot restart a batch.
            const rows = [[['继续发送', set(`broadcastsend:${id}`)], ['停止广播', set(`broadcastcancel:${id}`)]]];
            const result = await tgCall(env, 'sendMessage', {
                ...target, text: `${summary}\n还有访客待发送。`, reply_markup: keyboard(rows),
            });
            if (!result.ok || !result.result?.message_id) throw new Error('broadcast_progress_not_sent');
            draft.previewId = result.result.message_id;
            draft.cursor = batch.cursor;
            await env.TOPIC_MAP.put(key, JSON.stringify(draft), { expirationTtl: BROADCAST_TTL_SECONDS });
        } catch {
            await tgCall(env, 'sendMessage', { ...target, text: `广播中断。已发送 ${draft.sent} 人，失败 ${draft.failed} 人。` });
        } finally {
            activeBroadcasts.delete(id);
        }
    }

    async function handleBroadcastAction(env, action, id, scope) {
        if (!/^[a-z0-9]{1,30}$/i.test(id ?? '')) return { text: '广播已过期。' };
        const draft = await getJson(env, BROADCAST_PREFIX + id);
        if (!draft || draft.groupId !== env.SUPERGROUP_ID || draft.previewId !== scope.messageId) {
            return { text: '这条广播确认已处理或已失效。' };
        }
        if (String(draft.operatorId) !== String(scope.operatorId) || draft.threadId !== (forumThread(scope.threadId) ?? null)) {
            return { text: '只有发起这次广播的管理员可确认或取消。' };
        }
        if (activeBroadcasts.has(id)) return { text: '这一批广播正在处理。' };
        activeBroadcasts.add(id);
        // Telegram removes the confirmation keyboard atomically. An identical second edit fails.
        let removed;
        try {
            removed = await tgCall(env, 'editMessageReplyMarkup', {
                chat_id: env.SUPERGROUP_ID,
                message_id: scope.messageId,
                reply_markup: { inline_keyboard: [] },
            });
        } catch {
            activeBroadcasts.delete(id);
            return { text: '未能确认这条广播，请重新打开广播菜单。', page: 'broadcast' };
        }
        if (!removed.ok) {
            activeBroadcasts.delete(id);
            return { text: '这条广播已处理或无法确认。' };
        }
        if (action === 'broadcastcancel') {
            try {
                await env.TOPIC_MAP.delete(BROADCAST_PREFIX + id);
                return { text: draft.sent ? `已停止广播，已发送 ${draft.sent} 人。` : '已取消广播。', page: 'broadcast' };
            } finally {
                activeBroadcasts.delete(id);
            }
        }
        const running = deliverBroadcastBatch(env, id, draft, scope);
        if (scope.ctx?.waitUntil) scope.ctx.waitUntil(running);
        else await running;
        return { text: '正在发送这一批广播，完成后会在本话题显示结果。' };
    }

    async function apply(env, operation, message, scope = {}) {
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
        if (action === 'broadcast') return prepareBroadcast(env, message, scope);
        if (action === 'broadcastsend' || action === 'broadcastcancel') return handleBroadcastAction(env, action, id, scope);
        return { text: '菜单操作已过期。' };
    }

    return { page, apply, prompt, handleTemplate };
}
