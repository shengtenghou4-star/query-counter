function topics(pool){
 if(!skills[0].attempts)return [2,...pool.filter(n=>n!==2)]
 return pool
}
function banner(){return `<div class="mast"><div><small>${"SQL   /   orders"}</small><h1>${lang==='cn'&&run()?.deck[run().idx]%6===2?"五笔订单，哪些真的付了钱？":t('subtitle')}</h1></div>${button(t('library')+' ↗','special','dark')}</div>`}
function custom(v){return v.extra||v.ask?'<pre dir="auto">'+E(v.extra||v.ask)+'</pre>':''}
function widget(r){return r?'<h3>orders</h3><div id="schema"></div>':''}
function after(){return ''}
function activate(r){
 if(!r)return
 if(innerWidth>840)$('#schema').append($('article table'));else $('#schema').parentNode.querySelector('h3').textContent=t('progress')
 if(!$('#code'))return;$('#code').setSelectionRange($('#code').value.length,$('#code').value.length)
 $('#code').insertAdjacentHTML('beforebegin','<div class="tokens" dir="ltr">'+['*','COUNT(*)','FROM','orders','WHERE','paid = 1','ORDER BY','id'].map(x=>button(x,'insert')).join('')+'</div>')
 document.querySelectorAll('.tokens button').forEach(el=>el.onclick=()=>{const a=$('#code');a.setRangeText(el.textContent+' ',a.selectionStart,a.selectionEnd,'end');a.focus()})
}
