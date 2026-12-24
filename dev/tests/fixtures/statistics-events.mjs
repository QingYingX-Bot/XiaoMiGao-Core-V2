export const meta = { source: 'test', app: '123', bot: '456', self: 'platform', nickname: 'Bot' }

export function textParts(content) {
  return [{ type: 'text', text: content }]
}

export function messageEvent(id, options = {}) {
  const content = options.content ?? 'hello'
  return {
    normalized: true,
    source: options.source ?? 'test',
    type: 'message',
    id: options.eventId ?? 'evt' + id,
    scene: options.scene ?? 'group',
    conversation: options.conversation ?? 'g',
    conversationName: options.conversationName,
    timestamp: options.timestamp ?? Date.now(),
    account: { app: '123', bot: '456', self: 'platform', ...(options.account || {}) },
    sender: {
      id: options.user ?? 'alice',
      memberId: options.scene === 'private' ? undefined : (options.memberId ?? options.user ?? 'alice'),
      userId: options.scene === 'private' ? (options.user ?? 'alice') : options.userId,
      nickname: options.nickname ?? 'user',
      card: options.card ?? 'card',
      role: options.role ?? 'member',
      avatar: options.avatar,
      isBot: options.isBot ?? false,
      ...(options.sender || {}),
    },
    message: {
      id: options.messageId ?? id,
      content,
      parts: options.parts ?? textParts(content),
      index: options.index,
      sequence: options.sequence,
      type: options.messageType,
      replyTo: options.replyTo,
      replyIndex: options.replyIndex,
      timestamp: options.timestamp ?? Date.now(),
      mentionBot: options.mentionBot ?? false,
      ...(options.message || {}),
    },
    ...(options.requireDispatch ? { requireDispatch: true } : {}),
    ...(options.extra || {}),
  }
}

export function profileEvent(conversation, profile = {}, options = {}) {
  return {
    normalized: true,
    source: options.source ?? 'test',
    type: 'profile',
    id: options.id ?? 'profile-' + conversation,
    scene: options.scene ?? 'group',
    conversation,
    timestamp: options.timestamp ?? Date.now(),
    account: { app: '123', bot: '456', self: 'platform', ...(options.account || {}) },
    profile,
    raw: options.raw,
  }
}

export function noticeEvent(action, options = {}) {
  return {
    normalized: true,
    source: options.source ?? 'test',
    type: 'notice',
    id: options.id ?? 'notice-' + action,
    action,
    scene: options.scene ?? 'group',
    conversation: options.conversation ?? 'g',
    timestamp: options.timestamp ?? Date.now(),
    account: { app: '123', bot: '456', self: 'platform', ...(options.account || {}) },
    member: options.member,
    sender: options.sender,
    recalledMessageId: options.recalledMessageId,
    receiveScope: options.receiveScope,
    data: options.data ?? {},
  }
}

export function connectionEvent(state, options = {}) {
  return {
    normalized: true,
    source: options.source ?? 'test',
    type: 'connection',
    id: options.id ?? 'connection-' + state,
    action: options.action ?? state,
    connectionState: state,
    scene: options.scene,
    conversation: options.conversation,
    receiveScope: options.receiveScope,
    timestamp: options.timestamp ?? Date.now(),
    account: { app: '123', bot: '456', self: 'platform', ...(options.account || {}) },
  }
}

export function auditEvent(action, audit, options = {}) {
  return {
    normalized: true,
    source: options.source ?? 'test',
    type: 'audit',
    id: options.id ?? 'audit-' + action,
    action,
    scene: options.scene ?? 'group',
    conversation: options.conversation ?? 'g',
    timestamp: options.timestamp ?? Date.now(),
    account: { app: '123', bot: '456', self: 'platform', ...(options.account || {}) },
    audit,
  }
}
