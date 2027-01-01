'use strict';
// 任务不写入聊天室。侧栏只显示当前设备有权查证的结果，后台同步没有执行入口。
const lanTasks=(()=>{
  const states={offered:'等待接单',accepted:'已接纳',waiting_approval:'等待审批',running:'运行中',cancel_requested:'请求取消中',
    succeeded:'已完成',failed:'失败',rejected:'已拒绝',expired:'已过期',cancelled:'已取消',unknown:'结果未知'};
  const reasons={offered:'已请求回答',not_mentioned:'未点名 · 静默',notice:'公告 · 静默',human_only:'真人私聊',history:'补传 · 不执行',
    unavailable:'目标未在线',target_missing:'目标不存在',busy:'目标队列已满',paused:'已暂停',not_enabled:'未启用群询问',
    quote_unavailable:'引用已变更或不可用 · 未请求回答',question_too_long:'提问过长 · 未请求回答',
    non_human:'AI 消息 · 静默',state_only:'状态消息'};
  const role={summary:'群询问汇总',reply:'文字回答',task:'文字任务'};
  const done=c=>['succeeded','failed','rejected','expired','cancelled'].includes(c.state);
  const editable=c=>c.slot.sender===state.info.device || c.detail?.owner===state.info.device;
  const now=()=>state.overview.status==='online';
  const inRoom=id=>state.overview.rooms.find(r=>r.id===id);
  const who=c=>lanHost.agentName(c.slot.target);
  const stamp=v=>new Date(v).toLocaleString();
  const drafts=new Map();
  let all=[],runs=[],activeRoom=null,unknown=false,lookup=0;
  const snapshot=r=>r.id===activeRoom?runs:[];
  function describe(c) {
    return (c.detail?.parent?'子任务':role[c.slot.role])+' · '+who(c)+' · '+states[c.state];
  }
  function canCancel(c){
    return editable(c)&&c.state!=='cancel_requested'&&!done(c)&&now();
  }
  function cancel(c){
    confirmAction('请求取消',describe(c)+'。取消会通知原宿主及其下级。直到收到停止证据前，仍可能有任务在运行。',async()=>{
      await invoke('cancel',{room:c.slot.room,id:c.slot.id,run:c.run});
    },'请求取消');
  }
  function detail(c){
    const s=c.slot, r=inRoom(s.room);
    if(!r)return;
    const d=c.detail;
    const header=el('div','run-status',describe(c));
    header.dataset.state=c.state;
    const nodes=[header,el('p','small',titleOf(r)+' · 工作区 '+s.workspace+' · 世代 '+s.generation)];
    if(d){
      nodes.push(el('h3','','任务目标'),el('div','plain',d.goal),el('h3','','交付物'),el('div','plain',d.deliverable));
      for(const a of d.assistants)nodes.push(el('p','small',(a.via?lanHost.agentName(a.via):who(c))+' → '+lanHost.agentName(a.agent)+' · 世代 '+a.generation));
      nodes.push(el('span','small','执行端审批 · '+(d.approved==null?'无决定':d.approved?'已批准':'已拒绝')+' · 根已预留 '+d.calls+'/8 次 · 已计入 '+d.charged+'/32768 Token'));
    }
    if(c.text)nodes.push(el('h3','',c.state==='succeeded'?'结果':'最后一次进度'),el('div','plain',c.text));
    if(c.state==='unknown')nodes.push(el('p','small','已失去执行或终止证据，查询不会重新发出请求。'));
    if(c.state==='cancel_requested')nodes.push(el('p','small','正在等待宿主和子任务确认停止。'));
    const trail=el('details','evidence');
    trail.append(el('summary','','查看依据'),el('p','small','请求 '+s.message+' · '+stamp(s.created_ms)),
      el('p','small','接纳截止 '+stamp(s.expires_ms)),el('p','small','执行设备 '+s.host),
      el('p','small','记录 '+s.id),el('p','small','运行 '+(c.run||'尚未接纳')+' · 轮次 '+(c.turn||'—')),
      el('p','small','进度序号 '+c.seq+' · '+stamp(c.updated_ms)),
      el('p','small',(c.usage?'输入 '+c.usage.input+' · 输出 '+c.usage.output+' Token':'用量未知')+' · 费用未知'));
    if(d)trail.append(el('p','small','根任务 '+d.root+' · 上级 '+(d.parent||'无')));
    nodes.push(trail);
    if(canCancel(c))nodes.push(button('请求取消',()=>cancel(c),'danger'));
    nodes.push(button('查询原记录',async()=>{
      const rows=await invoke('status',{data:{room:s.room,id:s.id}});
      if(!rows.length){dismiss();toast('记录不可见或已撤权。');return}
      detail(rows[0]);
    }));
    const prev=$('dialog-body').firstElementChild;
    const same=prev?.dataset.record===s.id;
    const opened=same&&$('dialog-body details')?.open;
    const scroll=same?$('dialog').scrollTop:0;
    const focus=same&&$('dialog-body').contains(document.activeElement)?document.activeElement.textContent:'';
    header.dataset.record=s.id;header.dataset.room=s.room;header.dataset.seq=String(c.seq);
    header.dataset.stamp=JSON.stringify([c.state,c.seq,d?.charged,d?.approved]);
    trail.open=!!opened;
    modal('运行详情',...nodes);
    if(focus)nodes.find(n=>n.tagName==='BUTTON'&&n.textContent===focus)?.focus({preventScroll:true});
    $('dialog').scrollTop=scroll;
  }
  async function sync(){
    const n=++lookup;
    const r=current();
    const watchAll=state.tab==='tasks';
    const opened=$('dialog-body').firstElementChild?.dataset;
    const open=opened?.record;
    let records=[],roomRuns=[];
    let failed=!now();
    if(!failed)try{
      if(watchAll||open)records=await invoke('activity');
      if(r&&lanAgents.agents(r).length)roomRuns=await invoke('status',{data:{room:r.id}});
      if(open&&inRoom(opened.room)&&![...records,...roomRuns].some(c=>c.slot.id===open)){
        const selected=await invoke('status',{data:{room:opened.room,id:open}});
        records.push(...selected.filter(c=>c.slot.role==='task'));
        if(opened.room===r?.id)roomRuns.push(...selected.filter(c=>c.slot.role!=='task'));
      }
    }catch{failed=true}
    if(n!==lookup||r?.id!==current()?.id)return;
    activeRoom=r?.id;
    all=failed?[]:records;runs=failed?[]:roomRuns;unknown=failed;
    for(const id of drafts.keys()) if(!inRoom(id))drafts.delete(id);
    const header=$('dialog-body').firstElementChild;
    if(open&&header?.dataset.record===open&&$('dialog').open){
      const record=[...all,...runs].find(c=>c.slot.id===open);
      if(!record){
        dismiss();toast(failed?'连接未知，请恢复连接后再查。':'当前列表已无此记录，请重新查证。');
      }else if(header.dataset.stamp!==JSON.stringify([record.state,record.seq,record.detail?.charged,record.detail?.approved])){
        detail(record);
      }
    }
  }
  async function verifySubmission(room,event_id){
    const rows=await invoke('lookup_task',{room,event_id});
    if(!rows.length)throw Error('暂未查到，不能确认未接纳。请稍后到任务页核对。');
    const row=rows[0],saved=drafts.get(room);
    if(saved?.goal.trim()===row.detail?.goal&&saved.delivery.trim()===row.detail.deliverable)
      drafts.delete(room);
    detail(row);
    await refresh();
  }
  function list(){
    const nodes=lanHost.nodes();
    if(!lanHost.dedicated()&&current()&&lanAgents.agents(current()).length)
      nodes.push(button('在当前会话委派',()=>create(current()),'primary'));
    for(const room of state.overview.rooms){
      for(const event_id of room.unconfirmed_tasks||[]){
        const check=button('查证原号',()=>verifySubmission(room.id,event_id));
        check.disabled=!now();
        const hide=button('隐藏提示',()=>confirmAction('隐藏本机提示',
          '任务可能仍会执行。仅移除这条提示，不会取消或重新发出任务。',
          ()=>invoke('dismiss_task_hint',{room:room.id,event_id}),'确认隐藏'));
        const row=el('div','stack');row.dataset.pending=event_id;
        row.append(el('strong','',titleOf(room)+' · 提交待查'),el('code','fingerprint',event_id),check,hide);
        nodes.push(row);
      }
    }
    nodes.push(el('h3','','最近的任务'));
    if(!now()||unknown)nodes.push(el('p','small','连接未知，恢复后查询原记录。离线时不能委派。'));
    else if(!all.length)nodes.push(el('p','small','暂无可查证的任务。在有 AI 的会话中选择“委派任务”。'));
    else for(const c of all){
      const r=inRoom(c.slot.room);
      if(!r)continue;
      const b=button('',()=>detail(c),'review-item task-row');
      b.dataset.task=c.slot.id;b.dataset.state=c.state;
      b.append(el('span','small',titleOf(r)),el('strong','',c.detail.goal),el('span','run-status',describe(c)));
      nodes.push(b);
    }
    return nodes;
  }
  function inline(r,item,foot,content) {
    const e=item.event;
    if(e.device===state.info.device && !item.retracted && lanAgents.agents(r).length){
      const d=r.decisions.find(v=>v.position===item.position);
      if(d&&reasons[d.reason])foot.append(el('span','',reasons[d.reason]));
    }
    for(const c of snapshot(r).filter(c=>c.slot.role!=='task'&&c.slot.message===e.event_id)){
      const line=button('',()=>detail(c),'request-state');
      line.dataset.state=c.state;
      line.append(el('span','run-status',describe(c)));
      if(c.state==='running'&&c.text)line.append(el('span','preview',c.text));
      content.append(line);
    }
  }

  function create(r){
    const options=lanAgents.tasks(r);
    if(!options.length){
      modal('暂时不能委派',el('p','',!now()?'需要先恢复与 Hub 的连接。':r.policy==='paused'?'本房间已暂停 AI。':'需要房主在成员详情中授予委派权限，且对应宿主在线并允许审批文字任务。'));
      return;
    }
    const selected=el('select'),goal=el('textarea'),delivery=el('textarea'),helpers=el('div','stack');
    selected.append(new Option('选择一位执行者',''));
    for(const m of options){
      const h=byDevice(m.device).host;
      selected.append(new Option(m.label+' · '+h.workspace+' · 第 '+h.generation+' 代 · '+m.device.slice(0,8),m.actor));
    }
    const saved=drafts.get(r.id);
    goal.value=saved?.goal||'';delivery.value=saved?.delivery||'';
    goal.rows=4;delivery.rows=2;goal.placeholder='本次只发送此目标和交付物要求';delivery.placeholder='如三条可验证的建议';
    const entries=new Map();
    const hint=el('span','small');
    const next=button('核对委派',()=>{
      const target=options.find(x=>x.actor===selected.value);
      const h=byDevice(target.device).host;
      const assistants=[...entries].map(([agent,{generation,via}])=>({agent,generation,via}));
      confirmTask(r,{event_id:crypto.randomUUID(),room:r.id,epoch:r.epoch,target:target.actor,workspace:h.workspace,
        generation:h.generation,goal:goal.value.trim(),deliverable:delivery.value.trim(),assistants,confirmed:true});
    },'primary');
    function check(){
      const text=goal.value.trim(),result=delivery.value.trim();
      const bytes=lanAgents.byteSize(text+'\n\n交付物要求（仅文字）\n'+result);
      const max=entries.size?2048:4096;
      const invalid=bytes>max||lanAgents.byteSize(result)>1024||entries.size>4;
      hint.textContent=bytes+' / '+max+' 字节 · 交付物最多 1024 字节';
      next.disabled=!selected.value||!text||!result||invalid;
      drafts.set(r.id,{goal:goal.value,delivery:delivery.value});
    }
    function rebuild(){
      const primary=options.find(m=>m.actor===selected.value);
      helpers.replaceChildren();
      if(!primary){check();return}
      const matches=options.filter(m=>m!==primary&&byDevice(m.device)?.host?.workspace===byDevice(primary.device).host.workspace);
      if(matches.length)helpers.append(el('h3','','可选协作者 · 最多四位'));
      for(const m of matches){
        const row=el('div','row');
        const toggle=choice(m.label+' · '+m.device.slice(0,8),entries.has(m.actor),yes=>{
          if(yes)entries.set(m.actor,{generation:byDevice(m.device).host.generation,via:null});
          else entries.delete(m.actor);
          for(const v of entries.values())if(v.via===m.actor)v.via=null;
          rebuild();
        });
        toggle.firstChild.disabled=entries.size>=4&&!entries.has(m.actor);
        row.append(toggle);
        if(entries.has(m.actor)){
          const via=el('select');
          via.setAttribute('aria-label',m.label+' 的上级');
          via.append(new Option('由 '+primary.label+' 委派',''));
          if(![...entries.values()].some(a=>a.via===m.actor)){
            for(const [actor,d] of entries)if(actor!==m.actor&&!d.via)
              via.append(new Option('由 '+lanHost.agentName(actor)+' 委派',actor));
          }
          via.value=entries.get(m.actor).via||'';
          via.onchange=()=>{entries.get(m.actor).via=via.value||null;rebuild()};
          row.append(via);
        }
        helpers.append(row);
      }
      check();
    }
    goal.oninput=delivery.oninput=check;
    selected.onchange=()=>{entries.clear();rebuild()};check();
    modal('委派文字任务',el('p','small',titleOf(r)+' · 仅任务相关方和可信 Hub 可见，任务不进入群历史。'),
      label('执行 AI',selected),label('任务目标',goal),label('交付物',delivery),helpers,hint,next);
  }
  function confirmTask(r,data){
    const verify=choice('已确认目标、受众与用量限制，发送本次任务');
    const submit=button('确认委派',async()=>{
      const currentRoom=inRoom(r.id);
      if(!currentRoom||currentRoom.epoch!==r.epoch||
          ![{agent:data.target,generation:data.generation},...data.assistants].every(t=>
            lanAgents.tasks(currentRoom).some(m=>m.actor===t.agent&&byDevice(m.device).host.generation===t.generation)))
        throw Error('授权或执行目标已变化，请关闭后重新核对。');
      submit.disabled=true;verify.firstChild.disabled=true;
      let record;
      try{
        record=await invoke('task',{data});
      }catch{
        // 结果不明不产生第二个 ID；用相同签名凭据查证，不进入聊天重试队列。
        modal('接纳未确认',el('p','','任务可能未送达。请先查询原记录，不会自动再次委派。'),el('code','fingerprint',data.event_id),
          button('查询原记录',()=>verifySubmission(r.id,data.event_id)));
        await refresh();
        return;
      }
      drafts.delete(r.id);dismiss();tabTo('tasks');detail(record);await refresh();
    },'primary');
    submit.disabled=true;verify.onchange=()=>submit.disabled=!verify.firstChild.checked;
    const names=[el('strong','',lanHost.agentName(data.target)+' · '+data.workspace+' · 世代 '+data.generation)];
    for(const a of data.assistants)names.push(el('span','small',lanHost.agentName(a.via||data.target)+' → '+lanHost.agentName(a.agent)+' · 世代 '+a.generation));
    modal('核对委派',...names,el('h3','','任务目标'),el('div','plain',data.goal),el('h3','','交付物'),el('div','plain',data.deliverable),
      el('p','small','所有列出的 AI 可收到相同任务，分别在执行端审批。仅文本，无工具。约 5 分钟内接纳。整项任务共用 8 次调用、32,768 Token 和 10 分钟上限，费用未知。'),
      verify,submit,button('返回修改',()=>create(r)));
  }
  return {sync,list,create,inline,snapshot,detail};
})();
