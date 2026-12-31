// 从空目录启动两个独立 Windows 进程。只对合成身份使用本机浏览器。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const readline = require('node:readline');
const { chromium } = require('playwright-core');

const binary = fs.realpathSync(process.argv[2]);
const output = fs.mkdtempSync(path.resolve('tmp/lan-ui-'));
const children = new Set();
const failures = [];
const named = (page, name) => page.getByRole('button', {name, exact:true});
async function open(browser, label, width=1440) {
  const dir = path.join(output, label);
  const child = spawn(binary,['--data',dir,'--print-url'],{windowsHide:true,stdio:['ignore','pipe','pipe']});
  children.add(child);
  const lines = readline.createInterface({input:child.stdout});
  const url = await Promise.race([
    once(lines,'line',{signal:AbortSignal.timeout(18000)}).then(([line])=>line),
    once(child,'exit').then(()=>{throw Error('面板提前退出')}),
  ]);
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+\/#[\w-]{43}$/.test(url));
  const context = await browser.newContext({viewport:{width,height:840},colorScheme:'dark'});
  const page = await context.newPage();
  page.setDefaultTimeout(8500);
  page.on('pageerror',e=>failures.push(e.message));
  page.on('request',r=>{
    if(!r.url().startsWith(new URL(url).origin+'/')&&!r.url().startsWith('data:')) failures.push('非本机请求');
  });
  await page.goto(url);
  assert.equal(new URL(page.url()).hash,'');
  const api = new URL('/local',url);
  const unauthorized=await context.request.post(api.href,{data:{op:'info'}});
  assert.equal(unauthorized.status(),403);
  child.once('exit',()=>children.delete(child));
  return {page,child,context};
}
async function stop(session) {
  const {page,child,context}=session;
  await page.locator('button[data-tab=devices]').click();
  await named(page,'退出本机服务').click();
  const exit=once(child,'exit',{signal:AbortSignal.timeout(15000)});
  await named(page,'退出').click();
  assert.equal((await exit)[0],0);
  await context.close();
}
async function inspect(page, name){
  const issues=await page.evaluate(()=>{
    const side=document.querySelector('.sidebar');
    return [
      document.documentElement.scrollWidth>innerWidth && '窗口横向溢出',
      side.offsetWidth>0 && side.scrollWidth>side.clientWidth+1 && '侧栏横向溢出',
      ...['#conversation','.composer','.thread-title','.setup-card','.bar'].filter(q=>{
        const e=document.querySelector(q);
        return e.offsetWidth && e.scrollWidth>e.clientWidth+2;
      })
    ].filter(Boolean);
  });
  assert.deepEqual(issues,[],name);
  await page.screenshot({path:path.join(output,name+'.png')});
}
async function main(){
  const browser=await chromium.launch({headless:true,executablePath:process.env.LAN_TEST_CHROMIUM||undefined});
  console.log('测试目录',path.basename(output));
  try{
    const a=await open(browser,'a');
    const b=await open(browser,'b',1100);
    const p=a.page, q=b.page;
    await p.getByText('未配置',{exact:true}).waitFor();
    assert.ok(await p.locator('#begin').isDisabled());
    await inspect(p,'setup');
    await p.locator('#label').fill('桌面甲');
    await p.locator('#trust').check();
    await p.locator('#begin').click();
    await p.getByText('已连接',{exact:true}).waitFor();
    await p.locator('[data-tab=devices]').click();
    await p.locator('#new').click();
    await p.locator('.qr').waitFor();
    const code=await p.locator('#dialog textarea').inputValue();
    assert.ok(code.startsWith('czlan1.'));
    await p.locator('#close').click();
    await q.locator('#join-tab').click();
    await q.locator('#label').fill('桌面乙');
    await q.locator('#code').fill(code);
    await q.locator('#preview').click();
    await q.locator('#proof .fingerprint').first().waitFor();
    const device=await q.locator('#proof .fingerprint').last().textContent();
    await q.locator('#trust').check();
    await q.locator('#begin').click();
    await q.getByText('等待核对',{exact:true}).waitFor();
    await p.locator('#sync').click();
    await named(p,'核对 · 桌面乙').click();
    assert.equal(await p.locator('#dialog .fingerprint').textContent(),device);
    assert.ok(await named(p,'批准设备').isDisabled());
    await p.locator('#dialog input').check();
    await named(p,'批准设备').click();
    await q.locator('#sync').click();
    await q.getByText('已连接',{exact:true}).waitFor();
    await p.locator('[data-tab=chats]').click();
    await p.locator('#new').click();
    await p.locator('#dialog input:not([type=checkbox])').fill('产品协作群');
    await p.locator('#dialog input[type=checkbox]').check();
    await named(p,'创建群聊').click();
    await p.locator('#message').fill('进度确认 <img src=x onerror=alert(1)>');
    await p.locator('#send').click();
    await p.locator('.bubble').filter({hasText:'进度确认'}).waitFor();
    await q.locator('#sync').click();
    await q.locator('[data-room]').first().click();
    await q.locator('.bubble').filter({hasText:'进度确认'}).waitFor();
    assert.equal(await q.locator('.bubble img').count(),0);
    await q.locator('#message').fill('收到，准备在离线后复核。');
    await q.locator('#message').press('Enter');
    await p.locator('.bubble').filter({hasText:'收到'}).waitFor();

    await inspect(p,'chat-dark');
    await p.locator('#theme').click();
    await inspect(p,'chat-light');
    await p.locator('#search').click();
    await p.locator('#query').fill('离线');
    await p.waitForFunction(()=>document.querySelectorAll('.bubble').length===1);
    await p.locator('#clear').click();
    for(const width of [1024,780,412,360]){
      await q.setViewportSize({width,height:780});
      if(!await q.locator('#conversation').isVisible())await q.locator('[data-room]').first().click();
      await inspect(q,'chat-'+width);
    }
    await q.setViewportSize({width:1100,height:810});
    await q.locator('#message').fill('跨重启草稿');
    await q.getByText('草稿已保存',{exact:true}).waitFor();
    await stop(b);
    const c=await open(browser,'b');
    await c.page.waitForFunction(()=>document.querySelector('#message').value==='跨重启草稿');
    await c.page.getByText('已连接',{exact:true}).waitFor();
    await stop(a);
    const peer=c.page;
    await peer.locator('#sync').click();
    await peer.getByText('连接未知',{exact:true}).first().waitFor();
    await peer.locator('#message').fill('主机重启后只出现一次');
    await peer.locator('#send').click();
    await peer.getByText('仅本机 · 待同步',{exact:true}).waitFor();
    const d=await open(browser,'a');
    await d.page.getByText('已连接',{exact:true}).waitFor();
    await peer.locator('#sync').click();
    await d.page.locator('.bubble').filter({hasText:'主机重启后'}).waitFor({timeout:18000});
    assert.equal(await d.page.locator('.bubble').filter({hasText:'主机重启后'}).count(),1);
    await d.page.locator('[data-tab=contacts]').click();
    await d.page.locator('#side-content .person').filter({hasText:'桌面乙'}).click();
    await named(d.page,'发起私聊').click();
    await named(d.page,'开始私聊').click();
    await d.page.locator('#room-name').filter({hasText:'桌面乙'}).waitFor();
    assert.equal(await d.page.locator('.bubble').count(),0);
    await d.page.locator('#message').fill('私聊不进入群记录');
    await d.page.locator('#send').click();
    await peer.locator('#sync').click();
    await peer.locator('[data-room]').filter({hasText:'桌面甲'}).waitFor();
    assert.equal(await peer.locator('.bubble').filter({hasText:'私聊不进入群记录'}).count(),0);
    await peer.locator('[data-room]').filter({hasText:'桌面甲'}).click();
    await peer.locator('.bubble').filter({hasText:'私聊不进入群记录'}).waitFor();
    await stop(c);
    await stop(d);
    assert.deepEqual(failures,[]);
    console.log('双实例审批、收发、搜索、窄屏与身份恢复通过');
  } finally {
    for(const child of children)if(child.exitCode===null)child.kill();
    await browser.close();
  }
}
main().catch(e=>{console.error(e.message.replace(/#[\w-]{43}/g,'#***'),e.stack?.split('\n').filter(x=>x.includes('windows_verify')).join('\n'));process.exitCode=1;});
