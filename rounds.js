const PRODUCT='query-counter';
const tracks=[PRODUCT];
const icons=['M6 12c0-9 32-9 32 0v20c0 9-32 9-32 0z M6 12c0 9 32 9 32 0 M6 22c0 9 32 9 32 0'];
function glyph(i){return '<svg width="44" height="44" viewBox="0 0 44 44" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="3.3" stroke-linejoin="round" stroke-linecap="round" d="'+icons[i]+'"/></svg>'}
const E=v=>String(v).replace(/[&<>"']/g,k=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[k]));
const sqlBody=['id FROM orders ORDER BY id','SUM(amount) FROM orders','COUNT(*) FROM orders WHERE paid = 1','id FROM orders WHERE amount >= 20 ORDER BY id','MAX(amount) FROM orders','AVG(amount) FROM orders WHERE paid = 1'];
function rng(v){return ()=>{v=(Math.imul(v,1664525)+1013904223)>>>0;return v/4294967296}}
function shuffle(a,r=Math.random){a=[...a];for(let i=a.length-1;i>0;i--){let j=Math.floor(r()*(i+1));[a[i],a[j]]=[a[j],a[i]]}return a}
const dims=[6,6,6,6,6,12,6,10,6,6];
function generate(i,seed){
 const v=seed%dims[i],r=rng(Math.imul(seed+13,317701)),n=(b=6)=>Math.floor(r()*b)+1;
 const num=(prompt,ans,eq,extra='')=>({kind:'number',prompt,ans,eq,extra});
 if(i===1||i===2){
  const sets=Array.from({length:3},(_,h)=>{
   const rows=[[3,n(10)+20,0],[2,n(12),1],[1,20,1],[4,n(24)+h,1],[5,n(12),0]];
   return rows
  });
  return {kind:'sql',prompt:t('sq'+(v+1)),sets,v,starter:'SELECT ',solution:'SELECT '+sqlBody[v]+';'}
 }

}
function makeSet(i){const pool=shuffle(Array.from({length:dims[i]},(_,j)=>j));return topics(pool).slice(0,5).map(v=>Math.floor(Math.random()*1000000)*dims[i]+v)}
function asNumber(s){
 s=s.trim().normalize('NFKC').replace(/[٠-٩]/g,c=>c.charCodeAt(0)-1632).replace(/[٫,]/g,'.').replace('−','-').replace('٪','%')
 if(!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:\/\d+\.?\d*|%)?$/.test(s))return NaN;
 if(s.endsWith('%'))return +s.slice(0,-1)/100
 const [a,b=1]=s.split('/');return a/b
}
