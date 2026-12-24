"""Build Query Counter with the Python standard library. No network or package install."""
from pathlib import Path
import gzip,base64,json
ROOT=Path(__file__).resolve().parent
def read(f):return (ROOT/f).read_text(encoding='utf8')
def pack(f):return base64.b64encode(gzip.compress((ROOT/f).read_bytes(),compresslevel=7,mtime=0)).decode()
def page(host=False):
    data={k:pack(v) for k,v in {'lesson': 'course.html', 'py': '', 'sql': 'sql.js'}.items() if v}
    data['check']=read('check.js')
    payload='const PACK='+json.dumps(data).replace('</','<\\/')+';\n'
    code='\n'.join(read(x+'.js') for x in ['lang', 'rounds', 'state', 'app', 'feature', 'controls'])
    assert '</script' not in code.lower()
    return """<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob:; script-src 'unsafe-inline' 'unsafe-eval' blob:; style-src 'unsafe-inline'; worker-src blob:; media-src blob:; frame-src 'self' blob:; connect-src """+("'self'" if host else "'none'")+"""; form-action 'none'; base-uri 'none'">
<title>Query Counter · SQL 闯关</title><meta name="description" content="Five orders. How many were paid? Write a SELECT query, preview the rows and check three datasets in your browser.">"""+('<meta name="playtest">' if host else '')+'<style>'+read('style.css')+"""</style></head>
<body><div id="top"></div><div id="warn" hidden></div><main></main><dialog></dialog><div id="toast" role="status"></div>
<script>"""+payload+code+'</script></body></html>'
if __name__=='__main__':
    content=page().encode('utf8')
    (ROOT/'index.html').write_bytes(content)
    (ROOT/'docs').mkdir(exist_ok=True)
    (ROOT/'docs/index.html').write_bytes(content)
