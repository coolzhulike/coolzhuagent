'use strict';
const $ = id => document.getElementById(id);
const key = location.hash.slice(1) || sessionStorage.getItem('lan-session');
history.replaceState(null, '', '/');
if (key) sessionStorage.setItem('lan-session', key);
const state = { info:null, overview:null, tab:'chats', room:null, preview:null, join:false, quote:null, selected:[], page:null, older:[], sync:false, busy:false };
const tr = {online:'已连接', offline:'连接未知', waiting:'等待核对', revoked:'已停用', refresh:'授权变化', limited:'已限流', error:'同步异常'};
function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}
async function post(payload) {
  const response = await fetch('/local', {method:'POST', credentials:'omit', headers:{'Content-Type':'application/json',Authorization:'Bearer '+key},body:JSON.stringify(payload)});
  const result = await response.json().catch(()=>null);
  if (!response.ok) throw Error(result?.error || (response.status===403?'本机会话已失效，请从应用重新打开':'无法完成此操作'));
  return result;
}
const invoke = (op, fields={}) => post({op:'terminal',command:{op,...fields}});
let hideTimer;
function toast(message) {
  if ($('dialog').open) { $('dialog-error').textContent=message; return; }
  $('toast').textContent=message;
  $('toast').hidden=false;
  clearTimeout(hideTimer);
  hideTimer=setTimeout(()=>$('toast').hidden=true,4600);
}
const guarded = fn => async e => { try { await fn(e); } catch (err) { toast(err.message); } };
function button(label,action,cls='') {
  const b=el('button',cls,label);
  b.type='button';
  b.onclick=guarded(action);
  return b;
}

function label(text,node) {
  const wrap=el('label','',text); wrap.append(node); return wrap;
}
function choice(text,checked=false,change) {
  const input=el('input'); input.type='checkbox'; input.checked=checked;
  if(change) input.onchange=guarded(()=>change(input.checked));
  const wrap=el('label','check');wrap.append(input,el('span','',text));
  return wrap;
}
function modal(title,...nodes) {
  $('dialog-title').textContent=title;
  $('dialog-error').textContent='';
  $('dialog-body').replaceChildren(...nodes);
  if (!$('dialog').open) $('dialog').showModal();
}
const dismiss=()=>$('dialog').close();
$('close').onclick=dismiss;
$('dialog').onclose=()=>{if(!$('dialog').open)$('dialog-body').replaceChildren();};
function confirmAction(title,description,action,verb='确认') {
  modal(title,el('p','',description),button(verb,async()=>{
    await action(); dismiss(); await refresh();
  },'primary'));
}
const current=()=>state.overview?.rooms.find(r=>r.id===state.room);
const me=r=>r?.members.find(m=>m.device===state.info.device);
const finger=value=>el('code','fingerprint',value.match(/.{1,8}/g).join(' '));
const byDevice=device=>state.overview?.contacts.find(c=>c.device===device);
const other=r=>r?.members.find(m=>m.device!==state.info.device);
const titleOf=r=>r.direct?(other(r)?.label||r.title):r.title;
const avatar=(title,human=false)=>el('div','avatar'+(human?' human':''),Array.from(title)[0]||'?');
function person(title,note,human,action,count=0) {
  const p=action?button('',action,'person'):el('div','person');
  const content=el('div','grow');
  content.append(el('strong','',title),el('div','small',note));
  p.append(avatar(title,human),content);
  if(count>0)p.append(el('span','count',count>99?'99+':String(count)));
  p.title=title;
  return p;
}
function setupMode(join) {
  state.join=join; state.preview=null;
  $('host-fields').hidden=join;
  $('join-fields').hidden=!join;
  $('start-tab').setAttribute('aria-pressed',!join);
  $('join-tab').setAttribute('aria-pressed',join);
  $('trust').checked=false;
  $('proof').replaceChildren();
  $('begin').textContent=join?'发送配对申请':'创建并启动';
  setupValid();
}
function setupValid() {
  $('begin').disabled=state.busy||!$('trust').checked||!$('label').value.trim()||(state.join&&!state.preview);
}
$('start-tab').onclick=()=>setupMode(false);
$('join-tab').onclick=()=>setupMode(true);
$('code').oninput=()=>setupMode(true);
$('address').oninput=()=>setupMode(false);
$('trust').onchange=setupValid;
$('label').oninput=setupValid;
$('preview').onclick=guarded(async()=>{
  const code=$('code').value.trim();
  const proof=await post({op:'preview',code});
  if (code!==$('code').value.trim()||!state.join)return;
  state.preview=proof;
  $('trust').checked=false;
  $('proof').replaceChildren(el('strong','',proof.address),el('span','small','与管理端核对 Hub 证书'),finger(proof.fingerprint),el('span','small','请管理端核对本机设备指纹'),finger(proof.device));
  setupValid();
});
$('begin').onclick=guarded(async()=>{
  if($('begin').disabled)return;
  const label=$('label').value.trim(),trust=$('trust').checked;
  state.busy=true;setupValid();
  try {
    if(state.join)await post({op:'join',label,trust,device:state.preview.device,ticket:state.preview.ticket});
    else await post({op:'start',address:$('address').value.trim(),trust,label});
  } finally {
    state.busy=false;setupValid();await boot();
  }
});
function theme(light) {
  document.documentElement.classList.toggle('light',light);
  $('theme').textContent=light?'深色':'浅色';
}
theme(localStorage.getItem('theme')?localStorage.getItem('theme')==='light':matchMedia('(prefers-color-scheme:light)').matches);
$('theme').onclick=()=>{
  const light=!document.documentElement.classList.contains('light');
  localStorage.setItem('theme',light?'light':'dark');theme(light);
};

