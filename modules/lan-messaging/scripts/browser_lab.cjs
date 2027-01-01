// 从空目录启动独立 Windows 进程。只对合成身份使用本机浏览器。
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
  return {page,child,context,dir};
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

async function panelTest(body) {
  const browser=await chromium.launch({headless:true,executablePath:process.env.LAN_TEST_CHROMIUM||undefined});
  console.log('测试目录',path.basename(output));
  try{
    await body(browser);
    assert.deepEqual(failures,[]);
  } finally {
    for(const child of children)if(child.exitCode===null)child.kill();
    await browser.close();
  }
}
function run(body) {
  panelTest(body).catch(e=>{
    console.error(e.message.replace(/#[\w-]{43}/g,'#***'),e.stack?.split('\n').filter(x=>x.includes('_verify')||x.includes('browser_lab')||x.includes('agent_flow')).join('\n'));
    process.exitCode=1;
  });
}
module.exports={run,open,stop,inspect,named,assert};
