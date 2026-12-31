const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../src/app.js'), 'utf8');
const functions = [
  'canSendToAgent', 'fusionSendableTargets', 'sendableTargets', 'chatMemberEntries',
  'chatMemberName', 'chatMessageRecipient', 'chooseChatMember', 'focusAfterChatMemberPick', 'setAgentTargets',
  'chatRecipientStorageKey', 'readPersistedAgentTargets', 'persistAgentTargets',
  'getSelectedAgentIds', 'setAgentTargetWarning', 'restoreAgentTargets', 'updateMessageRecipient',
  'syncChatMemberSelection',
].map(name => {
  const start = source.indexOf(`function ${name}(`);
  const end = source.indexOf('\n}', start);
  assert.ok(start >= 0 && end > start, name);
  return source.slice(start, end + 2);
}).join('\n');

function fixture() {
  const agents = [
    { id: 'a', name: '审查', display_name: '审查 (A)', enabled: true, selectable: true },
    { id: 'b', name: '测试', display_name: '测试 (B)', enabled: true, selectable: true },
    { id: 'off', name: '构建', enabled: false, selectable: true },
    { id: 'system', system: true, enabled: true, selectable: false },
  ];
  const boxes = ['a', 'b', 'off', 'fusion:t'].map(value => ({ value, checked: ['a','b'].includes(value) }));
  const store = new Map();
  const warning = { dataset: {} };
  const input = { value: '待发送的草稿', focus() { this.focused = true; } };
  const changes = [];
  const context = {
    agentRegistry: { agents, active_agent_ids: ['a'] }, activeSessionId: 'a',
    activeChatRoomId: 'r1', activeWorkspaceKey: 'demo', chatRecipientStoragePrefix: 'targets.',
    fusionTeams: [
      { name: '研发', target_id: 'fusion:t', enabled: true, sendable: true },
      { name: '停用', target_id: 'fusion:off', enabled: false, sendable: true },
    ],
    localStorage: { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) },
    document: {
      querySelectorAll: selector => selector.endsWith(':checked') ? boxes.filter(b => b.checked) : boxes,
      querySelector: selector => selector.includes('message-input') ? input : warning,
    },
    window: { CoolzhuChatExperience: { recipientTargetsChanged: ids => changes.push(Array.from(ids)) } },
    chatLayoutIsNarrow: () => false, updateAgentTriggerText() {}, renderComposerDelivery() {},
  };
  vm.runInNewContext(functions, context);
  return { app: context, selected: () => Array.from(context.getSelectedAgentIds()), changes, input, warning, boxes };
}

test('成员包含当前会话、停用会话和可用团队，隐藏系统项，阻止选择失效目标', () => {
  const { app, selected, boxes, changes } = fixture();
  assert.deepEqual(Array.from(app.chatMemberEntries(), item => item.id), ['a', 'b', 'off', 'fusion:t']);
  for (const id of ['off', 'missing', 'system', 'fusion:off']) assert.equal(app.setAgentTargets([id]), false);
  boxes[1].disabled = true;
  assert.equal(app.setAgentTargets(['b']), false);
  boxes[1].disabled = false;
  app.activeChatRoomId = null;
  assert.equal(app.setAgentTargets(['b']), false);
  assert.deepEqual(selected(), ['a', 'b']);
  assert.deepEqual(changes, []);
});

test('多选整组校验，有失效会话或正在切换环境时原名单保持不变', () => {
  const { app, selected, changes } = fixture();
  assert.equal(app.setAgentTargets([]), false);
  assert.equal(app.setAgentTargets(['b', 'off']), false);
  app.window.CoolzhuChatExperience.changingEnvironment = true;
  assert.equal(app.setAgentTargets(['b', 'fusion:t']), false);
  assert.deepEqual(selected(), ['a', 'b']);
  assert.deepEqual(changes, []);
  app.window.CoolzhuChatExperience.changingEnvironment = false;
  assert.equal(app.setAgentTargets(['b', 'fusion:t']), true);
  assert.deepEqual(selected(), ['b', 'fusion:t']);
  assert.deepEqual(changes, [['b', 'fusion:t']]);
});

test('点击头像把群发改为单人，重复点击不取消，不切换活动会话或清空草稿', () => {
  const { app, selected, changes, input } = fixture();
  app.chooseChatMember('b');
  app.chooseChatMember('b');
  assert.deepEqual(selected(), ['b']);
  assert.deepEqual(changes.at(-1), ['b']);
  assert.equal(app.activeSessionId, 'a');
  assert.equal(input.focused, true);
  assert.equal(input.value, '待发送的草稿');
});