async function invite() {
  const item=await post({op:'invite'});
  const img=el('img','qr');
  img.alt='配对二维码，包含一次性邀请';
  img.src='data:image/svg+xml;base64,'+item.qr;
  const code=el('textarea');
  code.value=item.code;code.readOnly=true;code.rows=2;
  modal('邀请设备',el('p','small','只给可信设备扫码或传递配对码。'+new Date(item.expires_ms).toLocaleTimeString()+' 到期，限用一次。'),
    img,el('strong','','Hub 证书指纹'),finger(state.info.fingerprint),label('手工配对码',code),
    button('复制配对码',async e=>{
      try{await navigator.clipboard.writeText(item.code);e.target.textContent='已复制';}
      catch {code.focus();code.select();$('dialog-error').textContent='配对码已选中，请手工复制。';}
    },'primary'));
}
function review(p) {
  const name=p.label||'未使用的邀请';
  const reject=button(p.device?'拒绝申请':'作废邀请',async()=>{
    await post({op:'decide',ticket:p.ticket,approve:null}); dismiss(); await refresh();
  },'danger');
  const nodes=[el('strong','',name),el('p','small',new Date(p.expires_ms).toLocaleTimeString()+' 到期')];
  if(p.device){
    const approve=button('批准设备',async()=>{
      await post({op:'decide',ticket:p.ticket,approve:p.device});dismiss();await refresh();
    },'primary');
    approve.disabled=true;
    const ai=button('登记为专用 AI',()=>lanHost.bind(p));
    ai.disabled=true;
    nodes.push(finger(p.device),choice('已与申请端核对完整设备指纹。批准后还需要单独邀请入群。',false,v=>{approve.disabled=ai.disabled=!v}),approve,ai);
  }
  modal('核对配对请求',...nodes,reject);
}
function reapply() {
  const input=el('textarea'),name=el('input');
  name.value='我的电脑';
  const ok=button('重新申请',async()=>{
    await post({op:'reapply',label:name.value.trim(),code:input.value.trim(),trust:true});
    dismiss();await refresh();
  },'primary');
  ok.disabled=true;
  modal('重新申请',label('设备名称',name),label('同一 Hub 的新配对码',input),finger(state.info.fingerprint),
    choice('确认继续信任此 Hub',false,v=>ok.disabled=!v),ok);
}
function createDialog(peer=null) {
  const available=state.overview.contacts.filter(c=>c.device!==state.info.device);
  if(peer){
    const existing=state.overview.rooms.find(r=>r.direct&&other(r)?.device===peer.device);
    if(existing)return openRoom(existing.id);
  }
  const name=el('input');name.placeholder='例如，产品讨论';name.maxLength=32;
  const picks=available.map(c=>choice(c.label+' · '+lanHost.status(c)+' · '+c.device.slice(0,8)));
  const room=crypto.randomUUID();
  const action=button(peer?'开始私聊':'创建群聊',async e=>{
    const title=peer?'私聊':name.value.trim();
    if(!title)throw Error('请填写群名');
    const others=peer?[peer.device]:available.filter((_,i)=>picks[i].firstChild.checked).map(c=>c.device);
    e.target.disabled=true;
    try {
      state.overview=await invoke('create',{data:{room,title,others,direct:!!peer}});
      dismiss();await openRoom(room);await refresh();
    } finally{e.target.disabled=false;}
  },'primary');
  if(peer)modal('私聊',person(peer.label,lanHost.status(peer)+' · '+peer.device.slice(0,12),!peer.is_agent),action);
  else modal('新建群聊',label('群名称',name),el('p','small','可先创建群聊，稍后加入已配对的成员。'),...picks,action);
}
function membersDialog(r) {
  const people=state.overview.contacts.filter(c=>!r.members.some(m=>m.device===c.device));
  const options=people.map(c=>person(c.label,lanHost.status(c)+' · 从加入后开始接收 · '+c.device.slice(0,8),!c.is_agent,()=>change(r,c,true)));
  modal('添加成员',...(options.length?options:[el('p','','没有其他已配对的设备。')]));
}
function change(r,person,add) {
  confirmAction(add?'添加成员':'移除成员',person.label+' · '+person.device.slice(0,10)+(add?' 将从加入后开始接收消息。':' 将无法继续收发本群消息。'),async()=>{
    state.overview=await invoke('member',{data:{room:r.id,epoch:r.epoch,device:person.device,add}});
  });
}
function deviceOptions(c) {
  const nodes=[finger(c.device),...lanHost.controls(c)];
  if(c.device!==state.info.device){
    if(!lanHost.dedicated())nodes.push(button('发起私聊',()=>{dismiss();return createDialog(c);},'primary'));
    if(state.info.hosting)nodes.push(button('撤销设备',()=>confirmAction('撤销设备',c.label+' 将失去此 Hub 的全部权限，其创建的会话会冻结。已送到设备的历史仍可能保留。',()=>post({op:'revoke',device:c.device}),'确认撤销'),'danger'));
  }
  modal(c.label,...nodes);
}

