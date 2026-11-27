(function(){
  'use strict';
  const K=KanBell;
  const $=id=>{const el=document.getElementById(id);if(!el)throw Error('Falta el elemento #'+id+'. Recarga Kanlane con Ctrl+F5 para actualizar KanBell.');return el;};
  const MANIFEST={id:'com.jmscb24.kanbell',name:'KanBell',version:'1.3.1',description:'Recordatorios de fichaje con horarios semanales.',author:'Javier Marina',icon:'bell',color:34,permissions:['storage','ui:extend','notifications']};
  const scriptUrl=document.currentScript?.src;
  const days=['Dom','Lun','Mar','Mié','Jue','Vie','Sáb'];
  let wh, store, config, audio, checking=false, lastLabel='', localSaved=0;
  let toolbarUpdate=Promise.resolve(), toolbarVisible=null;
  let toolbarDetails={label:'KanBell',tooltip:'Abrir KanBell'};
  const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  function mountPanel(){
    // La interfaz viaja con su controlador: un index antiguo no deja controles ausentes.
    $('app').innerHTML=`
      <header class="app-header"><h1>KanBell</h1></header>
      <p id="status" role="status"></p>
      <div id="content" hidden>
        <section class="next" aria-label="Próximo aviso">
          <span class="eyebrow">Próximo aviso</span><h2 id="next">—</h2>
          <p id="next-name"></p><p id="countdown"></p>
          <a id="portal" target="_blank" rel="noopener noreferrer" hidden>Abrir portal ↗</a>
        </section>
        <section id="pending-section" hidden><h2>Pendientes</h2><div id="pending" aria-live="polite"></div></section>
        <form id="settings">
          <section class="schedule">
            <div class="section-head"><h2>Horarios</h2><button type="button" class="wh-btn" id="add">+ Añadir</button></div>
            <div id="reminders"></div>
          </section>
          <details id="preferences" class="settings-panel">
            <summary>Ajustes</summary>
            <div class="settings-body">
              <label class="setting"><span>Botón en la barra de tareas <small>Ocultarlo no desactiva los avisos.</small></span><input id="show-toolbar" type="checkbox"></label>
              <label class="setting"><span>Sonido</span><input id="sound" type="checkbox"></label>
              <label class="setting"><span>Aviso</span><select id="popup" class="wh-select"><option value="persistent">Hasta descartarlo</option><option value="temporary">Temporal</option></select></label>
              <label class="setting"><span>Portal de fichaje</span><input id="url" class="wh-input" type="url" placeholder="https://…" maxlength="500"></label>
              <label class="setting"><span>Pausar hasta <small>Día incluido.</small></span><input id="pause" class="wh-input" type="date"></label>
              <div class="wh-row pause-actions"><button id="pause-today" type="button" class="wh-btn">Pausar hoy</button><button id="resume" type="button" class="wh-btn">Reanudar</button></div>
              <p class="timezone">Zona horaria: <span id="zone"></span></p>
            </div>
          </details>
          <div class="actions wh-row"><button class="wh-btn is-primary" type="submit">Guardar</button><button id="test" class="wh-btn" type="button">Probar aviso</button></div>
        </form>
        <details class="settings-panel help-panel">
          <summary>Notificaciones y calendario</summary>
          <div class="settings-body">
            <section><button id="windows" class="wh-btn" type="button">Probar notificación</button><p id="windows-status" class="wh-muted" role="status">Requiere Kanlane abierto y permiso de notificaciones.</p></section>
            <section><button id="export" class="wh-btn" type="button">Exportar calendario (.ics)</button><p>Próximos 90 días. Si cambias el horario, sustituye la importación anterior.</p></section>
          </div>
        </details>
      </div>`;
    const href=new URL('kanbell.css?v='+MANIFEST.version,scriptUrl||location.href).href;
    let link=document.querySelector('link[href*="kanbell.css"]');
    if(!link){link=document.createElement('link');link.rel='stylesheet';document.head.append(link);}
    if(link.href!==href)link.href=href;
  }
  function status(text,error=false){$('status').textContent=text;$('status').classList.toggle('error',error);}
  function fail(e){status(e.message,true);if(wh?.isBackground) wh.ui.toast(e.message,{type:'error'}).catch(()=>{});}
  async function tone(){
    const AC=window.AudioContext||window.webkitAudioContext;
    if(!AC) throw Error('Este navegador no ofrece audio.');
    audio=audio||new AC();
    if(audio.state!=='running'){
      // No dejar una promesa pendiente si autoplay impide reanudar.
      await Promise.race([audio.resume(),new Promise((_,reject)=>setTimeout(()=>reject(Error('Audio bloqueado: requiere interacción con esta página.')),700))]);
    }
    if(audio.state!=='running') throw Error('Audio bloqueado por el navegador.');
    for(const offset of [0,.22]){
      const osc=audio.createOscillator(),gain=audio.createGain(),t=audio.currentTime+offset;
      osc.frequency.value=offset?880:660;gain.gain.setValueAtTime(0,t);gain.gain.linearRampToValueAtTime(.12,t+.02);gain.gain.exponentialRampToValueAtTime(.001,t+.18);
      osc.connect(gain);gain.connect(audio.destination);osc.start(t);osc.stop(t+.2);
    }
  }
  async function records(){
    const keys=(await store.keys()).filter(k=>k.startsWith('event.'));
    return (await Promise.all(keys.map(k=>store.get(k)))).filter(Boolean);
  }
  async function resolve(e,minutes){
    const current=await store.get(e.key);
    if(!current) return;
    await store.set(e.key,{...current,status:minutes?'snoozed':'dismissed',until:minutes?Date.now()+minutes*60000:null});
  }
  async function persistent(e,test=false){
    const v=await wh.ui.form({title:e.name,subtitle:'KanBell · '+e.time,submit:'Posponer',cancel:'Descartar',fields:[{key:'minutes',type:'select',label:'Volver a avisar en',value:'5',options:[5,10,15].map(m=>({value:String(m),label:m+' minutos'}))}]});
    if(!test) await resolve(e,v?Number(v.minutes):0);
    else if(v) await wh.ui.toast('Prueba completada.',{type:'important'});
  }
  async function systemNotification(e,test=false){
    if(!wh.has('notifications')) throw Error('Aprueba el permiso Notificaciones de KanBell en los ajustes de plugins de Kanlane.');
    if(typeof wh.ui.notify!=='function') throw Error('Actualiza Kanlane para usar las notificaciones de plugins.');
    await wh.ui.notify(test?'Prueba de recordatorio':e.name,{
      body:test?'Las notificaciones de KanBell funcionan a través de Kanlane.':`Hora: ${e.time}. Abre KanBell en Kanlane para posponer o descartar.`,
      tag:test?'kanbell-test':'kanbell-'+e.key,
    });
  }
  function notificationError(e){
    const code=e.code||e.message||'';
    if(/notifications-denied/.test(code)) return 'Permite las notificaciones de Kanlane en el navegador y vuelve a probar.';
    if(/rate-limited/.test(code)) return 'Se ha alcanzado el límite de notificaciones de Kanlane. Los avisos internos siguen disponibles.';
    if(/unsupported/.test(code)) return 'Este navegador no admite notificaciones del sistema. Los avisos internos siguen disponibles.';
    return e.message||String(e);
  }
  async function notify(e,c){
    try{await systemNotification(e);}catch(e){await wh.ui.toast(notificationError(e),{type:'important'}).catch(()=>{});}
    if(c.sound) tone().catch(()=>wh.ui.toast('Sonido bloqueado por el navegador. El aviso visual sigue activo.',{type:'important'}));
    if(c.popup==='persistent') persistent(e).catch(fail);
    else await wh.ui.toast(e.name+' · '+e.time+' · Abre KanBell para posponer o descartar.',{type:'important'});
  }
  function collect(){
    return K.validate({version:1,sound:$('sound').checked,popup:$('popup').value,showToolbarButton:$('show-toolbar').checked,url:K.safeUrl($('url').value.trim()),pausedUntil:$('pause').value,reminders:[...$('reminders').children].map(row=>({id:row.dataset.id,name:row.querySelector('.name').value.trim(),time:row.querySelector('.time').value,enabled:row.querySelector('.enabled').checked,days:[...row.querySelectorAll('.day input:checked')].map(x=>Number(x.value))}))});
  }
  function row(r){
    const el=document.createElement('div');el.className='wh-card reminder';el.dataset.id=r.id;
    el.innerHTML=`<div class="reminder-top"><input class="enabled" type="checkbox" aria-label="Activar aviso" ${r.enabled?'checked':''}><input class="wh-input name" aria-label="Nombre del aviso" maxlength="80" required value="${esc(r.name)}"><input class="wh-input time" aria-label="Hora del aviso" type="time" required value="${esc(r.time)}"><button type="button" class="wh-btn is-danger remove" aria-label="Eliminar aviso" title="Eliminar aviso"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M9 6V4h6v2M5 6l1 14h12l1-14M10 10v6m4-6v6"/></svg></button></div><div class="days">${[1,2,3,4,5,6,0].map(d=>`<label class="day"><input type="checkbox" value="${d}" ${r.days.includes(d)?'checked':''}>${days[d]}</label>`).join('')}</div>`;
    el.querySelector('.remove').onclick=()=>{el.remove();status('Cambios sin guardar.');};
    $('reminders').append(el);
  }
  function fill(){
    $('reminders').replaceChildren();config.reminders.forEach(row);
    $('sound').checked=config.sound;$('popup').value=config.popup;$('show-toolbar').checked=config.showToolbarButton!==false;$('url').value=config.url;$('pause').value=config.pausedUntil;
  }
  function syncToolbar(){
    // Serializar altas y bajas evita que un resumen pendiente vuelva a mostrar el botón.
    toolbarUpdate=toolbarUpdate.catch(()=>{}).then(async()=>{
      if(config.showToolbarButton===false){
        if(toolbarVisible!==false){await wh.ui.removeButton('open');toolbarVisible=false;lastLabel='';}
        return;
      }
      const key=JSON.stringify(toolbarDetails);
      if(toolbarVisible!==true||key!==lastLabel){
        await wh.ui.addButton({id:'open',location:'tasks.toolbar',icon:'bell',...toolbarDetails});
        toolbarVisible=true;lastLabel=key;
      }
    });
    return toolbarUpdate;
  }
  async function summary(){
    if(checking) return; checking=true;
    try{
      const now=Date.now(), all=await records(), today=K.dateKey(new Date());
      const next=[...K.occurrences(config,new Date()).filter(e=>e.at>now),...all.filter(e=>e.status==='snoozed'&&e.until>now&&config.reminders.some(r=>r.id===e.id&&r.enabled)&&(!config.pausedUntil||today>config.pausedUntil)).map(e=>({...e,at:e.until}))].sort((a,b)=>a.at-b.at)[0];
      const pending=all.filter(e=>['pending','snoozed'].includes(e.status)&&now-e.notifiedAt<86400000).sort((a,b)=>b.at-a.at);
      if(wh.isBackground){
        const hasPending=pending.some(e=>e.status==='pending');
        const time=next?new Date(next.at).toLocaleTimeString('es-ES',{hour:'2-digit',minute:'2-digit'}):'';
        toolbarDetails={label:hasPending?'Aviso':time||'KanBell',tooltip:hasPending?'KanBell: aviso pendiente':next?`KanBell: ${next.name} · ${time}`:'Abrir KanBell · Sin avisos programados'};
        await syncToolbar();
        return;
      }
      $('portal').hidden=!config.url;if(config.url) $('portal').href=K.safeUrl(config.url);
      $('next').textContent=next?new Date(next.at).toLocaleTimeString('es-ES',{hour:'2-digit',minute:'2-digit'}):'—';
      $('next-name').textContent=next?next.name:'Sin avisos programados';
      $('countdown').textContent=next?new Date(next.at).toLocaleDateString('es-ES',{weekday:'long',day:'numeric',month:'long'})+' · Dentro de '+Math.max(1,Math.ceil((next.at-now)/60000))+' min':config.pausedUntil&&today<=config.pausedUntil?'En pausa hasta '+config.pausedUntil+' inclusive.':'Añade o activa un horario.';
      // No reemplazar controles si se está usando el selector de posposición.
      if($('pending').contains(document.activeElement)) return;
      $('pending-section').hidden=!pending.length;$('pending').replaceChildren();
      for(const e of pending){
        const card=document.createElement('article');card.className='wh-card pending-card';
        card.innerHTML=`<h3>${esc(e.name)}</h3><p>${e.status==='snoozed'?'Pospuesto hasta '+new Date(e.until).toLocaleTimeString('es-ES',{hour:'2-digit',minute:'2-digit'}):'Aviso de las '+esc(e.time)}</p><div class="wh-row"><select class="wh-select" aria-label="Minutos para posponer">${[5,10,15].map(m=>`<option value="${m}">${m} minutos</option>`).join('')}</select><button class="wh-btn postpone">Posponer</button><button class="wh-btn dismiss">Descartar</button>${config.url?`<a class="wh-btn" href="${esc(K.safeUrl(config.url))}" target="_blank" rel="noopener noreferrer">Abrir fichaje</a>`:''}</div>`;
        const action=async minutes=>{try{await resolve(e,minutes);checking=false;await summary();}catch(err){fail(err);}};
        card.querySelector('.postpone').onclick=()=>action(Number(card.querySelector('select').value));
        card.querySelector('.dismiss').onclick=()=>action(0);$('pending').append(card);
      }
    } finally{checking=false;}
  }
  async function prune(){
    const threshold=new Date();threshold.setDate(threshold.getDate()-14);
    const stale=(await store.keys()).filter(k=>k.startsWith('event.')&&k.slice(6,16)<K.dateKey(threshold));
    // Mantener margen bajo el límite de 60 escrituras/minuto del anfitrión.
    for(const key of stale.slice(0,10)) await store.remove(key);
  }
  async function panel(){
    mountPanel();
    $('windows').onclick=async()=>{
      try{
        await systemNotification({name:'Prueba',time:'ahora'},true);
        $('windows-status').textContent='Notificación enviada.';
      }catch(e){$('windows-status').textContent=notificationError(e);}
    };
    $('zone').textContent=Intl.DateTimeFormat().resolvedOptions().timeZone;fill();
    $('settings').addEventListener('input',()=>status('Cambios sin guardar.'));
    $('settings').onsubmit=async ev=>{ev.preventDefault();try{const draft=collect();await store.set('config',draft);config=draft;localSaved=Date.now();status('Guardado.');await summary();}catch(e){fail(e);}};
    $('add').onclick=()=>{if($('reminders').children.length>=30) return status('Máximo 30 avisos.',true);row({id:'r-'+crypto.randomUUID(),name:'Nuevo recordatorio',time:'08:30',days:[1,2,3,4,5],enabled:true});status('Cambios sin guardar.');};
    $('pause-today').onclick=()=>{$('pause').value=K.dateKey(new Date());status('Guarda para pausar hoy.');};
    $('resume').onclick=()=>{$('pause').value='';status('Guarda para reanudar.');};
    $('test').onclick=async()=>{try{const draft=collect();if(draft.sound) await tone();if(draft.popup==='persistent') await persistent({name:'Prueba de recordatorio',time:'ahora'},true);else await wh.ui.toast('Prueba de KanBell.',{type:'important'});status('Prueba completada.');}catch(e){fail(e);}};
    $('export').onclick=()=>{try{const blob=new Blob([K.calendar(collect())],{type:'text/calendar;charset=utf-8'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='kanbell-recordatorios.ics';a.click();setTimeout(()=>URL.revokeObjectURL(url),10000);status('Calendario exportado.');}catch(e){fail(e);}};
    await summary();$('content').hidden=false;status('');setInterval(()=>summary().catch(fail),15000);
  }
  WorkhubPlugin.connect(MANIFEST).then(async client=>{
    if(document.readyState==='loading')await new Promise(resolve=>document.addEventListener('DOMContentLoaded',resolve,{once:true}));
    wh=client;store=wh.storage.user;
    config=K.validate(await store.get('config')||K.defaults());
    if(!wh.has('storage')||!wh.has('ui:extend')) throw Error('Aprueba los permisos storage y ui:extend para activar KanBell.');
    wh.on('storage',async ev=>{try{
      if(ev.scope!=='user') return;
      if(ev.key==='config'){
        config=K.validate(await store.get('config')||K.defaults());
        if(wh.isBackground) await syncToolbar();

        if(!wh.isBackground&&Date.now()-localSaved>1000) status('El horario se ha actualizado en otra instancia. Reabre el panel para cargarlo; tus cambios visibles se conservan.');
      }
      await summary();
    }catch(e){fail(e);}});
    if(wh.isBackground){
      $('app').hidden=true;
      await wh.ui.addButton({id:'open-command',location:'command',label:'Abrir KanBell',icon:'bell'});
      await wh.ui.addButton({id:'open-calendar',location:'calendar.toolbar',label:'KanBell',icon:'bell'});
      wh.on('action',ev=>{if(['open','open-command','open-calendar'].includes(ev.id))wh.ui.openPanel().catch(fail);});
      const tick=K.scheduler({storage:store,notify});
      const run=()=>tick().then(summary).catch(fail);
      await prune();await run();setInterval(run,15000);
      window.addEventListener('pageshow',run);document.addEventListener('visibilitychange',run);
    }else await panel();
  }).catch(e=>status(e.message==='not-in-workhub'?'Instala este enlace en Kanlane → Plugins → Añadir. Publica la carpeta por HTTPS (por ejemplo, GitHub Pages).':'No se pudo iniciar KanBell: '+e.message,true));
})();
