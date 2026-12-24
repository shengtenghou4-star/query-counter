"""Optional local playtest host. Only aggregated counters are kept."""
import argparse,json,os,sqlite3,time
from contextlib import closing
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from pathlib import Path
from build import page
DB=Path(os.environ.get('QUERY_COUNTER_DATA',Path.home()/'.query-counter'))/'counters.db'
def validate(x):
    if type(x) is not dict or set(x)!={'product','version','counts'} or x['product']!='query-counter' or type(x['version']) is not int or x['version']!=1:raise ValueError
    rows=x['counts']
    if type(rows) is not list or len(rows)!=1:raise ValueError
    for row in rows:
        if type(row) is not list or len(row)!=10 or any(type(v) is not int or not 0<=v<=30000000 for v in row):raise ValueError
    if not any(map(any,rows)):raise ValueError
    return rows
def store(rows=None):
    today=int(time.time()//86400)
    DB.parent.mkdir(exist_ok=True,parents=True)
    with closing(sqlite3.connect(DB,timeout=6)) as db,db:
        db.execute('create table if not exists totals(day integer,i integer,j integer,n integer, primary key(day,i,j))')
        db.execute('delete from totals where day < ? or day > ?',(today-29,today))
        if rows:
            db.executemany('insert into totals values(?,?,?,?) on conflict(day,i,j) do update set n=n+excluded.n',
                           [(today,i,j,n) for i,row in enumerate(rows) for j,n in enumerate(row) if n])
        out=[[0]*10 for _ in range(1)]
        for i,j,n in db.execute('select i,j,sum(n) from totals group by i,j'):out[i][j]=n
        return dict(product='query-counter',version=1,counts=out,source='server')
class Handler(BaseHTTPRequestHandler):
    def log_message(self,*args):pass
    def reply(self,status,data):
        html=type(data) is bytes
        body=data if html else json.dumps(data).encode()
        self.send_response(status)
        self.send_header('Content-Type',('text/html' if html else 'application/json')+'; charset=utf-8')
        self.send_header('Content-Length',str(len(body)))
        self.send_header('Cache-Control','no-store')
        self.send_header('X-Content-Type-Options','nosniff')
        self.send_header('X-Frame-Options','DENY')
        self.send_header('Referrer-Policy','no-referrer')
        self.end_headers()
        self.wfile.write(body)
    def do_GET(self):
        if self.path in ['/','/index.html']:self.reply(200,self.server.app)
        elif self.path=='/api/status':self.reply(200,dict(product='query-counter',submit=True))
        elif self.path=='/favicon.ico':self.reply(204,b'')
        else:self.reply(404,{})
    def do_POST(self):
        if self.path!='/api/counts':return self.reply(404,{})
        host=self.headers.get('Host','')
        if not host or self.headers.get('Origin') not in ['http://'+host,'https://'+host] or self.headers.get_content_type()!='application/json':return self.reply(403,{})
        try:
            size=int(self.headers.get('Content-Length','0'))
            if not 1<=size<=4096 or 'Transfer-Encoding' in self.headers:raise ValueError
            rows=validate(json.loads(self.rfile.read(size)))
        except (ValueError,TypeError,RecursionError):return self.reply(400,{})
        store(rows)
        self.reply(200,dict(ok=True))
def create(bind='127.0.0.1',port=8812):
    server=ThreadingHTTPServer((bind,port),Handler)
    server.app=page(host=True).encode()
    store()
    return server
if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--bind',default='127.0.0.1')
    parser.add_argument('--port',type=int,default=8812)
    parser.add_argument('--export',type=Path)
    parser.add_argument('--open',action='store_true')
    cfg=parser.parse_args()
    if cfg.export:
        cfg.export.write_text(json.dumps(store()),encoding='utf8')
    else:
        with create(cfg.bind,cfg.port) as server:
            url='http://'+cfg.bind+':'+str(server.server_port)+'/'
            print(url,flush=True)
            if cfg.open:
                import webbrowser
                webbrowser.open(url)
            try:server.serve_forever()
            except KeyboardInterrupt:pass