function showSide() {
  const {tab,overview:o,info}=state;
  for(const btn of document.querySelectorAll('[data-tab]'))btn.setAttribute('aria-pressed',btn.dataset.tab===tab);
  $('side-title').textContent={chats:'会话',contacts:'联系人',devices:'设备',tasks:'任务'}[tab];
  $('new').hidden=lanHost.dedicated()||!o.paired||tab==='tasks'||(tab==='devices'&&!info.hosting);
  $('new').textContent=tab==='devices'?'＋ 邀请':'＋ 新建群聊';
  $('new').onclick=guarded(()=>tab==='devices'?invite():createDialog());
  const list=$('side-content');
  const focus=document.activeElement;
  const idx=[...list.children].indexOf(focus);
  const nodes=[];
  if(tab==='chats'){
    for(const r of o.rooms){
      const flag=[r.stats.preferences.pinned?'置顶':'',r.stats.preferences.muted?'静音':'',r.stats.failed?'发送异常':'',r.stats.pending?r.stats.pending+' 条待发':''].filter(Boolean).join(' · ');
      const hint=r.direct?(other(r)?.role==='agent'?lanHost.status(byDevice(other(r).device)):other(r)?.online?'对方在线':'连接未知'):r.members.length+' 位成员';
      const row=person(titleOf(r),flag||hint,r.direct&&other(r)?.role!=='agent',()=>openRoom(r.id),r.stats.unread);
      row.dataset.room=r.id;row.setAttribute('aria-current',r.id===state.room);nodes.push(row);
    }
    if(!nodes.length)nodes.push(el('p','small',o.paired?(lanHost.dedicated()?'由真人邀请加入会话。请在任务页启动 AI。':'从联系人发起私聊，或新建群聊。'):'配对后会话将出现在这里。'));
  }else if(tab==='contacts'){
    for(const c of o.contacts.filter(c=>c.device!==info.device)){
      nodes.push(person(c.label,lanHost.status(c)+' · '+c.device.slice(0,10),!c.is_agent,()=>deviceOptions(c)));
    }
    if(!nodes.length)nodes.push(el('p','small','还没有其他已配对的联系人。'));
    if(info.hosting)nodes.push(button('邀请设备',invite));
  }else if(tab==='devices'){
    nodes.push(el('strong','',info.hosting?'本机托管 Hub':'可信 Hub'),el('code','fingerprint',info.address),el('span','small','Hub 证书指纹'),finger(info.fingerprint),el('span','small','本机设备指纹'),finger(info.device));
    if(info.hosting){
      nodes.push(el('h3','','待核对'));
      for(const c of state.candidates||[])nodes.push(button(c.label?'核对 · '+c.label:'未使用的邀请 · '+c.ticket.slice(0,6),()=>review(c)));
      if(!state.candidates?.length)nodes.push(el('p','small','暂无配对申请'));
    }else if(!o.paired&&o.status!=='revoked')nodes.push(button('使用新的配对码',reapply));
    nodes.push(...lanHost.nodes(),el('h3','','已配对设备'));
    for(const c of o.contacts)nodes.push(person(c.label,lanHost.status(c)+' · '+(c.device===info.device?'本机':c.device.slice(0,12)),!c.is_agent,()=>deviceOptions(c)));
    nodes.push(el('p','small','Hub 可读取消息。退出后保留本机身份和历史。'),button('退出本机服务',()=>confirmAction('退出本机服务',info.hosting?'其他设备将暂停同步，未发消息留在各自本机。':'本机将暂停收发消息。',stopPanel,'退出'),'danger'));
  }else nodes.push(...lanTasks.list());
  list.replaceChildren(...nodes);
  if(idx>=0)list.children[idx]?.focus({preventScroll:true});
  const self=byDevice(info.device);
  $('profile').replaceChildren(person(self?.label||'本机',info.hosting?'人 · Hub 管理员':lanHost.status(self)+' · '+info.device.slice(0,8),!self?.is_agent,()=>tabTo('devices')));
}
function tabTo(tab) {
  state.tab=tab;
  $('shell').classList.remove('chat-open');
  $('inspector').classList.remove('open');
  showSide();
  if(tab==='tasks')void guarded(refresh)();
}
document.querySelectorAll('[data-tab]').forEach(b=>b.onclick=()=>tabTo(b.dataset.tab));
$('back').onclick=()=>tabTo('chats');
$('details').onclick=()=>$('inspector').classList.add('open');
$('hide-details').onclick=()=>$('inspector').classList.remove('open');
function details(r){
  $('room-name').textContent=titleOf(r);
  $('room-hint').textContent=(r.direct?'私聊':'群聊')+' · '+r.members.filter(m=>m.online).length+'/'+r.members.length+' 在线';
  const owner=me(r)?.role==='owner';
  const ai=lanAgents.agents(r);
  const people=r.members.filter(m=>m.role!=='agent');
  const nodes=[el('h3','','真人 · '+people.length)];
  for(const m of [...people,...ai]){
    if(m===ai[0])nodes.push(el('h3','','AI · '+ai.length));
    const note=m.role==='agent'?lanHost.status(byDevice(m.device)):(m.role==='owner'?'群主 · ':'')+'人 · '+(m.online?'在线':'连接未知');
    const row=person(m.label,note,m.role!=='agent',()=>{
      const tools=[finger(m.device),...lanAgents.actions(r,m)];
      if(!r.direct&&owner&&m.device!==state.info.device)tools.push(button('移除成员',()=>change(r,m,false),'danger'));
      modal(m.label,...tools);
    });
    if(m.role==='agent'?byDevice(m.device)?.host?.online:m.online)row.lastChild.lastChild.classList.add('online');
    nodes.push(row);
  }
  if(!r.direct&&owner)nodes.push(button('添加成员',()=>membersDialog(r)));
  if(ai.length)nodes.push(...lanAgents.settings(r));
  nodes.push(el('h3','','本机偏好'));
  for(const [property,title] of [['pinned','置顶会话'],['muted','静音'],['share_read','分享已读进度']]){
    nodes.push(choice(title,r.stats.preferences[property],async value=>{
      const prefs={...r.stats.preferences,[property]:value};
      await invoke('preferences',{room:r.id,value:prefs});await refresh();
    }));
  }
  nodes.push(el('p','small','发送时按成员快照统计回执。未分享已读进度的设备只显示已送达。'));
  if(!lanHost.dedicated()&&(!owner||r.direct))nodes.push(button('退出会话',()=>confirmAction('退出会话',r.direct?'双方将停止收发这段私聊。':'退出后将无法继续收发本群消息。',async()=>{
    state.overview=await invoke('leave',{data:{room:r.id,epoch:r.epoch}});
    $('shell').classList.remove('chat-open');
  }),'danger'));
  $('room-info').replaceChildren(...nodes);
}

