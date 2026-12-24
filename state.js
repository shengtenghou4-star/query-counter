'use strict';
const $=s=>document.querySelector(s);
const codes=['zh-CN','zh-TW','en','ja','ko','es','fr','de','pt','ru','ar'],langs=Object.keys(UI);
const names=['简体中文','繁體中文','English','日本語','한국어','Español','Français','Deutsch','Português','Русский','العربية'];
const box={
 get(k){try{return JSON.parse(localStorage.getItem('query-counter.rc2.'+k))}catch{return null}},
 set(k,v){try{localStorage.setItem('query-counter.rc2.'+k,JSON.stringify(v));return true}catch{return false}},
 del(k){try{localStorage.removeItem('query-counter.rc2.'+k)}catch{}}
};
const preferred=navigator.language.toLowerCase();
let lang=box.get('language')||(/^zh/.test(preferred)?(/tw|hk|hant/.test(preferred)?'tw':'cn'):preferred.split('-')[0]);
if(!langs.includes(lang))lang='en';
function t(k,values={}){return (UI[lang][k]||UI.en[k]||k).replace(/\{(\w+)\}/g,(_,x)=>values[x]??'')}
const day=()=>Math.floor(Date.now()/86400000);
const validInt=(v,max=10000000)=>Number.isSafeInteger(v)&&v>=0&&v<=max;
const blank=()=>({rounds:0,attempts:0,hits:0,streak:0,last:0,daily:0,review:[],run:null,history:[]});
function validate(v){
 if(v?.format!=='query-counter.progress.1'||!Array.isArray(v.skills)||v.skills.length!==1)throw Error();
 let acc=[];
 for(const s of v.skills){
  let clean=blank();
  for(const k of ['rounds','attempts','hits','streak','last','daily']){
   if(!validInt(s[k]))throw Error();
   clean[k]=s[k]
  }
  if(s.hits>s.attempts||s.streak>s.hits||s.daily>s.attempts||s.rounds>s.attempts)throw Error();
  const seeds=(a,m)=>Array.isArray(a)&&a.length<=m&&a.every(x=>validInt(x,12000000));
  if(!seeds(s.review,60)||new Set(s.review).size!==s.review.length)throw Error()
  clean.review=s.review;
  if(!Array.isArray(s.history)||s.history.length>8)throw Error()
  clean.history=s.history.map(a=>{
   if(!Array.isArray(a)||a.length!==3||!validInt(a[0],100000)||!validInt(a[1],5)||!validInt(a[2],5)||a[2]===0||a[1]>a[2])throw Error()
   return a
  })
  if(s.run){
   const {deck,idx,hits,review,feedback}=s.run
   if(!seeds(deck,5)||!deck.length||!validInt(idx,deck.length-1)||!validInt(hits,idx+Number(feedback===true))||typeof review!=='boolean'||![true,false,null].includes(feedback))throw Error();
   clean.run={deck,idx,hits,review,feedback}
  }
  acc.push(clean)
 }
 return acc
}
let saved=true,skills=tracks.map(blank),blocked=false;
try{const old=box.get('progress');if(old)skills=validate(old)}catch{blocked=true}
const savePacket=()=>({format:'query-counter.progress.1',skills});
function save(){saved=!blocked&&box.set('progress',savePacket());if(!saved&&$('#warn'))$('#warn').hidden=false}
save();
const statKeys='opens attempts hits sessions replays reads minutes returns like improve'.split(' ');
const zeros=()=>Array(10).fill(0);
const emptyTable=()=>tracks.map(zeros);
const goodTable=x=>Array.isArray(x)&&x.length===1&&x.every(a=>Array.isArray(a)&&a.length===10&&a.every(i=>validInt(i,1000000)));
let usage=box.get('stats'),server=false,busy=false,active=Date.now();
function prune(){
 if(!usage||typeof usage!=='object'||Array.isArray(usage)){usage=null;return}
 for(const k in usage){
  if(!/^\d+$/.test(k)||Number(k)<day()-29||Number(k)>day()||!goodTable(usage[k]?.all)||!goodTable(usage[k]?.left))delete usage[k]
 }
}
if(usage&&(!Object.getPrototypeOf(usage)||Array.isArray(usage)||typeof usage!=='object'))usage=null;
prune();if(usage)box.set('stats',usage)
function count(i,event){
 if(!usage||i==null||i<0||i>0||!statKeys.includes(event))return
 const next=box.get('stats');
 if(!next||typeof next!=='object'||Array.isArray(next)){usage=null;return}
 usage=next;prune();
 let a=usage[day()]??={all:emptyTable(),left:emptyTable()};
 const j=statKeys.indexOf(event)
 if(event==='opens'&&a.all[i][0]===0&&Object.values(usage).some(x=>x.all[i][0]>0))countCore(i,7,a);
 countCore(i,j,a);
 if(!box.set('stats',usage))usage=null
}
function countCore(i,j,a){if(a.all[i][j]<1000000){a.all[i][j]++;a.left[i][j]++}}
function totals(k='all'){
 prune();const r=emptyTable()
 for(let d of Object.values(usage||{}))d[k].forEach((a,i)=>a.forEach((n,j)=>r[i][j]+=n))
 return r
}
const statsPacket=k=>({product:'query-counter',version:1,counts:totals(k)});
function toggleCounts(on,i){
 if(!on){usage=null;box.del('stats');return}
 if(box.set('stats',{})){usage={};if(i!=null)count(i,'opens')}
 else msg(t('nosave'))
}
addEventListener('storage',e=>{if(e.key==='query-counter.rc2.stats'||e.key===null){usage=box.get('stats');prune();if(panel==='stats')popup('stats')}})
for(const key of ['pointerdown','keydown','scroll','touchstart'])addEventListener(key,()=>active=Date.now(),{passive:true})
setInterval(()=>{if(!document.hidden&&Date.now()-active<60000&&['course','book','tuner'].includes(view))count(current,'minutes')},60000)
if(location.protocol.startsWith('http')&&document.querySelector('meta[name="playtest"]'))fetch('/api/status',{credentials:'omit',redirect:'error'}).then(r=>r.json()).then(a=>{server=a.product==='query-counter'&&a.submit;if(panel==='stats')popup('stats')}).catch(()=>{})
async function sendStats(){
 if(busy||!server||!usage)return;
 const body=statsPacket('left'),snap=JSON.parse(JSON.stringify(usage))
 if(!body.counts.flat().some(Boolean))return
 busy=true;popup('stats')
 let ok=false;
 try{
  const res=await fetch('/api/counts',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),credentials:'omit',redirect:'error',signal:AbortSignal.timeout(10000)})
  if(!res.ok||!(await res.json()).ok)throw Error()
  const fresh=box.get('stats');
  if(fresh&&usage){
   usage=fresh;prune()
   for(let k in snap)if(usage[k])snap[k].left.forEach((a,i)=>a.forEach((v,j)=>usage[k].left[i][j]=Math.max(0,usage[k].left[i][j]-v)))
   box.set('stats',usage)
  }
  ok=true
 }catch{}finally{busy=false;if(panel==='stats')popup('stats');msg(t(ok?'sent':'fail'))}
}