test('按工作区和聊天室恢复选人，名单已失效时等待用户重新选择', () => {
  const { app, selected, warning } = fixture();
  app.chooseChatMember('b');
  app.activeChatRoomId = 'r2';
  app.chooseChatMember('fusion:t');
  app.activeChatRoomId = 'r1';
  app.restoreAgentTargets(app.sendableTargets(), ['a']);
  assert.deepEqual(selected(), ['b']);
  app.activeWorkspaceKey = 'other';
  app.restoreAgentTargets(app.sendableTargets(), ['a']);
  assert.deepEqual(selected(), ['a']);
  app.activeWorkspaceKey = 'demo';
  app.activeChatRoomId = 'r2';
  app.restoreAgentTargets(app.sendableTargets(), ['a']);
  assert.deepEqual(selected(), ['fusion:t']);
  app.fusionTeams = [];
  app.restoreAgentTargets(app.sendableTargets(), ['a']);
  assert.deepEqual(selected(), []);
  assert.equal(warning.dataset.requiresConfirmation, 'true');
  app.chooseChatMember('a');
  assert.equal(warning.dataset.requiresConfirmation, 'false');
});

test('消息头像优先使用会话 ID，旧消息只匹配唯一完整作者，拒绝前缀和重名', () => {
  const { app } = fixture();
  const members = app.chatMemberEntries();
  members.push({ id: 'c', name: '审查', display_name: '审查 (C)' });
  assert.equal(app.chatMessageRecipient(members, 'c', '测试 (B)').id, 'c');
  assert.equal(app.chatMessageRecipient(members, 'deleted', '测试 (B)'), null);
  assert.equal(app.chatMessageRecipient(members, null, '审查 (A)').id, 'a');
  assert.equal(app.chatMessageRecipient(members, null, '审查'), null);
  assert.equal(app.chatMessageRecipient(members, null, '测试助手'), null);
  assert.equal(app.chatMemberName(members[0], members), '审查 (A)');
  members.push({ id: 'd', name: '审查', display_name: '审查 (A)' });
  assert.equal(app.chatMemberName(members[0], members), '审查 (A) · a');
  assert.equal(app.chatMessageRecipient(members, null, '审查 (A)'), null);
  members.push({ id: 'local1', display_name: '本地 (coolzhu-model)' });
  assert.equal(app.chatMessageRecipient(members, null, 'coolzhu-model').id, 'local1');
  members.push({ id: 'local2', display_name: '备用 (coolzhu-model)' });
  assert.equal(app.chatMessageRecipient(members, null, 'coolzhu-model'), null);
});

test('用户消息、工具调用和过程记录的头像不能触发选人', () => {
  const { app } = fixture();
  for (const [role, classes] of [['user', ['user']], ['assistant', ['bot','tool']], ['assistant', ['thought']], ['system', ['bot']]]) {
    const article = { dataset: { messageRole: role }, classList: { contains: name => classes.includes(name) },
      querySelector: () => ({ closest: () => null }) };
    assert.doesNotThrow(() => app.updateMessageRecipient(article));
  }
});

test('同一条消息更新后，头像按最新会话选人，无法识别时清除旧目标', () => {
  const { app, selected } = fixture();
  let button;
  const portrait = { closest: () => button, replaceWith(node) { button = node; }, getAttribute: () => '' };
  const article = {
    dataset: { messageRole: 'assistant', sessionId: 'a' },
    classList: { contains: name => name === 'bot', add() {} },
    querySelector: selector => selector === '.portrait' ? portrait : { textContent: '审查 (A)' },
  };
  app.document.createElement = () => ({
    dataset: {}, append() {}, setAttribute(name, value) { this[name] = value; },
    addEventListener(event, listener) { this[event] = listener; },
  });
  Object.assign(app, { sessionById: () => null, avatarForSession: item => item.id, avatarUrl: id => id });
  app.updateMessageRecipient(article);
  assert.equal(button['aria-label'], '发给 审查');
  article.dataset.sessionId = 'b';
  app.updateMessageRecipient(article);
  button.click();
  assert.deepEqual(selected(), ['b']);
  article.dataset.sessionId = 'removed';
  app.updateMessageRecipient(article);
  assert.equal(button.disabled, true);
  assert.equal(button.dataset.chatRecipient, undefined);
  assert.equal(button['aria-pressed'], 'false');
});

test('回复进行中切换的是下一条的收件人，失效名单明确提示重新确认', () => {
  const { app, warning } = fixture();
  const label = {}, names = {};
  const current = {
    querySelector: selector => selector.includes('recipient-label') ? label : names,
    setAttribute(name, value) { this[name] = value; },
    classList: { toggle() {} },
  };
  app.document.querySelector = selector => selector.includes('recipient-current') ? current : warning;
  app.document.querySelectorAll = () => [];
  app.activeChatAbortController = null;
  app.activeServerTurnId = 'turn-1';
  app.syncChatMemberSelection(['b']);
  assert.equal(label.textContent, '下一条发给');
  assert.equal(names.textContent, '测试');
  app.activeServerTurnId = null;
  app.syncChatMemberSelection(['a', 'b']);
  assert.equal(label.textContent, '群发 2 人');
  assert.equal(names.textContent, '审查');
  assert.equal(names.title, '审查、测试');
  assert.match(current['aria-label'], /群发 2 人 审查、测试/);
  app.activeServerTurnId = 'turn-2';
  app.syncChatMemberSelection(['a', 'b']);
  assert.equal(label.textContent, '下一条群发 2 人');
  assert.equal(names.title, '审查、测试');
  warning.dataset.requiresConfirmation = 'true';
  app.syncChatMemberSelection(['b']);
  assert.equal(names.textContent, '请重新确认名单');
});
