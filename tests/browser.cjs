/* Smoke test con el SDK REAL y un anfitrión de protocolo simulado, aislado.
   KANLANE_SDK_ROOT=/ruta/Kanlane/plugins/sdk NODE_PATH=... node tests/browser.cjs */
const {chromium}=require('playwright');
const {readFile}=require('node:fs/promises');
const path=require('node:path');
const http=require('node:http');
const assert=require('node:assert/strict');
const os=require('node:os');
const root=path.resolve(__dirname,'..');
(async()=>{
  if(!process.env.KANLANE_SDK_ROOT) throw Error('Indica KANLANE_SDK_ROOT con la carpeta plugins/sdk del repo de Kanlane.');
  const server=http.createServer(async(req,res)=>{
    try{
      if(req.url==='/host'){
        res.setHeader('Content-Type','text/html');
        res.end(`<!doctype html><html lang="es"><title>Host de prueba</title><body><script>
        window.db={};window.calls=[];window.framesList=[];window.forms=[];window.buttons={};
        function frame(mode,src='/index.html'){const f=document.createElement('iframe');f.name=mode;f.src=src;f.setAttribute('sandbox','allow-scripts allow-forms allow-popups allow-downloads');f.style='width:100%;height:900px;border:0';if(mode==='background') f.style.display='none';document.body.append(f);framesList.push(f);}
        addEventListener('message',ev=>{const m=ev.data,f=framesList.find(f=>f.contentWindow===ev.source);if(!f||m.wh!==1)return;
        const reply=value=>ev.source.postMessage({wh:1,type:'result',id:m.id,ok:true,value},'*');
        if(m.type==='hello'){ev.source.postMessage({wh:1,type:'welcome',granted:m.manifest.permissions,context:{mode:f.name,locale:'es',project:{id:'p1',name:'Personal'},theme:{scheme:'light',vars:{'--accent-solid':'#8b4513'}}}},'*');return;}
        calls.push(m);const p=m.params||{};
        if(m.method==='storage.get') reply(db[p.key]??null);
        else if(m.method==='storage.keys')reply(Object.keys(db));
        else if(m.method==='storage.set'){db[p.key]=p.value;reply(true);for(const other of framesList)if(other!==f)other.contentWindow.postMessage({wh:1,type:'event',name:'storage',data:{key:p.key,scope:'user'}},'*');}
        else if(m.method==='storage.remove'){delete db[p.key];reply(true);}
        else if(m.method==='ui.addButton'){buttons[p.id]=p;reply(true);}
        else if(m.method==='ui.removeButton'){delete buttons[p.id];reply(true);}
        else if(m.method==='ui.form')forms.push({spec:p,reply});
        else reply(true);
        });
        frame('panel');
        </script></body></html>`);return;
      }
      const pathname=req.url.split('?')[0];
      const file=path.resolve(root,pathname==='/legacy.html'?'tests/fixtures/legacy-panel.html':'.'+pathname);if(!file.startsWith(root+path.sep))throw Error();
      res.setHeader('Content-Type',file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html');res.end(await readFile(file));
    }catch{res.statusCode=404;res.end('Not found');}
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  let browser;
  try{
    browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})});const page=await browser.newPage({viewport:{width:1100,height:1100}}),errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('https://kanlane.com/plugins/sdk/*',async route=>{const file=path.basename(new URL(route.request().url()).pathname);await route.fulfill({path:path.join(process.env.KANLANE_SDK_ROOT,file),contentType:file.endsWith('.css')?'text/css':'text/javascript'});});
    await page.goto(`http://127.0.0.1:${server.address().port}/host`);
    let panel=page.frame({name:'panel'});await panel.locator('#content').waitFor({state:'visible'});
    assert.equal(await panel.locator('.reminder').count(),2);
    assert.equal(await panel.locator('#status').innerText(),'');
    await panel.locator('.time').nth(0).fill('08:35');await panel.locator('.time').nth(1).fill('13:25');
    const savedSchedule=await panel.locator('.time').evaluateAll(els=>els.map(el=>el.value));
    assert.equal(await panel.locator('#preferences').getAttribute('open'),null);
    await page.evaluate(()=>frame('background'));await page.waitForFunction(()=>buttons.open);
    await panel.locator('#add').click();assert.equal(await panel.locator('.reminder').count(),3);
    await panel.locator('.reminder').last().locator('.remove').click();
    await panel.locator('#preferences > summary').click();
    assert.equal(await panel.locator('#show-toolbar').isChecked(),true);
    await panel.locator('#show-toolbar').uncheck();
    await panel.locator('#url').fill('https://example.com/fichaje');await panel.locator('#popup').selectOption('temporary');
    await panel.locator('button[type=submit]').click();
    await page.waitForFunction(()=>db.config?.url==='https://example.com/fichaje');
    await page.waitForFunction(()=>!buttons.open);
    assert.equal(await page.evaluate(()=>db.config.showToolbarButton),false);
    assert.ok(await page.evaluate(()=>buttons['open-command']&&buttons['open-calendar']));
    await panel.locator('#show-toolbar').check();await panel.locator('button[type=submit]').click();
    await page.waitForFunction(()=>buttons.open);
    assert.ok(await page.evaluate(()=>!buttons.open.label.includes('KanBell ·')));
    await panel.locator('#show-toolbar').uncheck();await panel.locator('button[type=submit]').click();await page.waitForFunction(()=>!buttons.open);
    const savedConfig=await page.evaluate(()=>structuredClone(db.config));
    const reloaded=page.waitForEvent('framenavigated',{predicate:f=>f.name()==='panel'&&f.url().endsWith('/index.html')});
    await page.evaluate(()=>{const f=framesList.find(f=>f.name==='panel');f.remove();framesList=framesList.filter(x=>x!==f);frame('panel');});
    panel=await reloaded;await panel.locator('#content').waitFor({state:'visible'});
    await panel.locator('#preferences > summary').click();assert.equal(await panel.locator('#show-toolbar').isChecked(),false);
    await panel.locator('#test').click();await page.waitForFunction(()=>calls.some(c=>c.method==='ui.toast'&&c.params.message.includes('Prueba')));
    await panel.locator('#pause-today').click();assert.ok(await panel.locator('#pause').inputValue());await panel.locator('#resume').click();assert.equal(await panel.locator('#pause').inputValue(),'');
    await panel.locator('.help-panel > summary').click();
    await panel.locator('#windows').click();await page.waitForFunction(()=>calls.some(c=>c.method==='ui.notify'&&c.params.tag==='kanbell-test'));
    const dl=page.waitForEvent('download');await panel.locator('#export').click();assert.equal((await dl).suggestedFilename(),'kanbell-recordatorios.ics');
    await panel.locator('.help-panel > summary').click();await panel.locator('#preferences > summary').click();
    for(const width of [1100,390,320]) for(const theme of ['light','dark']){
      await page.setViewportSize({width,height:1100});
      await page.evaluate(theme=>{
        const vars=theme==='dark'?{'--bg':'#111215','--surface':'#18191e','--surface-2':'#26272c','--ink':'#f3f4f6','--ink-soft':'#a3a7b2','--ink-faint':'#a3a7b2','--line':'#303137','--line-strong':'#454750','--accent-solid':'#e4e6eb','--accent-ink':'#18191e'}:{'--bg':'#f4f5f7','--surface':'#ffffff','--surface-2':'#eeeeef','--ink':'#17181c','--ink-soft':'#5d6068','--ink-faint':'#686c76','--line':'#e2e3e6','--line-strong':'#c8cbd1','--accent-solid':'#18181b','--accent-ink':'#ffffff'};
        document.body.style.background=vars['--bg'];
        for(const f of framesList)f.contentWindow.postMessage({wh:1,type:'event',name:'theme',data:{scheme:theme,vars}},'*');
      },theme);
      await panel.locator('html[data-theme="'+theme+'"]').waitFor();
      assert.ok(await panel.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),width+' '+theme);
      await page.locator('iframe[name="panel"]').evaluate((el,height)=>el.style.height=height+'px',await panel.evaluate(()=>Math.max(document.body.scrollHeight,document.documentElement.scrollHeight)+40));
      await panel.evaluate(()=>scrollTo(0,0));
      await page.screenshot({path:path.join(os.tmpdir(),'kanbell-minimal-'+theme+'-'+width+'.png'),fullPage:true});
      await panel.locator('#preferences > summary').click();
      assert.ok(await panel.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'ajustes '+width+' '+theme);
      await page.locator('iframe[name="panel"]').evaluate((el,height)=>el.style.height=height+'px',await panel.evaluate(()=>Math.max(document.body.scrollHeight,document.documentElement.scrollHeight)+40));
      await panel.evaluate(()=>scrollTo(0,0));
      await page.screenshot({path:path.join(os.tmpdir(),'kanbell-settings-'+theme+'-'+width+'.png'),fullPage:true});
      await panel.locator('#preferences > summary').click();
      await page.locator('iframe[name="panel"]').evaluate(el=>el.style.height='900px');
    }
    // Disparo real del motor en el iframe de segundo plano.
    await page.evaluate(()=>{const old=framesList.find(f=>f.name==='background');old.remove();framesList=framesList.filter(f=>f!==old);const d=new Date();db.config.popup='persistent';db.config.reminders=[{id:'test',name:'Fichar prueba',enabled:true,days:[d.getDay()],time:String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0')}];frame('background');});
    await page.waitForFunction(()=>forms.length===1);
    assert.equal(await page.evaluate(()=>forms[0].spec.title),'Fichar prueba');
    await page.evaluate(()=>forms.shift().reply({minutes:'5'}));
    await page.waitForFunction(()=>Object.values(db).some(v=>v.status==='snoozed'));
    // Acción desde el panel resuelve la misma ocurrencia compartida.
    await panel.locator('.dismiss').waitFor();await panel.locator('.dismiss').click();
    await page.waitForFunction(()=>Object.values(db).some(v=>v.status==='dismissed'));
    assert.equal(await page.evaluate(()=>!!buttons.open),false,'los avisos no vuelven a mostrar el botón oculto');
    // Reproduce el fallo reportado: HTML 1.2 en caché con el controlador actual.
    const beforeWrites=await page.evaluate(()=>calls.filter(c=>c.method==='storage.set').length);
    await page.evaluate(config=>{db.config=config;frame('legacy','/legacy.html');},savedConfig);
    const legacy=page.frameLocator('iframe[name="legacy"]');
    await legacy.locator('#content').waitFor({state:'visible'});
    assert.equal(await legacy.locator('h1').innerText(),'KanBell');
    assert.equal(await legacy.locator('#status').innerText(),'');
    assert.equal(await legacy.locator('#next-name').count(),1);
    assert.equal(await legacy.locator('#show-toolbar').count(),1);
    assert.deepEqual(await legacy.locator('.time').evaluateAll(els=>els.map(el=>el.value)),savedSchedule);
    assert.match(await legacy.locator('link[href*="kanbell.css"]').getAttribute('href'),/v=1\.3\.1/);
    assert.equal(await page.evaluate(()=>calls.filter(c=>c.method==='storage.set').length),beforeWrites,'reconstruir la interfaz no escribe horarios');
    await legacy.locator('#preferences > summary').click();
    assert.equal(await legacy.locator('#show-toolbar').isChecked(),false);
    await legacy.locator('button[type=submit]').click();
    await legacy.locator('#status').filter({hasText:'Guardado.'}).waitFor();
    assert.deepEqual(await page.evaluate(()=>db.config.reminders.map(r=>r.time)),savedSchedule);
    assert.deepEqual(errors,[]);
    console.log('OK: HTML 1.2 con JS actual, horarios conservados, botón ocultable, guardado, pausa, ICS, claro/oscuro a 1100/390/320 px y motor de avisos.');
  }finally{await browser?.close();await new Promise(r=>server.close(r));}
})().catch(e=>{console.error(e);process.exitCode=1;});
