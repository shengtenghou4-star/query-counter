function download(name,v){
 const link=document.createElement('a');link.href=URL.createObjectURL(new Blob([JSON.stringify(v)],{type:'application/json'}));link.download='query-counter-'+name+'.json';link.click();setTimeout(()=>URL.revokeObjectURL(link.href),3000)
}
function popup(k){
 panel=k
 const sum=key=>totals(key)[0]
 dialog.innerHTML=`<div class="line"><h2>${t(k)}</h2>${button('×','close','','aria-label="'+t('close')+'"')}</div>`+(k==='stats'?
 `<p>${t('opt')}</p>${button(t(usage?'off':'on'),'toggle',usage?'':'primary',busy?'disabled':'')}
 ${usage?`<hr><b>${t("name")}</b>
 <div class="numbers">${sum('all').map((v,j)=>block(statKeys[j],v)).join('')}</div>
 <p>${t('countInfo')} ${t(server?'online':'local')}</p><div class="flex">${button(t('counts'),'counts')}${server?button(t('submit')+' · '+t('pending')+' '+totals('left').flat().reduce((a,b)=>a+b,0),'send','primary',busy||!totals('left').flat().some(Boolean)?'disabled':''):''}</div>`:''}`:
 `<p>${t('progress')+' · '+t('review')}</p><p>${t(saved?'saved':'nosave')}</p><div class="flex">${button(t('export')+' · '+t('progress'),'backup','primary')}${button(t('restore'),'restore')}${button(t('clear')+' · '+t('progress'),'wipe')}<input type="file" accept=".json" id="restore" hidden></div><hr><p>${t('deepNote')}</p><small>Query Counter · RC2</small>`)
 if(!dialog.open)dialog.showModal()
}
dialog.onclose=()=>panel=''
function replace(next){
 if(!confirm(t('confirm')+'?'))return
 skills=next;blocked=false;save();dialog.close();home()
}
document.addEventListener('change',async e=>{
 const el=e.target
 if(el.id==='lang'){
  lang=el.value;box.set('language',lang);nav()
  
  if(view==='course'){
   if(job){job.terminate();job=null;epoch++}
   let draft=$('#draft,#code,#answer')?.value,checks=[...document.querySelectorAll('#sample input')].map(x=>x.checked),shown=$('#sample')&&!$('#sample').hidden
   course()
   if(draft)$('#draft,#code,#answer').value=draft
   if(shown){$('#sample').hidden=false;$('[data-do="show"]').hidden=true;document.querySelectorAll('#sample input').forEach((x,i)=>x.checked=checks[i])}
  }
  if(view==='book'){$('.crumb b').textContent=t('name');$('[data-do="return"]').textContent='← '+t('back')}
  
 }
 
 if(el.id==='restore'&&el.files.length){
  try{const file=el.files[0];if(file.size>150000)throw Error();replace(validate(JSON.parse(await file.text())))}catch{msg(t('invalid'));if(dialog.open)dialog.querySelector('p').textContent=t('invalid')}
  el.value=''
 }
})
document.addEventListener('click',e=>{
 const b=e.target.closest('button[data-do]');if(!b||b.disabled)return
 const [action,n]=b.dataset.do.split(':'),i=+n
 switch(action){
 case 'home':home();break
 case 'settings':case 'stats':popup(action);return
 case 'close':dialog.close();return
 case 'backup':download('progress',savePacket());return
 case 'restore':$('#restore').click();return
 case 'wipe':replace(tracks.map(blank));return
 case 'toggle':toggleCounts(!usage,view==='home'?null:current);popup('stats');return
 case 'counts':download('usage',statsPacket('all'));return
 case 'send':sendStats();return
 case 'special':special();break
 case 'return':back();break
 case 'review':newRun(true);break
 case 'new':newRun(false);break
 case 'pick':mark(q.opts[i]===q.correct);break
 case 'skip':mark(false);break
 case 'judge':judge();return
 case 'preview':judge(true);return
 case 'reset':$('#code').value=q.starter;return
 case 'next':advance();break
 case 'retry':{
  const r=run();if(!r||r.feedback!==false)return
  r.feedback=null;detail='';save();course();break
 }
 case 'like':case 'improve':count(current,action);$('.votes').textContent='✓ '+t(action);return
 }
 window.scrollTo(0,0)
})
document.addEventListener('keydown',e=>{
 if(dialog.open||view!=='course'||e.repeat||e.ctrlKey||e.metaKey||e.altKey)return
 if(e.target.id==='answer'&&e.key==='Enter'){$('[data-do="judge"]').click();return}
 if(e.target.matches('textarea,input,select'))return
 if(q.kind==='pick'&&/^[123]$/.test(e.key))document.querySelectorAll('.choice')[+e.key-1]?.click()
})
count(0,"opens");home()
