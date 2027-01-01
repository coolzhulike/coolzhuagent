// 完整浏览器交互。只模拟本机 SSE 供应方，Hub、终端和宿主均为独立 Windows 进程。
const {named,inspect,assert}=require('./browser_lab.cjs');
const dialog=p=>p.locator('#dialog[open]');
const closed=p=>dialog(p).waitFor({state:'hidden'});
const tab=(p,t)=>p.locator('[data-tab='+t+']').click();
const button=(p,text)=>named(p,text).click();
const sync=p=>p.locator('#sync').click();
const member=(p,name)=>p.locator('#room-info .person').filter({hasText:name});
async function grant(p,name){
  await member(p,name).click();
  await button(p,'管理委派权限');
  await dialog(p).getByRole('button',{name:/允许 · 真人甲/}).click();
  await closed(p);
  await member(p,name).click();
  await button(p,'管理委派权限');
  await dialog(p).getByRole('button',{name:/撤销 · 真人甲/}).waitFor();
  await p.locator('#close').click();
}
async function submit(p,goal,withHelper,loseReceipt=false){
  await p.locator('#new-task').click();
  const form=dialog(p);
  const pick=form.getByLabel('执行 AI');
  assert.ok(await named(p,'核对委派').isDisabled());
  await form.getByLabel('任务目标').fill(goal);
  await form.getByLabel('交付物').fill('一条文字证据');
  assert.ok(await named(p,'核对委派').isDisabled());
  const actor=await pick.locator('option').filter({hasText:'助理甲'}).getAttribute('value');
  await pick.selectOption(actor);
  if(withHelper)await form.getByRole('checkbox',{name:/助理乙/}).check();
  await button(p,'核对委派');
  assert.ok(await named(p,'确认委派').isDisabled());
  assert.ok((await form.textContent()).includes('test-work'));
  await form.getByLabel(/已确认目标/).check();
  await button(p,'确认委派');
  if(loseReceipt)await named(p,'查询原记录').waitFor();
  else await form.locator('[data-record]').waitFor();
}
async function approve(q,goal,allow=true){
  await tab(q,'tasks');
  await sync(q);
  const item=q.locator('.review-item:not(.task-row)').filter({hasText:goal});
  await item.waitFor({timeout:18000});
  await item.click();
  await dialog(q).getByText('一条文字证据',{exact:true}).waitFor();
  assert.ok(await named(q,'仅批准本次').isDisabled());
  if(allow){
    await dialog(q).getByLabel(/已核对目标/).check();
    await button(q,'仅批准本次');
  }else await button(q,'拒绝本次');
  await closed(q);
}
async function send(p,text){
  await p.locator('#message').fill(text);
  await p.locator('#send').click();
}
async function result(p,state){
  await dialog(p).locator('[data-record][data-state='+state+']').waitFor({timeout:20000});
}
async function runGroup(p,q,b,requests,ownerDir){
  await tab(p,'chats');await p.locator('#new').click();
  await dialog(p).getByLabel('群名称').fill('联调工作组');
  for(const label of ['助理甲','助理乙'])await dialog(p).getByLabel(new RegExp(label)).check();
  await button(p,'创建群聊');
  await p.locator('#room-name').filter({hasText:'联调工作组'}).waitFor();
  await send(p,'@助理甲 大家看看');
  await p.getByText('未点名 · 静默',{exact:true}).waitFor();
  await p.locator('#kind').selectOption('notice');
  await send(p,'公告不会执行');
  await p.getByText('公告 · 静默',{exact:true}).waitFor();
  await p.locator('#kind').selectOption('normal');
  assert.equal(requests.length,0);
  await p.locator('#message').fill('请确认收到');
  await p.locator('#pick').click();
  await dialog(p).getByLabel(/助理甲/).check();
  await button(p,'确定回答者');
  await closed(p);
  assert.equal(await p.locator('#message').inputValue(),'请确认收到');
  await p.locator('#send').click();
  await p.locator('.bubble').filter({hasText:'本机已收到，核对完成。'}).first().waitFor({timeout:16000});
  assert.deepEqual(requests,['请确认收到']);
  assert.equal(await p.locator('#message').inputValue(),'');
  // 先选引用，再点头像。引用只是资料，只有明确选择的回答者会收到追问。
  await p.locator('.body').filter({hasText:'本机已收到，核对完成。'}).first()
    .getByRole('button',{name:'回复',exact:true}).click();
  await named(p,'点名 助理甲').first().click();
  await p.locator('#quote').waitFor();
  await send(p,'请补充说明');
  await p.locator('.bubble').filter({hasText:'本机已收到，核对完成。'}).nth(2).waitFor({timeout:16000});
  assert.equal(requests.length,2);
  assert.ok(requests[1].startsWith('请补充说明')&&requests[1].includes('本机已收到，核对完成。'));
  await member(p,'助理甲').waitFor();
  await button(p,'设置回复策略');
  await button(p,'允许群询问');
  await closed(p);
  await p.locator('#kind').selectOption('ask_summary');
  await p.locator('#pick').click();
  await dialog(p).getByLabel(/助理乙/).check();
  assert.ok(await named(p,'确定回答者').isDisabled());
  await dialog(p).getByLabel(/助理甲/).check();
  await button(p,'确定回答者');
  await send(p,'请分别作答并汇总');
  await dialog(p).getByText(/助理乙 · 唯一汇总者/).waitFor();
  assert.equal(requests.length,2);
  await inspect(p,'confirm-group');
  await button(p,'确认询问');
  await p.locator('.bubble').filter({hasText:'群询问汇总 · 已收 2/2'}).waitFor({timeout:22000});
  assert.equal(requests.length,5);
  assert.equal(requests.filter(x=>x==='请分别作答并汇总').length,2);
  assert.ok(requests[4].includes('第 2 位的回答'));
  await inspect(p,'group-replies');
  for(const name of ['助理甲','助理乙'])await grant(p,name);
  await submit(p,'独立测试目标一',true);
  await approve(q,'独立测试目标一');
  await approve(b,'独立测试目标一');
  await result(p,'succeeded');
  await inspect(p,'task-proof');
  assert.equal(requests.length,7);
  assert.ok(requests.at(-1).includes('协作者 1'));
  assert.ok((await dialog(p).textContent()).includes('42/32768'));
  assert.equal(await p.locator('#feed').getByText(/独立测试目标一|禁止上传/).count(),0);
  await p.locator('#close').click();
  // 只在此套测试的新建客户端库中模拟 Hub 已接纳但本机没有写入结果。
  const {DatabaseSync}=require('node:sqlite');
  const db=new DatabaseSync(require('node:path').join(ownerDir,'client.db'));
  db.exec("PRAGMA busy_timeout=5000");
  try{
    db.exec("CREATE TRIGGER no_receipt BEFORE DELETE ON task_pending BEGIN SELECT RAISE(ABORT,'test'); END");
    await submit(p,'发起后取消二',false,true);
    assert.equal(db.prepare('SELECT count(*) AS n FROM task_pending').get().n,1);
    db.exec('DROP TRIGGER no_receipt');
    await p.locator('#close').click();
    await tab(p,'chats');await tab(p,'tasks');
    await p.locator('[data-pending]').getByRole('button',{name:'查证原号'}).click();
    await result(p,'waiting_approval');
    assert.equal(db.prepare('SELECT count(*) AS n FROM task_pending').get().n,0);
    assert.equal(db.prepare('SELECT count(*) AS n FROM task_submissions').get().n,2);
  }finally{db.close()}
  await result(p,'waiting_approval');
  await button(p,'请求取消');
  await button(p,'请求取消');
  await closed(p);
  await p.locator('.task-row[data-state=cancelled]').filter({hasText:'发起后取消二'}).waitFor({timeout:15000});
  assert.equal(requests.length,7);
  await submit(p,'主机明确拒绝三',false);
  await approve(q,'主机明确拒绝三',false);
  await result(p,'rejected');
  await p.locator('#close').click();
  assert.equal(requests.length,7);
  await inspect(p,'tasks');
  await tab(p,'contacts');
  await p.locator('#side-content .person').filter({hasText:'助理甲'}).click();
  await button(p,'发起私聊');await button(p,'开始私聊');
  await p.locator('#room-name').filter({hasText:'助理甲'}).waitFor();
  await send(p,'只发给助理甲');
  await p.locator('.bubble').filter({hasText:'本机已收到'}).waitFor({timeout:15000});
  assert.equal(requests.length,8);
  await sync(q);await sync(b);
  assert.equal(await q.locator('#feed').getByText(/禁止上传/).count(),0);
  await tab(p,'chats');
  await p.locator('[data-room]').filter({hasText:'联调工作组'}).click();
  await p.setViewportSize({width:360,height:760});
  await p.locator('#kind').selectOption('ask_summary');
  await p.locator('#pick').click();
  await dialog(p).getByLabel(/助理乙/).check();
  await dialog(p).getByLabel(/助理甲/).check();
  await button(p,'确定回答者');
  await inspect(p,'group-360');
  await p.setViewportSize({width:1440,height:840});
  console.log('两台 AI 的群聊、询问与汇总、独立审批、协作、取消、拒绝及真人私聊通过，实际模型出口',requests.length);
}
module.exports=runGroup;