function richText(node,text) {
  const segments=text.split('```');
  for(let i=0;i<segments.length;i++){
    if(i%2)node.append(el('pre','',segments[i]));
    else node.append(document.createTextNode(segments[i]));
  }
}
function receipt(r,item) {
  const stages={pending:'仅本机 · 待同步',denied:'已拒绝',stale:'成员变化 · 停止发送',unknown:'结果未知',expired:'已过期'};
  if(stages[item.state])return stages[item.state];
  const position=item.revision_position??item.position;
  const ack=r.receipts.find(c=>c.position===position);
  if(!ack||!ack.total)return 'Hub 已接收';
  return '已送达 '+ack.saved+'/'+ack.total+(ack.read?' · 已读 '+ack.read:'');
}
function postView(r,item,all) {
  const e=item.event, mine=e.device===state.info.device;
  const sender=r.members.find(m=>m.device===e.device);
  const name=sender?.label||e.author;
  const row=el('article','post'+(mine?' self':''));
  row.dataset.event=e.event_id;row.dataset.position=String(item.position);
  const content=el('div','body'),meta=el('div','meta');
  const date=new Date(e.created_ms);
  const time=el('time','',date.toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false}));
  time.title=date.toLocaleString();
  meta.append(el('strong','',name),el('span','chip',sender?.role==='agent'||e.kind==='answer'?'AI':'人'),time);
  if(e.recipients.length){
    if(lanAgents.multiple(e.kind))meta.append(el('span','chip',e.kind==='ask_summary'?'群询问并汇总':'群询问'));
    for(const a of e.recipients)meta.append(el('span','chip','@'+lanHost.agentName(a)));
  }
  if(e.kind==='notice')meta.append(el('span','chip','公告'));
  if(item.edited)meta.append(el('span','','已编辑'));
  const bubble=el('div','bubble');
  if(e.reply_to&&!item.retracted){
    const original=all.find(m=>m.event.event_id===e.reply_to);
    bubble.append(el('div','small','↳ '+(!original?'引用消息':original.retracted?'已撤回':original.event.text.slice(0,82))));
  }
  if(item.retracted)bubble.textContent='消息已撤回';
  else richText(bubble,e.text);
  const foot=el('div','meta');
  if(mine)foot.append(el('span','',receipt(r,item)));
  if(item.position>0&&!item.retracted&&!lanHost.dedicated()){
    foot.append(button('回复',()=>quote(item,false)));
    if(mine&&['normal','mention','ask_group','ask_summary','notice'].includes(e.kind)){
      foot.append(button('编辑',()=>quote(item,true)),button('撤回',()=>confirmAction('撤回消息','会话视图将隐藏这条消息，已同步的原始记录仍可能存在。',async()=>{
        await deliver(r,{kind:'retract',reply_to:e.event_id,text:'',recipients:[]});
      })));
    }
  }
  content.append(meta,bubble,foot);
  if(!item.retracted)lanTasks.inline(r,item,foot,content);
  let picture=avatar(name,sender?.role!=='agent'&&e.kind!=='answer');
  if(sender?.role==='agent'&&!r.direct&&!lanHost.dedicated()&&lanAgents.enabled(r,sender.actor)){
    picture=button(Array.from(name)[0]||'AI',()=>lanAgents.changeMode(current(),'mention',[sender.actor]),'avatar');
    picture.setAttribute('aria-label','点名 '+name);
  }
  row.append(picture,content);
  return row;
}
let historySeq=0,lastRender='',reading=null;
function atBottom(){
  const f=$('feed');
  return f.scrollHeight-f.clientHeight-f.scrollTop<28;
}
function showJump(){
  $('jump').hidden=!$('search-bar').hidden||atBottom()||!current();
}
$('jump').onclick=guarded(async()=>{
  $('feed').scrollTop=$('feed').scrollHeight;
  $('feed').focus({preventScroll:true});
  showJump();await markRead();
});
async function markRead(){
  const r=current();
  if(!r||state.tab!=='chats'||document.hidden||!document.hasFocus()||$('dialog').open||!$('search-bar').hidden||
    !$('feed').getClientRects().length||!atBottom()||!state.page||state.page.room!==r.id)return;
  const position=state.page.latest;
  if(!position||position<=r.stats.seen||position>r.stats.cursor||reading===r.id+':'+position)return;
  const row=$('feed').querySelector('[data-position="'+position+'"] .bubble');
  if(!row)return;
  const box=row.getBoundingClientRect(),view=$('feed').getBoundingClientRect();
  if(Math.min(view.bottom,box.bottom)-Math.max(view.top,box.top)<Math.min(box.height,18))return;
  reading=r.id+':'+position;
  try{await invoke('read',{room:r.id,position});r.stats.seen=position;}
  finally{reading=null;}
}
async function showHistory(reset=false,older=false) {
  const room=current(); if(!room)return;
  const seq=++historySeq;
  const query=$('query').value.trim();
  const before=older?state.page?.before||0:0;
  const page=await invoke('history',{room:room.id,query,before});
  if(seq!==historySeq||current()?.id!==room.id)return;
  const feed=$('feed'), height=feed.scrollHeight, scroll=feed.scrollTop;
  const follow=reset||atBottom();
  if(reset)state.older=[];
  if(older){
    state.older=[...page.items,...state.older];
    state.more=page.before;
    page.items=state.head;
  }else state.head=page.items;
  // 旧页也在刷新时重新查询，避免编辑或撤回后仍显示旧正文。
  if(!older&&state.older.length&&!reset){
    const count=state.older.length;
    state.older=[];
    let cursor=page.before;
    for(let i=0;cursor&&i<10&&state.older.length<count;i++){
      const old=await invoke('history',{room:room.id,query,before:cursor});
      if(seq!==historySeq||current()?.id!==room.id)return;
      state.older=[...old.items,...state.older];cursor=old.before;
    }
    state.more=cursor;
  }
  const items=[...state.older,...page.items];
  if(state.quote){
    const ref=items.find(m=>m.event.event_id===state.quote.id);
    const title=!ref?'已保存的引用':ref.retracted?'已撤回':ref.event.text.slice(0,70);
    if(state.quote.title!==title){state.quote.title=title;renderQuote();}
  }
  const next=state.older.length?state.more:page.before;
  const latest=query?0:page.items.reduce((n,m)=>Math.max(n,m.position),0);
  state.page={room:room.id,before:next,latest};
  const signature=JSON.stringify([room.id,items,next,query,room.receipts,room.members.map(m=>m.label),room.decisions,lanTasks.snapshot(room),room.epoch]);
  if(signature!==lastRender||reset){
    lastRender=signature;
    const nodes=[];
    if(next&&state.older.length<500)nodes.push(button('加载更早的消息',()=>showHistory(false,true)));
    if(!items.length)nodes.push(el('p','small',query?'本机没有匹配消息':'还没有消息，写下第一条吧'));
    let day='';
    for(const m of items){
      const stamp=new Date(m.event.created_ms).toLocaleDateString('zh-CN');
      if(stamp!==day){nodes.push(el('span','small',stamp));day=stamp;}
      nodes.push(postView(room,m,items));
    }
    const top=feed.getBoundingClientRect().top;
    const anchor=follow||reset?null:[...feed.querySelectorAll('[data-event]')].find(el=>el.getBoundingClientRect().bottom>top);
    const offset=anchor?.getBoundingClientRect().top;
    feed.replaceChildren(...nodes);
    const nextAnchor=anchor&&nodes.find(n=>n.dataset.event===anchor.dataset.event);
    if(nextAnchor)feed.scrollTop+=nextAnchor.getBoundingClientRect().top-offset;
    else feed.scrollTop=older?scroll+feed.scrollHeight-height:follow?feed.scrollHeight:scroll;
  }
  showJump();await markRead();
}
$('feed').onscroll=guarded(async()=>{showJump();await markRead()});
window.addEventListener('focus',guarded(markRead));
$('search').onclick=()=>{
  if(!$('search-bar').hidden)return $('clear').click();
  $('search-bar').hidden=false;showJump();$('search').setAttribute('aria-expanded','true');$('query').focus();
};
let searchTimer;
$('query').oninput=()=>{clearTimeout(searchTimer);searchTimer=setTimeout(guarded(()=>showHistory(true)),170);};
$('clear').onclick=guarded(async()=>{
  clearTimeout(searchTimer);$('query').value='';$('search-bar').hidden=true;$('search').setAttribute('aria-expanded','false');
  await showHistory(true);
});

