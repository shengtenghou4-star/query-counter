let view='home',current=0,panel='',q=null,detail='',job=null,epoch=0,mic=null,report=null;
const main=$('main'),dialog=$('dialog');
const button=(label,action,cls='',extra='')=>`<button type="button" class="${cls}" data-do="${action}" ${extra}>${label}</button>`;
const pct=s=>s.attempts?Math.round(100*s.hits/s.attempts)+'%':'—';
const run=()=>skills[current]?.run;
const block=(k,v)=>`<div><small>${t(k)}</small><strong>${v}</strong></div>`;
const sym=(d)=>`<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="2" aria-hidden="true"><path d="${d}"/></svg>`;
function msg(v){const x=$('#toast');x.textContent=v;clearTimeout(msg.handle);msg.handle=setTimeout(()=>x.textContent='',3300)}
function nav(){
 document.documentElement.lang=codes[langs.indexOf(lang)];document.documentElement.dir=lang==='ar'?'rtl':'ltr';
 document.title=t('name')+' · '+t('subtitle')
 $('#warn').textContent=t('nosave');$('#warn').hidden=saved
 $('#top').innerHTML=`<header>${button('<span class="mark">'+glyph(0)+'</span><span>'+t('name')+'</span>','home','brand')}
 <nav>${button(sym('M4 20V12M11 20V4M18 20V8')+'<span>'+t('stats')+'</span>','stats','tool','aria-label="'+t('stats')+'" title="'+t('stats')+'"')}
 ${button(sym('M3 6h9m4 0h5M3 17h5m4 0h9M12 3v6h4V3zM8 14v6h4v-6z'),'settings','tool','aria-label="'+t('settings')+'" title="'+t('settings')+'"')}
 <select aria-label="${t('lang')}" id="lang" dir="ltr">${langs.map((k,i)=>`<option value="${k}" ${k===lang?'selected':''}>${names[i]}</option>`).join('')}</select></nav></header>`
}
function home(){
 cleanup();report=null;nav()
 if(!run())newRun(false);else course()
}
function cleanup(){
 ++epoch;
 if(job){job.terminate();job=null}
 if($('iframe'))$('iframe').remove()
 detail=''
}
function newRun(review){
 const s=skills[current]
 if(review&&!s.review.length)return
 if(s.run&&(s.run.idx||s.run.feedback!==null)&&!confirm(t('restart')+'?'))return
 cleanup();if(review)count(current,'replays')
 s.run={review,deck:review?s.review.slice(0,5):makeSet(2),idx:0,hits:0,feedback:null}
 report=null;save();course()
}
const explanation=q=>q.kind==='number'?q.eq+' = '+Number(q.ans.toFixed(6)):q.kind==='pick'?q.correct+'\n'+q.why:q.sample||q.solution;
function exercise(r){
 const answered=r.feedback!==null
 let html=`<div class="line"><b>${t(r.review?'review':'practice')} </b><b dir="ltr">${r.idx+1} / ${r.deck.length}</b></div><progress max="${r.deck.length}" value="${r.idx+Number(answered)}"></progress><h2>${E(q.prompt)}</h2>`
 html+=custom(q,answered)
 if(q.kind==='sql')html+=`<table dir="ltr"><caption>orders · paid = 1 ✓</caption><tr><th>id</th><th>amount</th><th>paid</th></tr>${q.sets[0].map(row=>'<tr>'+row.map(x=>'<td>'+x+'</td>').join('')+'</tr>').join('')}</table>`
 if(answered)return html+`<div class="feedback ${r.feedback?'yes':''}" role="status"><h3>${r.feedback?'✓ '+t('right'):'↻ '+t('retryHint')}</h3>${detail?'<p dir="auto">'+E(detail)+'</p>':''}<small>${t('answer')}</small><pre>${E(explanation(q))}</pre></div>${after(q)}
 <div class="flex">${button(t(r.idx+1===r.deck.length?'finish':'next')+' →','next','primary')}${!r.feedback?button(t('retry'),'retry'):''}</div>`
 return html+`<textarea id="code" spellcheck="false" dir="ltr" aria-label="${q.kind}">${q.starter}</textarea><div class="flex">${button(t('tryCode'),'judge','primary')}${button(t('preview'),'preview')}${button(t('clearCode'),'reset')}${button(t('giveup'),'skip','link')}</div><pre id='output' hidden></pre>`
}
function course(){
 view='course';nav();const i=current,s=skills[i],r=run()
 if(r)q=generate(2,r.deck[r.idx])
 main.innerHTML=`${banner()}
 <div class="layout"><article>${r?exercise(r):`<h2>${t('result')}</h2><div class="score">${report.hits} / ${report.deck.length}</div><p>${t('review')} · ${s.review.length}</p>${button(t('replay'),'new','primary')}${usage?'<div class="flex votes">'+button('♡ '+t('like'),'like')+button('↻ '+t('improve'),'improve')+'</div>':''}`}
 ${r&&r.feedback===null&&!q.sets?button(t('giveup'),'skip','link'):''}</article>
 <aside>${widget(r)}
 <div class="numbers">${block('today',s.last===day()?s.daily:0)+block('accuracy',pct(s))+block('streak',s.streak)+block('rounds',s.rounds)}</div>
 ${button(t('review')+' · '+s.review.length,'review','wide',!s.review.length?'disabled':'')}
 ${r?.review?button(t('round'),'new','wide'):''}
 <h4>${t('history')}</h4>${s.history.map(([d,h,n])=>'<p class="line"><span>'+new Date(d*86400000).toISOString().slice(0,10)+'</span><b>'+h+'/'+n+'</b></p>').join('')||'<small>'+t('empty')+'</small>'}
 <hr><p>${t("deepNote")}</p></aside></div>`
 activate(r)
}
function mark(ok,info=''){
 const s=skills[current],r=run()
 if(!r||r.feedback!==null)return
 if(job){job.terminate();job=null;epoch++}
 const seed=r.deck[r.idx];r.feedback=ok;detail=info;s.attempts++;count(current,'attempts')
 s.daily=(s.last===day()?s.daily:0)+1;s.last=day()
 s.review=s.review.filter(x=>x!==seed)
 if(ok){r.hits++;s.hits++;s.streak++;count(current,'hits')}
 else{s.review.push(seed);s.review=s.review.slice(-60);s.streak=0}
 save();course()
}
function advance(){
 let s=skills[current],r=run()
 if(!r||r.feedback===null)return
 if(++r.idx===r.deck.length){
  s.rounds++;count(current,'sessions');s.history.unshift([day(),r.hits,r.deck.length]);s.history=s.history.slice(0,8)
  report=r;s.run=null
 }else r.feedback=null
 detail='';save();course()
}
async function unpack(key){
 const buf=Uint8Array.from(atob(key),c=>c.charCodeAt(0))
 return new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).text()
}
async function judge(preview=false){
 if(job)return
 if(q.kind==='number'){
  const a=asNumber($('#answer').value)
  if(!Number.isFinite(a)){msg(t('answers'));$('#answer').focus();return}
  mark(Math.abs(a-q.ans)<=.0005);return
 }
 const id=++epoch,code=$('#code').value,b=$('[data-do="judge"]')
 b.disabled=true;b.textContent='…'
 try{
  const source=await unpack(PACK[q.kind])
  if(id!==epoch)return
  const url=URL.createObjectURL(new Blob([source,'\n',PACK.check],{type:'text/javascript'}))
  const w=job=new Worker(url);URL.revokeObjectURL(url)
  const result=await new Promise((res,rej)=>{
   let timer=setTimeout(()=>rej(Error('⏱ 5s')),5000)
   w.onmessage=e=>{clearTimeout(timer);res(e.data)}
   w.onerror=()=>{clearTimeout(timer);rej(Error('Worker'))}
   w.postMessage({q:preview?{...q,sets:[q.sets[0]]}:q,code})
  })
  if(id===epoch&&(preview||result.error)){
   $('#output').hidden=false;$('#output').textContent=result.error||t('output')+' · '+result.out
   b.disabled=false;b.textContent=t('tryCode')
  }else if(id===epoch)mark(result.ok,t('tests')+' '+result.hits+'/3 · '+t('output')+' '+result.out)
 }catch(e){if(id===epoch){msg(e.message);b.disabled=false;b.textContent=t('tryCode')}}
 finally{if(id===epoch&&job){job.terminate();job=null}}
}
async function special(){
 cleanup();const id=epoch

 view='book';count(current,'reads')
 main.innerHTML=`<div class="line crumb">${button('← '+t('back'),'return')}<b>${t('name')}</b><small>简体中文</small></div><iframe title="${t('name')}" sandbox="allow-scripts allow-same-origin allow-downloads allow-modals" allow="microphone 'none'; camera 'none'"></iframe>`
 try{
  const source=await unpack(PACK.lesson)
  if(epoch===id)$('iframe').srcdoc=source
 }catch(e){msg(e.message)}
}
function back(){cleanup();if(run()||report)course();else home()}
