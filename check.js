function judgeTask(req){
 const {q,code}=req;
 function query(rows){
  const db=new SQL.Database([{name:'orders',cols:['id','amount','paid'].map(name=>({name,type:'INTEGER'})),rows}])
  function read(s){let v=db.clone().run(s).results.filter(x=>x.kind==='rows').pop();return v?.rows}
  if(!/^\s*select\s/i.test(code)||code.trim().replace(/;$/,'').includes(';'))throw Error('SELECT …')
  const a=read(code),b=read(q.solution)
  return {ok:JSON.stringify(a)===JSON.stringify(b),out:JSON.stringify(a||[]).slice(0,180)}
 }
 const results=q.sets.map(query)
 return {ok:results.every(x=>x.ok),hits:results.filter(x=>x.ok).length,out:results[0].out}
}
self.onmessage=e=>{try{postMessage(judgeTask(e.data))}catch(err){postMessage({ok:false,error:String(err.message||err).slice(0,200)})}}