let editMode='normal', saveTimer, writing=Promise.resolve(), loadSeq=0;
function draft() {
  return {kind:editMode,text:$('message').value,recipients:[...state.selected],reply_to:state.quote?.id||null};
}
function saveNow() {
  clearTimeout(saveTimer);
  const room=state.room;
  if(!room||state.loading||!state.dirty)return writing;
  const payload=draft();
  state.dirty=false;
  const work=writing.catch(()=>{}).then(()=>invoke('save_draft',{room,draft:payload}));
  writing=work;
  return work.then(()=>{
    if(work===writing&&state.room===room&&!state.dirty)$('draft-state').textContent=payload.text?'草稿已保存':'';
  }).catch(err=>{
    if(state.room===room){state.dirty=true;$('draft-state').textContent='草稿未保存';}
    throw err;
  });
}
function dirty() {
  state.dirty=true;state.attempt=null;
  clearTimeout(saveTimer);saveTimer=setTimeout(guarded(saveNow),200);
  $('draft-state').textContent='编辑中';
  valid();
}
function valid(){
  const r=current();
  if(r)lanAgents.prompt(r);
  const invalid=state.busy||state.loading||!r||!lanAgents.available(r)||lanHost.dedicated()||!$('message').value.trim()||
    (editMode==='edit'&&!state.quote);
  $('send').disabled=!!invalid;
  $('send').textContent=editMode==='edit'?'保存编辑':state.overview?.status==='offline'?'排队发送':'发送';
}
function renderQuote(){
  const wrap=$('quote');wrap.hidden=!state.quote;wrap.replaceChildren();
  if(state.quote)wrap.append(el('span','',(editMode==='edit'?'编辑 · ':'回复 · ')+state.quote.title),button('取消',async()=>{
    state.quote=null;
    if(editMode==='edit'){
      $('message').value='';dirty();await saveNow();await loadDraft('normal');
    }else{renderQuote();dirty();}
  },'subtle'));
  $('kind').disabled=editMode==='edit'||state.loading||state.busy;
  valid();
}
async function loadDraft(kind) {
  const id=++loadSeq,room=state.room;
  state.loading=true; state.dirty=false;state.attempt=null;editMode=kind;
  $('kind').value=kind==='edit'?'normal':kind;
  $('message').value='';$('message').disabled=true;
  $('draft-state').textContent='';
  state.quote=null;state.selected=[];renderQuote();
  try{
    const saved=await invoke('draft',{room,kind});
    if(id!==loadSeq||state.room!==room)return;
    if(saved){
      $('message').value=saved.text;
      state.selected=saved.recipients||[];
      state.quote=saved.reply_to?{id:saved.reply_to,title:'已保存的引用'}:null;
    }
  }finally{
    if(id===loadSeq){
      state.loading=false;$('message').disabled=false;
      renderQuote();
    }
  }
}
async function quote(item,editing){
  const e=item.event;
  if(editing||editMode==='edit'){
    await saveNow();await loadDraft(editing?'edit':'normal');
    if(state.room!==e.room)return;
    if(editing)$('message').value=e.text;
  }
  state.quote={id:e.event_id,title:e.text.slice(0,70)};
  renderQuote();dirty();$('message').focus();
}
// 点名前已经输入的问题跟随本次选择，重开时仍优先恢复目标模式原有草稿。
async function switchComposer(next){
  const room=state.room, old=draft();
  $('message').disabled=true;
  try {
    await saveNow();
    if(state.room!==room)return;
    if(old.kind==='normal'&&(old.text||old.reply_to)&&lanAgents.targeted(next)){
      const result=await invoke('target_draft',{room,original:old,kind:next});
      if(!result.moved)toast('已保留各模式原有草稿。');
    }
    if(state.room===room)await loadDraft(next);
  } finally {
    if(state.room===room&&!state.loading)$('message').disabled=false;
  }
}
$('kind').onchange=guarded(()=>switchComposer($('kind').value));
$('pick').onclick=guarded(()=>lanAgents.pick(current()));
$('new-task').onclick=guarded(()=>lanTasks.create(current()));
$('message').oninput=dirty;
$('message').onkeydown=e=>{
  if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();$('send').click();}
};
async function deliver(room,payload,event_id=crypto.randomUUID()) {
  const live=lanAgents.instant(room,payload);
  const result=await invoke(live?'instant':'send',{room:room.id,epoch:room.epoch,event_id,draft:payload});
  if(live&&!result.hub_received)toast('即时接纳未确认。仅补传原消息，是否执行请查原记录。');
  return result;
}
$('send').onclick=guarded(async()=>{
  const r=current();
  if(!r||$('send').disabled)return;
  const payload=draft();
  const send=()=>sendSnapshot(r,payload);
  if(lanAgents.multiple(payload.kind))return lanAgents.confirmGroup(r,payload,send);
  await send();
});
async function sendSnapshot(r,payload){
  if(state.busy)return;
  state.busy=true;renderQuote();
  const unchanged=()=>state.room===r.id&&JSON.stringify(payload)===JSON.stringify(draft());
  const id=state.attempt||crypto.randomUUID();state.attempt=id;
  try{
    await saveNow();
    await deliver(r,payload,id);
    if(unchanged()){
      $('message').value='';state.dirty=false;state.attempt=null;
      state.quote=null;state.selected=[];$('draft-state').textContent='已在本机保存';
      if(editMode==='edit'||lanAgents.targeted(editMode))await loadDraft('normal');
      renderQuote();$('message').focus();
    }
    if(state.room===r.id)await showHistory(true);
    void guarded(()=>refresh())();
  }finally{state.busy=false;renderQuote();}
}
async function openRoom(id) {
  await saveNow();
  if(!state.overview.rooms.some(r=>r.id===id))return;
  state.room=id;state.page=null;state.older=[];lastRender='';
  $('feed').replaceChildren();$('query').value='';$('search-bar').hidden=true;
  state.tab='chats';
  $('shell').classList.add('chat-open');$('inspector').classList.remove('open');
  renderShell();
  await Promise.all([loadDraft('normal'),showHistory(true)]);
  if(current()?.id===id&&lanAgents.agents(current()).length){
    await lanTasks.sync();
    if(current()?.id===id)await showHistory();
  }
}

