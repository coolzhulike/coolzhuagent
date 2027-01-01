'use strict';
// 专用设备只显示本机审批入口。任何来自群聊或模型的文本都用 textContent 渲染。
const lanHost = (()=>{
  const who = () => state.info && byDevice(state.info.device);
  const dedicated = () => !!who()?.is_agent;
  const configured = () => !!state.service?.active;
  const roomName = id => state.overview.rooms.find(r=>r.id===id)?.title || id;
  const agentName = actor => state.overview.contacts.find(c=>c.actor===actor)?.label || actor;
  const status = c => !c?.is_agent ? '人' : 'AI · '+(
    !c.host?'已登记':!c.host.active?'已停用':!c.host.online?'未接单':c.host.accepts_tasks?'可申请任务':'仅对话'
  );
  function bind(p) {
    const workspace=el('input');
    workspace.placeholder='如 project-a'; workspace.maxLength=48; workspace.spellcheck=false;
    const task=choice('允许申请文字任务。仍需房主授权、执行端开启和逐次审批。');
    const verified=choice('这是专用 Windows 身份，我已核对指纹和工作区代号。');
    const ok=button('登记 AI',async()=>{
      await post({op:'pair_agent',ticket:p.ticket,device:p.device,config:{workspace:workspace.value.trim(),tasks:task.firstChild.checked}});
      dismiss();await refresh();
    },'primary');
    const check=()=>ok.disabled=!verified.firstChild.checked||!/^[-_A-Za-z0-9]{1,48}$/.test(workspace.value.trim());
    workspace.oninput=verified.onchange=check;check();
    modal('登记专用 AI',el('strong','',p.label),finger(p.device),
      el('p','small','该身份只作为 AI 加入，不能代表真人发言、管理房间或从聊天控制其他设备。执行端须在本机手动启动。'),
      label('工作区代号 · 字母、数字、下划线或短横线',workspace),task,verified,ok);
  }
  function controls(c) {
    if(!c.host)return [];
    const h=c.host;
    const nodes=[el('p','small',status(c)+' · 工作区 '+h.workspace+' · 世代 '+h.generation)];
    if(state.info.hosting)nodes.push(button(h.active?'暂停 AI':'恢复 AI',()=>{
      confirmAction(h.active?'暂停此 AI':'恢复此 AI',
        '旧世代的接单权会失效。相关会话的成员版本会更新，执行端需要重新确认启动。',
        ()=>post({op:'fence',device:c.device,generation:h.generation,active:!h.active}));
    }));
    return nodes;
  }
  function start(c) {
    const h=c.host;
    const model=el('input'),port=el('input');
    model.maxLength=96;model.placeholder='如 qwen-local';model.spellcheck=false;
    port.type='number';port.min=1024;port.max=65535;port.placeholder='如 8080';
    const tasks=choice('接受文字任务，每次由我在本机审批');
    tasks.firstChild.disabled=!h.tasks;
    const consent=choice('我已核实本机模型服务及其数据处理方式，允许发送经授权的文本。');
    const ok=button('确认启动',async e=>{
      e.currentTarget.disabled=true;
      try{
        await post({op:'start_agent',confirmed:consent.firstChild.checked,config:{
          workspace:h.workspace,generation:h.generation,port:port.valueAsNumber,model:model.value.trim(),accept_tasks:tasks.firstChild.checked
        }});
        dismiss();await refresh();
      } finally {check();}
    },'primary');
    const check=()=>ok.disabled=!consent.firstChild.checked || !port.value || !port.checkValidity()
      || !/^[-A-Za-z0-9_.:/]{1,96}$/.test(model.value.trim());
    model.oninput=port.oninput=consent.onchange=check;check();
    modal('在本机启动 AI',el('strong','',c.label+' · '+h.workspace+' · 世代 '+h.generation),
      el('p','small','仅访问 127.0.0.1 的 /v1/chat/completions 流式接口。每次仅发送请求正文和获准的协作材料，不提供工具。关闭浏览器后进程仍会工作。'),
      label('本机模型端口',port),label('模型 ID',model),h.tasks?tasks:el('p','small','管理端仅允许对话。'),consent,ok);
  }
  function approvals(item){
    const x=item.challenge;
    const decide=async (allow,button)=>{
      button.disabled=true;
      try{
        await post({op:'decide_task',data:{challenge:x,allow}});
        dismiss();toast(allow?'已记录一次批准，等待宿主核对。':'已拒绝任务。');await refresh();
      }finally{button.disabled=false}
    };
    const approve=button('仅批准本次',ev=>decide(true,ev.currentTarget),'primary');
    approve.disabled=true;
    const helpers=item.assistants.map(a=>el('p','small',
      (a.via?agentName(a.via):agentName(x.target))+' → '+agentName(a.agent)+' · 世代 '+a.generation));
    modal('核对文字任务',el('strong','',roomName(x.room)+' · '+(byDevice(x.requester)?.label||item.actor)),
      el('span','small','请求设备'),finger(x.requester),el('p','small','工作区 '+x.workspace+' · 世代 '+x.generation+' · '+new Date(x.expires_ms).toLocaleTimeString()+' 到期'),
      el('h3','','任务目标'),el('div','plain',item.goal),el('h3','','交付物'),el('div','plain',item.deliverable),
      ...(helpers.length?[el('h3','','允许收到相同任务的协作者'),...helpers]:[]),
      el('p','small','仅文本生成。根任务共享 8 次调用、32,768 Token 和 10 分钟上限。费用未知。'),
      el('span','small','任务 '+x.task+' · 运行 '+x.run),finger(x.fingerprint),
      choice('已核对目标、范围与请求者，同意本次执行',false,v=>approve.disabled=!v||Date.now()>=x.expires_ms),
      approve,button('拒绝本次',ev=>decide(false,ev.currentTarget),'danger'));
  }
  function nodes() {
    const c=who(),s=state.service;
    if(!c?.is_agent)return [];
    const list=[el('h3','','本机 AI'),...controls(c)];
    if(configured()){
      list.push(el('p','small',(s.connected?'已启动':'连接未知')+' · '+s.config.model+' · 本机 '+s.config.port),
        button('停止接单',()=>confirmAction('停止接单','中断本机宿主。未确认结束的任务会保留未知状态。',async()=>{
          const result=await post({op:'stop_agent'});
          if(!result.released)state.releasePending=true;
        },'停止'),'danger'));
    }else if(c.host?.active){
      const enable=button('启动本机 AI',()=>start(c),'primary');
      enable.disabled=state.overview.status!=='online';list.push(enable);
      if(s?.config)list.push(el('p','small','连接中断或授权已变。请检查后重新启动。'));
    }
    if(state.releasePending&&!configured()&&c.host?.online)list.push(el('p','small','尚未确认释放租约，请等待过期。'));
    const pending=s?.reviews||[];
    list.push(el('h3','','待我审批 · '+pending.length));
    for(const item of pending){
      const row=button('',()=>approvals(item),'review-item');
      row.append(el('strong','',item.goal),el('small','',roomName(item.challenge.room)+' · '+new Date(item.challenge.expires_ms).toLocaleTimeString()+' 到期'));
      list.push(row);
    }
    return list;
  }
  async function refreshLocal(){
    const prev=state.service?.reviews||[];
    state.service=dedicated()?await post({op:'agent_state'}).catch(()=>null):null;
    const items=state.service?.reviews||[];
    if(items.some(x=>!prev.some(y=>y.challenge.id===x.challenge.id)))toast('有新的文字任务等待本机审批');
    document.querySelector('[data-tab=tasks]').textContent=items.length?'任务 · '+items.length:'任务';
  }
  return {dedicated,status,bind,controls,nodes,refreshLocal,agentName};
})();
