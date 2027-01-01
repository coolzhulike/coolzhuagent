// 在隔离的本机目录和回环网络验证设备角色，测试不使用用户的模型、密钥和聊天记录。
const {run,open,stop,inspect,named,assert}=require('./browser_lab.cjs');
const http=require('node:http');
const {once}=require('node:events');
const choose=(page,tab)=>page.locator('[data-tab='+tab+']').click();
const sync=page=>page.locator('#sync').click();
const connected=page=>page.locator('#connection').filter({hasText:'已连接'}).waitFor();
const modal=page=>page.locator('#dialog[open]');

async function pair(p,q,label,port){
  await choose(p,'devices');
  await p.locator('#new').click();
  const code=await modal(p).locator('textarea').inputValue();
  await p.locator('#close').click();
  await q.locator('#join-tab').click();
  await q.locator('#label').fill(label);
  await q.locator('#code').fill(code);
  await q.locator('#preview').click();
  const finger=await q.locator('#proof .fingerprint').last().textContent();
  await q.locator('#trust').check();
  await q.locator('#begin').click();
  await q.locator('#connection').filter({hasText:'等待核对'}).waitFor();
  await sync(p);
  await named(p,'核对 · '+label).click();
  assert.equal(await modal(p).locator('.fingerprint').textContent(),finger);
  assert.ok(await named(p,'登记为专用 AI').isDisabled());
  await modal(p).locator('input[type=checkbox]').check();
  await named(p,'登记为专用 AI').click();
  await modal(p).getByRole('textbox',{name:/工作区代号/}).fill('../bad');
  await modal(p).getByLabel(/允许申请文字任务/).check();
  await modal(p).getByLabel(/专用 Windows 身份/).check();
  assert.ok(await named(p,'登记 AI').isDisabled());
  await modal(p).getByRole('textbox',{name:/工作区代号/}).fill('test-work');
  await named(p,'登记 AI').click();
  await modal(p).waitFor({state:'hidden'});
  await sync(q);await connected(q);
  assert.ok(await q.locator('#new').isHidden());
  await choose(q,'tasks');
  await named(q,'启动本机 AI').click();
  assert.ok(await named(q,'确认启动').isDisabled());
  await modal(q).getByLabel('本机模型端口').fill(String(port));
  await modal(q).getByLabel('模型 ID').fill('local-test');
  await modal(q).getByLabel(/接受文字任务/).check();
  assert.ok(await named(q,'确认启动').isDisabled());
  await modal(q).getByLabel(/已核实本机模型/).check();
  await named(q,'确认启动').click();
  await named(q,'停止接单').waitFor();
  await sync(p);
  await p.locator('#side-content .person').filter({hasText:label}).filter({hasText:'可申请任务'}).waitFor();
}
function provider(){
  const requests=[];
  const server=http.createServer((req,res)=>{
    let body='';
    req.setEncoding('utf8');
    req.on('data',chunk=>body+=chunk);
    req.on('end',()=>{
      const data=JSON.parse(body);
      assert.equal(req.url,'/v1/chat/completions');
      assert.equal(req.headers.authorization,undefined);
      assert.equal(data.tools,undefined);
      assert.equal(data.model,'local-test');
      assert.equal(data.messages.length,1);
      requests.push(data.messages[0].content);
      res.writeHead(200,{'content-type':'text/event-stream'});
      res.write('data: '+JSON.stringify({choices:[{delta:{content:'本机已收到',reasoning_content:'禁止上传'}}]})+'\n\n');
      setTimeout(()=>res.end('data: '+JSON.stringify({choices:[{delta:{content:'，核对完成。'},finish_reason:'stop'}],usage:{prompt_tokens:14,completion_tokens:7}})+'\n\ndata: [DONE]\n\n'),80);
    });
  });
  return {server,requests};
}
run(async browser=>{
  const {server,requests}=provider();
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  try{
    const owner=await open(browser,'owner');
    const ai=await open(browser,'agent-a',1100);
    const p=owner.page,q=ai.page;
    await p.locator('#label').fill('真人甲');
    await p.locator('#trust').check(); await p.locator('#begin').click();
    await connected(p);
    await pair(p,q,'助理甲',server.address().port);
    await inspect(q,'ai-started');
    assert.deepEqual(requests,[]);
    const second=await open(browser,'agent-b',1140);
    await pair(p,second.page,'助理乙',server.address().port);
    await require('./agent_flow.cjs')(p,q,second.page,requests,owner.dir);
    await stop(second);
    await choose(q,'tasks');
    await named(q,'停止接单').click();
    await named(q,'停止').click();
    await named(q,'启动本机 AI').waitFor();
    await stop(ai);
    const reopened=await open(browser,'agent-a');
    await connected(reopened.page);
    await choose(reopened.page,'tasks');
    await named(reopened.page,'启动本机 AI').waitFor();
    assert.ok(await named(reopened.page,'停止接单').isHidden());
    await stop(reopened);
    await stop(owner);
    console.log('Windows 专用身份核对、本机模型启停和冷启动默认关闭通过');
  }finally{server.closeAllConnections();server.close()}
});