function renderShell(){
  const o=state.overview;
  const r=current();
  $('connection').textContent=tr[o.status]||'连接未知';
  $('connection').dataset.status=o.status;
  $('empty').hidden=!!r;
  $('conversation').hidden=!r;
  if(!r){
    state.room=null;state.page=null;state.older=[];lastRender='';
    $('feed').replaceChildren();$('message').value='';
    $('shell').classList.remove('chat-open');
    $('room-info').replaceChildren(el('p','small','选择会话后显示成员、回执和偏好。'));
    const prompt=o.status==='revoked'?'本机授权已撤销':o.paired?'从会话开始':'等待管理端确认';
    const detail=o.status==='revoked'?'无法继续收发消息。':o.paired?'选择已有会话，或从联系人发起私聊。':'请让管理端核对本机指纹。若无法连接，检查地址、防火墙、网络隔离与配对码有效期。';
    const nodes=[el('h2','',prompt),el('p','',detail)];
    if(o.paired&&lanHost.dedicated()){
      nodes[0].textContent=state.service?.active?'本机 AI 已启动':'本机是专用 AI 设备';
      nodes[1].textContent='由真人邀请入群。启动与逐次审批在本机任务页完成。';
      nodes.push(button('管理本机 AI',()=>tabTo('tasks'),'primary'));
    }else if(o.paired)nodes.push(button('新建群聊',()=>createDialog(),'primary'));
    else nodes.push(finger(state.info.device));
    $('empty').replaceChildren(...nodes);
  }else{
    $('kind').querySelector('[value=notice]').disabled=me(r)?.role!=='owner'||r.direct;
    document.querySelector('.composer').hidden=lanHost.dedicated();
    details(r);valid();
  }
  showSide();
}
async function refresh() {
  if(!state.info?.ready||state.stopped)return;
  if(state.sync){state.again=true;return;}
  state.sync=true;
  try{
    const previous=state.overview;
    const o=await invoke('sync');
    state.overview=o;
    await lanHost.refreshLocal();
    await lanTasks.sync();
    if(state.info.hosting)state.candidates=await post({op:'candidates'});
    const joining=state.candidates?.filter(c=>c.device).length;
    const newPending=joining>0&&joining!==state.pendingCount;
    state.pendingCount=joining;
    const devTab=document.querySelector('[data-tab=devices]');
    devTab.textContent=joining?'设备 · '+joining:'设备';
    if(newPending)toast('有设备等待核对，请打开设备页');
    if(!joining&&$('toast').textContent==='有设备等待核对，请打开设备页')$('toast').hidden=true;
    if(!previous?.paired&&o.paired)state.tab='chats';
    if(!o.paired)state.tab='devices';
    if(previous?.paired&&!o.paired&&$('dialog').open)dismiss();
    if(previous&&o.paired){
      for(const r of o.rooms){
        const old=previous.rooms.find(p=>p.id===r.id);
        if(old&&r.stats.unread>old.stats.unread&&!r.stats.preferences.muted&&r.id!==state.room)
          toast(titleOf(r)+' 有新消息');
      }
    }
    renderShell();
    if(current())await showHistory();
  }finally{
    state.sync=false;
    if(state.again){state.again=false;queueMicrotask(guarded(refresh));}
  }
}
async function stopPanel(){
  await saveNow();
  await post({op:'stop'});
  state.stopped=true;
  sessionStorage.removeItem('lan-session');
  $('shell').hidden=true;$('sync').hidden=true;$('connection').textContent='本机服务已停止';
  document.body.append(el('div','empty','可以关闭此窗口。再次运行应用即可恢复。'));
}
async function boot(){
  state.info=await post({op:'info'});
  const ready=state.info.ready;
  $('setup').hidden=ready;$('shell').hidden=!ready;$('sync').hidden=!ready;
  if(!ready){$('connection').textContent='未配置';return;}
  $('code').value='';state.preview=null;
  state.overview=await invoke('overview');
  if(!state.overview.paired)state.tab='devices';
  renderShell();
  if(state.overview.rooms.length&&matchMedia('(min-width:761px)').matches)await openRoom(state.overview.rooms[0].id);
  await refresh();
}
$('sync').onclick=guarded(refresh);
setInterval(guarded(()=>{if(!document.hidden)return refresh();}),2600);
document.addEventListener('visibilitychange',guarded(()=>document.hidden?saveNow():refresh()));
document.addEventListener('keydown',e=>{
  if($('dialog').open)return;
  if((e.ctrlKey||e.metaKey)&&e.key==='f'&&current()){
    e.preventDefault();if($('search-bar').hidden)$('search').click();else $('query').focus();
  }
  if(e.key==='Escape'&&!$('search-bar').hidden)$('clear').click();
});
guarded(boot)();
