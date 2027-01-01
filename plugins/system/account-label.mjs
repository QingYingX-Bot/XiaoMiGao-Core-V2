// Only presentation uses a nickname. Never substitute it into an identity or query.
export function accountLabel(value, archived = undefined, bot = globalThis.Bot, adapter = undefined) {
    const id = String(value ?? '');
    const live = bot?.bots?.[id];
    const source = live?.adapter?.id || live?.version?.id;
    const match = !source || !adapter || String(source).toLowerCase() === String(adapter).toLowerCase();
    for (const raw of [match && live?.nickname, archived, match && live?.name]) {
        if (typeof raw !== 'string')
            continue;
        const name = raw.replace(/[\x00-\x1f\x7f]/g, ' ').trim();
        if (name && name !== id && !/^\d+$/.test(name))
            return name.endsWith('(' + id + ')') ? name : name + '(' + id + ')';
    }
    return id || '未知账号';
}
