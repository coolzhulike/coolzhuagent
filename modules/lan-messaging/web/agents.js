'use strict';
// 即时请求使用显式目标和当前成员版本。正文里的 @、引用和草稿恢复没有调用权。
const lanAgents=(()=>{
  const agents=r=>r.members.filter(m=>m.role==='agent');
  const enabled=(r,actor)=>r.policy!=='paused' && state.overview.status==='online' &&
    agents(r).some(m=>m.actor===actor&&byDevice(m.device)?.host?.online);
  const granted=(r,device,actor)=>r.permissions.some(p=>p.requester===device&&p.agent===actor);
  const tasks=(r)=>agents(r).filter(m=>enabled(r,m.actor)&&byDevice(m.device)?.host?.accepts_tasks&&granted(r,state.info.device,m.actor));
  const multiple=k=>k==='ask_group'||k==='ask_summary';
  const targeted=k=>k==='mention'||multiple(k);
  const countOk=(k,n)=>k==='mention'?n===1:n>=(k==='ask_summary'?2:1)&&n<=3;
  const policyName={mentions:'群内仅点名',ask_group:'允许群询问',paused:'AI 已暂停'};
  const policy=r=>r.direct&&r.policy!=='paused'?'真人私聊可回答':policyName[r.policy];
  const byteSize=text=>new TextEncoder().encode(text).length;
  function reason(r,kind,recipients,text){
    if(kind==='notice')return me(r)?.role!=='owner'||r.direct?'当前不能发公告':'';
    if(!targeted(kind))return '';
    if(state.overview.status!=='online')return '离线只能排队普通消息';
    if(r.policy==='paused')return 'AI 已暂停';
    if(multiple(kind)&&(r.direct||r.policy!=='ask_group'))return '房主尚未开启群询问';
    if(!countOk(kind,recipients.length))return kind==='ask_summary'?'请选 2 至 3 个目标':'请指定回答者';
    if(recipients.some(actor=>!enabled(r,actor)))return '有目标已离线或变更，请重新选择';
    if(byteSize(text)>(kind==='ask_summary'?1536:4096))return '超出本次 AI 请求的文字上限';
    return '';
  }
  function available(r){
    return !reason(r,editMode,state.selected,$('message').value);
  }
  function prompt(r){
    const agentsHere=agents(r).length>0,group=agentsHere&&!r.direct;
    const kind=$('kind');
    for(const option of kind.options){
      const v=option.value;
      if(targeted(v))option.hidden=!group&&v!==editMode;
      if(multiple(v))option.disabled=!group||r.policy!=='ask_group';
      if(v==='mention')option.disabled=!group||r.policy==='paused';
      if(v==='notice')option.hidden=r.direct||me(r)?.role!=='owner';
    }
    const editor=editMode==='edit';
    const picker=$('pick');
    picker.hidden=!group||editor||editMode==='notice';
    picker.disabled=state.busy||state.loading||r.policy==='paused';
    picker.textContent=multiple(editMode)?'选择回答者':'@ 点名';
    const task=$('new-task');
    task.hidden=!agentsHere||editor;task.disabled=state.busy||state.loading;
    const hint=$('mode-note');
    const issue=reason(r,editMode,state.selected,$('message').value);
    hint.textContent=issue||(editMode==='notice'?'公告不会触发 AI':editor?'修改原消息，不追加回复':
      editMode==='ask_summary'?'首位汇总 · 最多 '+(state.selected.length+1)+' 次调用':
      targeted(editMode)?'全群可见 · 仅所选 AI 回答':r.direct&&agentsHere?
        (enabled(r,other(r)?.actor)?'私聊 · AI 可回答':'仅发送，不会补执行'):
      group?'普通讨论 · AI 静默':'仅发送消息');
    const wrap=$('recipients');
    const keys=targeted(editMode)?state.selected:[];
    const signature=JSON.stringify([editMode,keys,keys.map(lanHost.agentName),state.busy]);
    if(wrap.dataset.keys===signature)return;
    wrap.dataset.keys=signature;
    wrap.replaceChildren(...keys.map((id,i)=>{
      const name=lanHost.agentName(id);
      const b=button((i===0&&editMode==='ask_summary'?'汇总 · ':'@')+name+' ×',()=>{
        state.selected=state.selected.filter(a=>a!==id);dirty();renderQuote();
      },'chip remove');
      b.title='移除 '+name;b.disabled=state.busy;
      return b;
    }));
  }
  async function changeMode(r,mode,targets){
    if(state.room!==r.id||current()?.epoch!==r.epoch)throw Error('成员版本变化，请重新选择。');
    if(editMode!==mode){
      await switchComposer(mode);
    }
    if(state.room!==r.id||editMode!==mode)return;
    state.selected=[...targets];dirty();renderQuote();$('message').focus();
  }
  function pick(r){
    const mode=multiple(editMode)?editMode:'mention';
    const group=multiple(mode);
    let ids=state.selected.filter(a=>enabled(r,a));
    const list=el('div','stack'),order=el('p','small');
    const ok=button('确定回答者',async()=>{
      if(ids.some(a=>!enabled(current(),a)))throw Error('目标已离线，请重新选择。');
      await changeMode(r,mode,ids);dismiss();$('message').focus();
    },'primary');
    function update(){
      ok.disabled=!countOk(mode,ids.length);
      order.textContent=ids.length?'已选 '+ids.length+' 位 · '+ids.map(lanHost.agentName).join('、'):'还没有选择';
      if(mode==='ask_summary'&&ids.length)order.textContent+=' · '+lanHost.agentName(ids[0])+' 负责汇总';
      for(const input of list.querySelectorAll('input'))input.disabled=input.dataset.unavailable==='true'||(group&&ids.length>=3&&!input.checked);
    }
    for(const m of agents(r)){
      const row=choice(m.label+' · '+lanHost.status(byDevice(m.device))+' · '+m.device.slice(0,8),ids.includes(m.actor),yes=>{
        ids=group?(yes?[...ids,m.actor]:ids.filter(a=>a!==m.actor)):[m.actor];
        update();
      });
      const input=row.firstChild;
      input.dataset.unavailable=String(!enabled(r,m.actor));
      if(!group){input.type='radio';input.name='actor'}
      list.append(row);
    }
    update();
    modal(group?'按顺序选择回答者':'点名一位 AI',el('p','small',group?'最多三位，群成员均可阅读问题和回答。':'普通文字里的 @ 不会触发回答。'),list,order,ok);
  }
  function confirmGroup(r,payload,send){
    const ids=payload.recipients;
    const plus=payload.kind==='ask_summary';
    modal('确认群询问',el('strong','',titleOf(r)+' · '+ids.length+' 位回答者'),
      ...ids.map((id,i)=>el('p','',(i+1)+' · '+lanHost.agentName(id)+(i===0&&plus?' · 唯一汇总者':''))),
      el('div','plain',payload.text),
      el('p','small','全群可见。最多调用 '+(ids.length+Number(plus))+' 次。'+(plus?'首位另做一次汇总，等待独立答复至多 60 秒。':'不会额外汇总。')),
      button('确认询问',async()=>{
        const now=current();
        if(!now||now.id!==r.id||now.epoch!==r.epoch||!available(now)||JSON.stringify(payload)!==JSON.stringify(draft()))
          throw Error('内容、成员或目标已变化，请重新核对。');
        dismiss();await send();
      },'primary'));
  }
  function instant(r,payload){
    return targeted(payload.kind)||(
      payload.kind==='normal'&&r.direct&&other(r)?.role==='agent'&&state.overview.status==='online'
    );
  }
  function settings(r) {
    const nodes=[el('h3','','回复策略'),el('span','small',policy(r)+' · 仅文字，无工具')];
    if(me(r)?.role==='owner'){
      nodes.push(button('设置回复策略',()=>{
        const modes=['mentions',...(!r.direct?['ask_group']:[]),'paused'];
        modal('设置回复策略',el('p','small','变更会推进房间版本。旧审批和待接单请求失效。'),
          ...modes.map(mode=>{
            const b=button(mode==='mentions'&&r.direct?'允许私聊回答':policyName[mode],async()=>{
              state.overview=await invoke('policy',{data:{room:r.id,epoch:r.epoch,mode}});
              dismiss();await refresh();
            });
            b.disabled=r.policy===mode;return b;
          }));
      }));
    }
    return nodes;
  }
  function actions(r,m){
    const c=byDevice(m.device);
    if(m.role!=='agent'||!c?.host)return [];
    const nodes=[el('p','small',lanHost.status(c)+' · 工作区 '+c.host.workspace+' · 世代 '+c.host.generation)];
    if(!r.direct&&!lanHost.dedicated()){
      const at=button('@ '+m.label,async()=>{
        await changeMode(r,'mention',[m.actor]);dismiss();
        $('inspector').classList.remove('open');$('message').focus();
      },'primary');
      at.disabled=!enabled(r,m.actor);nodes.push(at);
    }
    if(c.host.tasks&&me(r)?.role==='owner')nodes.push(button('管理委派权限',()=>{
      const people=r.members.filter(member=>member.role!=='agent');
      modal('谁可以委派给 '+m.label,el('p','small','只允许申请文字任务。任何变更均使旧执行授权失效。撤销后该协作链的结果不再开放查询。'),
        ...people.map(person=>{
          const allow=!granted(r,person.device,m.actor);
          const b=button((allow?'允许 · ':'撤销 · ')+person.label+' · '+person.device.slice(0,8),async()=>{
            state.overview=await invoke('permission',{data:{room:r.id,epoch:r.epoch,requester:person.device,agent:m.actor,allow}});
            dismiss();await refresh();toast('委派权限已更新');
          },allow?'':'danger');
          b.disabled=allow&&!c.host.active;return b;
        }));
    }));
    return nodes;
  }
  return {agents,enabled,granted,tasks,policy,targeted,multiple,available,prompt,pick,confirmGroup,instant,settings,actions,changeMode,byteSize};
})();
