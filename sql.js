const SQL = (() => {
'use strict';

class SqlError extends Error {
  constructor(msg, o = {}) { super(msg); this.isSql = true; this.pos = o.pos ?? null; this.hint = o.hint || ''; this.kind = o.kind || 'error'; }
}
const err = (msg, o) => { throw new SqlError(msg, o); };

const GAME_TODAY = '2024-05-01', GAME_NOW = '2024-05-01 10:00:00';

/* ---------------- 预处理：中文标点 ---------------- */
const FW = { '，': ',', '（': '(', '）': ')', '；': ';', '＝': '=', '＞': '>', '＜': '<', '＊': '*', '．': '.', '　': ' ', '！': '!', '＋': '+', '－': '-', '／': '/' };
function normalizeSrc(src, warns) {
  let out = '', q = null, cq = false; const hit = new Set();
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) {
      if (cq && (c === '’' || c === '‘' || c === '”' || c === '“' || c === "'")) { out += "'"; q = null; cq = false; continue; }
      if (c === q) { if (q === "'" && src[i + 1] === "'") { out += "''"; i++; continue; } q = null; }
      out += c; continue;
    }
    if (c === '-' && src[i + 1] === '-') { const j = src.indexOf('\n', i); const e = j < 0 ? src.length : j; out += src.slice(i, e); i = e - 1; continue; }
    if (c === '/' && src[i + 1] === '*') { const j = src.indexOf('*/', i + 2); const e = j < 0 ? src.length : j + 2; out += src.slice(i, e); i = e - 1; continue; }
    if (c === "'" || c === '"' || c === '`') { q = c; out += c; continue; }
    if (c === '‘' || c === '’' || c === '“' || c === '”') { hit.add(c); q = "'"; cq = true; out += "'"; continue; }
    if (FW[c]) { hit.add(c); out += FW[c]; continue; }
    out += c;
  }
  if (hit.size) warns.push(`已把中文标点 ${[...hit].join(' ')} 当成英文标点处理——SQL 里要用英文标点哦`);
  return out;
}

/* ---------------- 词法 ---------------- */
function tokenize(src) {
  const toks = []; let i = 0; const n = src.length;
  const idStart = c => /[A-Za-z_\u0080-￿]/.test(c), idChar = c => /[A-Za-z0-9_$\u0080-￿]/.test(c);
  while (i < n) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '-' && src[i + 1] === '-') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; continue; }
    const s = i;
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] || ''))) {
      const m = /^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/.exec(src.slice(i)); i += m[0].length;
      toks.push({ t: 'num', v: Number(m[0]), p: s, e: i }); continue;
    }
    if (c === "'") {
      let v = ''; i++;
      for (;;) {
        if (i >= n) err("字符串没有闭合：少了结尾的单引号 '", { pos: s, hint: "字符串要用一对单引号包起来，例如 'Beijing'" });
        if (src[i] === "'") { if (src[i + 1] === "'") { v += "'"; i += 2; continue; } i++; break; }
        v += src[i++];
      }
      toks.push({ t: 'str', v, p: s, e: i }); continue;
    }
    if (c === '"' || c === '`') {
      let v = ''; i++;
      while (i < n && src[i] !== c) v += src[i++];
      if (i >= n) err(`${c} 没有闭合`, { pos: s }); i++;
      toks.push({ t: 'qid', v, q: c, p: s, e: i }); continue;
    }
    if (idStart(c)) { while (i < n && idChar(src[i])) i++; const w = src.slice(s, i); toks.push({ t: 'id', v: w, u: w.toUpperCase(), p: s, e: i }); continue; }
    const two = src.substr(i, 2);
    if (['<=', '>=', '<>', '!=', '==', '||', '::'].includes(two)) { toks.push({ t: 'op', v: two, p: s, e: i + 2 }); i += 2; continue; }
    if ('=<>+-*/%(),.;'.includes(c)) { toks.push({ t: 'op', v: c, p: s, e: i + 1 }); i++; continue; }
    err(`看不懂的字符「${c}」`, { pos: s, hint: c === '[' || c === ']' ? '方括号不是 SQL 语法，列名直接写就行' : '' });
  }
  toks.push({ t: 'eof', p: n, e: n });
  return toks;
}

/* ---------------- 语法 ---------------- */
const RESERVED = new Set('SELECT FROM WHERE GROUP BY HAVING ORDER LIMIT OFFSET AS AND OR NOT IN IS NULL LIKE ILIKE BETWEEN CASE WHEN THEN ELSE END JOIN INNER LEFT RIGHT FULL OUTER CROSS NATURAL ON USING UNION INTERSECT EXCEPT MINUS DISTINCT WITH ASC DESC EXISTS OVER PARTITION ALL VALUES SET INTO WINDOW FETCH'.split(' '));
const CLAUSE = new Set(['FROM', 'WHERE', 'GROUP', 'HAVING', 'ORDER', 'LIMIT', 'JOIN', 'LEFT', 'RIGHT', 'INNER', 'ON', 'SELECT', 'OFFSET']);
const WIN_ONLY = new Set(['ROW_NUMBER', 'RANK', 'DENSE_RANK', 'NTILE', 'LAG', 'LEAD', 'FIRST_VALUE', 'LAST_VALUE', 'NTH_VALUE', 'PERCENT_RANK', 'CUME_DIST']);
const AGG = new Set(['COUNT', 'SUM', 'AVG', 'MIN', 'MAX', 'TOTAL', 'GROUP_CONCAT', 'STRING_AGG', 'LISTAGG', 'STDDEV', 'STDDEV_SAMP', 'STDDEV_POP', 'VARIANCE', 'VAR_SAMP', 'VAR_POP', 'PERCENTILE_CONT', 'PERCENTILE_DISC', 'MEDIAN', 'BOOL_OR', 'BOOL_AND', 'ANY_VALUE']);
const DATE_UNITS = new Set(['day', 'days', 'month', 'months', 'year', 'years', 'week', 'weeks', 'hour', 'hours', 'minute', 'minutes', 'second', 'seconds', 'quarter', 'quarters']);
const UNIT_FUNCS = new Set(['DATEDIFF', 'DATEADD', 'DATE_PART', 'TIMESTAMPDIFF', 'TIMESTAMPADD', 'DATETRUNC']);
const normUnit = u => { u = String(u).toLowerCase(); return u.endsWith('s') ? u.slice(0, -1) : u; };
const isAggNode = x => x.type === 'func' && !x.over && AGG.has(x.name) && !((x.name === 'MAX' || x.name === 'MIN') && x.args.length > 1);

class Parser {
  constructor(src, toks) { this.src = src; this.toks = toks; this.i = 0; }
  peek(k = 0) { return this.toks[Math.min(this.i + k, this.toks.length - 1)]; }
  next() { return this.toks[this.i++]; }
  prevEnd() { return this.toks[this.i - 1].e; }
  isKw(w, k = 0) { const t = this.peek(k); return t.t === 'id' && t.u === w; }
  acceptKw(w) { if (this.isKw(w)) { this.i++; return true; } return false; }
  expectKw(w, hint) { if (!this.acceptKw(w)) this.fail(`这里应该是 ${w}`, hint); }
  isOp(o, k = 0) { const t = this.peek(k); return t.t === 'op' && t.v === o; }
  acceptOp(o) { if (this.isOp(o)) { this.i++; return true; } return false; }
  expectOp(o, hint) { if (!this.acceptOp(o)) this.fail(`这里应该是「${o}」`, hint); }
  fail(msg, hint) {
    const t = this.peek();
    const near = t.t === 'eof' ? '语句末尾' : `「${this.src.slice(t.p, t.e)}」`;
    err(`语法错误：在 ${near} 附近，${msg}`, { pos: t.p, hint: hint || this.guess() });
  }
  guess() {
    const t = this.peek(), pv = this.toks[this.i - 1];
    if (pv && pv.t === 'op' && pv.v === ',' && t.t === 'id' && CLAUSE.has(t.u)) return `「${t.v}」前面多了一个逗号：最后一列后面不要加逗号`;
    if (t.t === 'eof') { let d = 0; for (const k of this.toks) { if (k.t === 'op' && k.v === '(') d++; if (k.t === 'op' && k.v === ')') d--; } if (d > 0) return '括号没有配对：少了右括号 )'; return '语句好像没写完'; }
    if (pv && (pv.t === 'id' || pv.t === 'num' || pv.t === 'str' || (pv.t === 'op' && pv.v === ')')) && (t.t === 'id' || t.t === 'str' || t.t === 'num')) return '两个东西之间是不是少了逗号、运算符或者 AND？';
    return '';
  }
  ident(what) { const t = this.peek(); if (t.t === 'qid' || (t.t === 'id' && !RESERVED.has(t.u))) { this.next(); return t.v; } this.fail(`这里应该写${what}`); }

  parseScript() {
    const st = [];
    for (;;) {
      while (this.acceptOp(';')) {}
      if (this.peek().t === 'eof') break;
      st.push(this.parseStatement());
      const t = this.peek();
      if (t.t !== 'eof' && !this.isOp(';')) {
        if (t.t === 'id' && CLAUSE.has(t.u)) this.fail(`「${t.v}」的位置不对`, '子句顺序是固定的：SELECT → FROM → JOIN … ON → WHERE → GROUP BY → HAVING → ORDER BY → LIMIT');
        if (t.t === 'op' && t.v === ')') this.fail('多了一个右括号 )');
        this.fail('这里多出来了一些东西', '两条语句之间要用分号 ; 隔开；也检查一下是不是少了逗号或 AND');
      }
    }
    if (!st.length) err('还没有写 SQL 呢', { hint: '先写一句 SELECT ... FROM ... 试试' });
    return st;
  }
  parseStatement() {
    const t = this.peek();
    if (t.t === 'id') switch (t.u) {
      case 'SELECT': case 'WITH': return this.parseSelect();
      case 'INSERT': return this.parseInsert();
      case 'UPDATE': return this.parseUpdate();
      case 'DELETE': return this.parseDelete();
      case 'CREATE': return this.parseCreate();
      case 'DROP': return this.parseDrop();
      case 'TRUNCATE': this.next(); this.acceptKw('TABLE'); return { type: 'truncate', table: this.ident('表名').toLowerCase() };
      case 'ALTER': return this.parseAlter();
    }
    if (this.isOp('(')) return this.parseSelect();
    if (t.t === 'id' && (t.u === 'FROM' || t.u === 'WHERE')) this.fail('查询要以 SELECT 开头', '写法：SELECT 列 FROM 表 WHERE 条件');
    this.fail('语句应该以 SELECT / WITH / INSERT / UPDATE / DELETE / CREATE 开头');
  }
  parseSelect() {
    const sp = this.peek().p;
    const withs = []; let recursive = false;
    if (this.acceptKw('WITH')) {
      recursive = this.acceptKw('RECURSIVE');
      do {
        const name = this.ident('临时表（CTE）的名字');
        let cols = null;
        if (this.acceptOp('(')) { cols = []; do cols.push(this.ident('列名')); while (this.acceptOp(',')); this.expectOp(')'); }
        this.expectKw('AS', 'CTE 的写法：WITH 名字 AS (SELECT ...)');
        this.expectOp('(', 'CTE 的写法：WITH 名字 AS (SELECT ...)');
        const q = this.parseSelect();
        this.expectOp(')', 'CTE 的括号没有闭合');
        withs.push({ name, cols, q });
      } while (this.acceptOp(','));
      if (!this.isKw('SELECT') && !this.isOp('(')) this.fail('WITH 定义完之后要接 SELECT', this.isKw('WITH') ? '多个 CTE 只写一次 WITH，用逗号隔开：WITH a AS (...), b AS (...) SELECT ...' : '');
    }
    const body = this.parseCompound();
    let orderBy = null, limit = null, offset = null;
    if (this.isKw('ORDER')) { this.next(); this.expectKw('BY', 'ORDER 后面要跟 BY'); orderBy = this.parseOrderList(); }
    if (this.acceptKw('LIMIT')) {
      limit = this.parseExpr();
      if (this.acceptOp(',')) { offset = limit; limit = this.parseExpr(); }
      else if (this.acceptKw('OFFSET')) offset = this.parseExpr();
    } else if (this.acceptKw('OFFSET')) { offset = this.parseExpr(); if (!this.acceptKw('ROWS')) this.acceptKw('ROW'); }
    if (this.acceptKw('FETCH')) { if (!this.acceptKw('FIRST')) this.expectKw('NEXT'); limit = this.parseExpr(); if (!this.acceptKw('ROWS')) this.acceptKw('ROW'); this.expectKw('ONLY'); }
    if (this.isKw('ORDER') && limit) this.fail('ORDER BY 要写在 LIMIT 前面', '正确顺序：… ORDER BY 排序列 LIMIT 数量');
    return { type: 'select', withs, recursive, body, orderBy, limit, offset, p: sp };
  }
  parseCompound() {
    let left = this.parseSimple();
    for (;;) {
      let op = null;
      if (this.acceptKw('UNION')) op = this.acceptKw('ALL') ? 'UNION ALL' : (this.acceptKw('DISTINCT'), 'UNION');
      else if (this.acceptKw('INTERSECT')) { this.acceptKw('DISTINCT'); op = 'INTERSECT'; }
      else if (this.acceptKw('EXCEPT') || this.acceptKw('MINUS')) { this.acceptKw('DISTINCT'); op = 'EXCEPT'; }
      else break;
      left = { type: 'compound', op, left, right: this.parseSimple() };
    }
    return left;
  }
  parseSimple() {
    if (this.isOp('(')) { this.next(); const q = this.parseSelect(); this.expectOp(')'); return { type: 'paren', q }; }
    return this.parseCore();
  }
  parseCore() {
    const sp = this.peek().p;
    this.expectKw('SELECT');
    let distinct = false, top = null;
    if (this.acceptKw('DISTINCT')) distinct = true; else this.acceptKw('ALL');
    if (this.isKw('TOP') && this.peek(1).t === 'num') { this.next(); top = { type: 'lit', v: this.next().v }; }
    const columns = [];
    do columns.push(this.parseResultCol()); while (this.acceptOp(','));
    let from = null, where = null, groupBy = [], having = null;
    if (this.acceptKw('FROM')) from = this.parseFrom();
    if (this.acceptKw('WHERE')) where = this.parseExpr();
    if (this.isKw('GROUP')) { this.next(); this.expectKw('BY', 'GROUP 后面要跟 BY'); groupBy = this.parseExprList(); }
    if (this.acceptKw('HAVING')) having = this.parseExpr();
    if (this.isKw('WHERE')) this.fail('WHERE 的位置不对', 'WHERE 要写在 GROUP BY 前面；分组之后的筛选用 HAVING');
    return { type: 'core', distinct, columns, from, where, groupBy, having, top, p: sp };
  }
  parseResultCol() {
    const t = this.peek();
    if (this.isOp('*')) { this.next(); return { star: true }; }
    if ((t.t === 'id' || t.t === 'qid') && this.isOp('.', 1) && this.isOp('*', 2)) { this.i += 3; return { star: true, table: t.v.toLowerCase() }; }
    if (t.t === 'id' && (t.u === 'FROM' || t.u === 'WHERE')) this.fail(this.toks[this.i - 1] && this.toks[this.i - 1].v === ',' ? 'FROM 前面多了一个逗号' : 'SELECT 后面要先写列名（或 *）');
    const p = t.p;
    const expr = this.parseExpr();
    const e = this.prevEnd();
    let alias = null, bare = false;
    if (this.acceptKw('AS')) alias = this.aliasName();
    else { const a = this.peek(); if ((a.t === 'id' && !RESERVED.has(a.u)) || a.t === 'qid' || a.t === 'str') { alias = this.aliasName(); bare = true; } }
    return { expr, alias, bare, text: this.src.slice(p, e).replace(/\s+/g, ' ').trim() };
  }
  aliasName() { const t = this.peek(); if (t.t === 'id' || t.t === 'qid' || t.t === 'str') { if (t.t === 'id' && RESERVED.has(t.u)) this.fail(`「${t.v}」是关键字，不能直接当别名`, '换个名字，或者用双引号包起来'); this.next(); return t.v; } this.fail('AS 后面要写别名'); }
  parseFrom() {
    let left = this.parseTableRef();
    for (;;) {
      if (this.acceptOp(',')) { left = { type: 'join', kind: 'CROSS', left, right: this.parseTableRef(), comma: true }; continue; }
      let kind = null;
      if (this.acceptKw('JOIN')) kind = 'INNER';
      else if (this.isKw('INNER')) { this.next(); this.expectKw('JOIN'); kind = 'INNER'; }
      else if (this.isKw('LEFT') || this.isKw('RIGHT') || this.isKw('FULL')) { const k = this.next().u; this.acceptKw('OUTER'); if (!this.acceptKw('JOIN')) this.fail(`${k} 后面要跟 JOIN`, `写成 ${k} JOIN 表 ON 条件`); kind = k; }
      else if (this.isKw('CROSS')) { this.next(); this.expectKw('JOIN'); kind = 'CROSS'; }
      else if (this.isKw('NATURAL')) this.fail('暂不支持 NATURAL JOIN', '请用 JOIN ... ON 写清楚连接条件');
      else break;
      const right = this.parseTableRef();
      let on = null, using = null;
      if (kind !== 'CROSS') {
        if (this.acceptKw('ON')) on = this.parseExpr();
        else if (this.acceptKw('USING')) { this.expectOp('('); using = []; do using.push(this.ident('列名').toLowerCase()); while (this.acceptOp(',')); this.expectOp(')'); }
        else this.fail(`${kind === 'INNER' ? '' : kind + ' '}JOIN 后面要写 ON 连接条件`, '例如：JOIN users u ON o.user_id = u.user_id');
      }
      left = { type: 'join', kind, left, right, on, using };
    }
    return left;
  }
  parseTableRef() {
    const t = this.peek();
    if (this.isOp('(')) {
      if (this.isKw('SELECT', 1) || this.isKw('WITH', 1) || this.isOp('(', 1)) {
        this.next(); const q = this.parseSelect(); this.expectOp(')', '子查询的括号没有闭合');
        const alias = this.optAlias();
        if (!alias) this.fail('FROM 里的子查询需要起个别名', '在右括号后面加上别名，例如：(SELECT ...) AS t（MySQL 报错原文：Every derived table must have its own alias）');
        return { type: 'sub', q, alias: alias.toLowerCase(), p: t.p };
      }
      this.next(); const f = this.parseFrom(); this.expectOp(')'); return f;
    }
    if (t.t !== 'id' && t.t !== 'qid') this.fail('这里应该写表名');
    if (t.t === 'id' && RESERVED.has(t.u)) this.fail(`「${t.v}」是关键字，这里应该写表名`);
    this.next();
    let name = t.v;
    if (this.isOp('.') && (this.peek(1).t === 'id' || this.peek(1).t === 'qid')) { this.next(); name = this.next().v; }
    const alias = this.optAlias();
    return { type: 'table', name: name.toLowerCase(), dn: name, alias: alias ? alias.toLowerCase() : null, p: t.p, e: t.e };
  }
  optAlias() {
    if (this.acceptKw('AS')) return this.ident('别名');
    const t = this.peek();
    if ((t.t === 'id' && !RESERVED.has(t.u)) || t.t === 'qid') { this.next(); return t.v; }
    return null;
  }
  parseExprList() { const a = []; do a.push(this.parseExpr()); while (this.acceptOp(',')); return a; }
  parseOrderList() {
    const a = [];
    do {
      const expr = this.parseExpr(); let desc = false, nulls = null;
      if (this.acceptKw('DESC')) desc = true; else this.acceptKw('ASC');
      if (this.acceptKw('NULLS')) { if (this.acceptKw('FIRST')) nulls = 'FIRST'; else { this.expectKw('LAST'); nulls = 'LAST'; } }
      a.push({ expr, desc, nulls });
    } while (this.acceptOp(','));
    return a;
  }
  parseExpr() { return this.parseOr(); }
  parseOr() { let l = this.parseAnd(); while (this.acceptKw('OR')) l = { type: 'bin', op: 'OR', l, r: this.parseAnd() }; return l; }
  parseAnd() { let l = this.parseNot(); while (this.acceptKw('AND')) l = { type: 'bin', op: 'AND', l, r: this.parseNot() }; return l; }
  parseNot() { if (this.acceptKw('NOT')) return { type: 'not', x: this.parseNot() }; return this.parseCmp(); }
  parseCmp() {
    let l = this.parseAdd();
    for (;;) {
      const t = this.peek();
      if (t.t === 'op' && ['=', '==', '!=', '<>', '<', '<=', '>', '>='].includes(t.v)) {
        this.next();
        if (this.isKw('ANY') || this.isKw('ALL') || this.isKw('SOME')) this.fail('暂不支持 ANY / ALL 子查询', '可以改写成 IN、MAX/MIN 子查询或 EXISTS');
        l = { type: 'cmp', op: t.v === '==' ? '=' : t.v === '!=' ? '<>' : t.v, l, r: this.parseAdd() }; continue;
      }
      if (this.isKw('IS')) {
        this.next(); const not = this.acceptKw('NOT');
        if (this.acceptKw('NULL')) { l = { type: 'isnull', x: l, not }; continue; }
        if (this.acceptKw('DISTINCT')) { this.expectKw('FROM'); l = { type: 'isdist', l, r: this.parseAdd(), eq: not }; continue; }
        l = { type: 'isdist', l, r: this.parseAdd(), eq: !not }; continue;
      }
      let not = false;
      if (this.isKw('NOT') && (this.isKw('IN', 1) || this.isKw('LIKE', 1) || this.isKw('ILIKE', 1) || this.isKw('BETWEEN', 1))) { this.next(); not = true; }
      if (this.acceptKw('IN')) {
        this.expectOp('(', 'IN 后面要跟括号：IN (1, 2, 3) 或 IN (SELECT ...)');
        if (this.isKw('SELECT') || this.isKw('WITH')) { const q = this.parseSelect(); this.expectOp(')'); l = { type: 'insub', x: l, q, not }; }
        else { const list = this.parseExprList(); this.expectOp(')', 'IN 列表的括号没闭合'); l = { type: 'inlist', x: l, list, not }; }
        continue;
      }
      if (this.acceptKw('BETWEEN')) { const lo = this.parseAdd(); this.expectKw('AND', 'BETWEEN 的写法：BETWEEN 小值 AND 大值'); l = { type: 'between', x: l, lo, hi: this.parseAdd(), not }; continue; }
      if (this.isKw('LIKE') || this.isKw('ILIKE')) { this.next(); const pat = this.parseAdd(); let esc = null; if (this.acceptKw('ESCAPE')) esc = this.parseAdd(); l = { type: 'like', x: l, pat, esc, not }; continue; }
      if (not) this.fail('NOT 后面应该是 IN / LIKE / BETWEEN');
      break;
    }
    return l;
  }
  parseAdd() { let l = this.parseMul(); while (this.isOp('+') || this.isOp('-')) { const op = this.next().v; l = { type: 'arith', op, l, r: this.parseMul() }; } return l; }
  parseMul() {
    let l = this.parseConcat();
    for (;;) {
      if (this.isOp('*') || this.isOp('/') || this.isOp('%')) { const op = this.next().v; l = { type: 'arith', op, l, r: this.parseConcat() }; }
      else if (this.isKw('DIV')) { this.next(); l = { type: 'arith', op: 'DIV', l, r: this.parseConcat() }; }
      else if (this.isKw('MOD')) { this.next(); l = { type: 'arith', op: '%', l, r: this.parseConcat() }; }
      else break;
    }
    return l;
  }
  parseConcat() { let l = this.parseUnary(); while (this.acceptOp('||')) l = { type: 'concat', l, r: this.parseUnary() }; return l; }
  parseUnary() { if (this.acceptOp('-')) return { type: 'neg', x: this.parseUnary() }; if (this.acceptOp('+')) return this.parseUnary(); return this.parsePostfix(); }
  parsePostfix() { let x = this.parsePrimary(); while (this.acceptOp('::')) x = { type: 'cast', x, to: this.parseTypeName() }; return x; }
  parseTypeName() {
    const t = this.peek(); if (t.t !== 'id') this.fail('这里应该写类型，例如 INTEGER / DECIMAL / TEXT / DATE');
    this.next(); let ty = t.u, scale = null;
    if ((ty === 'DOUBLE' && this.isKw('PRECISION')) || ((ty === 'SIGNED' || ty === 'UNSIGNED') && (this.isKw('INTEGER') || this.isKw('INT')))) this.next();
    if (this.acceptOp('(')) { const a = []; do { const n = this.next(); a.push(n.v); } while (this.acceptOp(',')); this.expectOp(')'); if (a.length > 1) scale = Number(a[1]); }
    return { ty, scale };
  }
  parsePrimary() {
    const t = this.peek(), p = t.p;
    if (t.t === 'num' || t.t === 'str') { this.next(); return { type: 'lit', v: t.v, p }; }
    if (t.t === 'op' && t.v === '(') {
      this.next();
      if (this.isKw('SELECT') || this.isKw('WITH')) { const q = this.parseSelect(); this.expectOp(')', '子查询的括号没有闭合'); return { type: 'subq', q, p }; }
      const x = this.parseExpr();
      if (this.isOp(',')) this.fail('暂不支持 (a, b) 这种多值写法');
      this.expectOp(')', '括号没有配对：少了 )');
      return x;
    }
    if (t.t === 'qid') { this.next(); return this.colRef(t, p); }
    if (t.t === 'id') {
      const u = t.u;
      if (u === 'NULL') { this.next(); return { type: 'lit', v: null, p }; }
      if (u === 'TRUE' || u === 'FALSE') { this.next(); return { type: 'lit', v: u === 'TRUE' ? 1 : 0, p }; }
      if (u === 'CASE') return this.parseCase();
      if (u === 'CAST' && this.isOp('(', 1)) { this.i += 2; const x = this.parseExpr(); this.expectKw('AS', 'CAST 的写法：CAST(值 AS 类型)'); const to = this.parseTypeName(); this.expectOp(')'); return { type: 'cast', x, to, p }; }
      if (u === 'EXISTS') { this.next(); this.expectOp('(', 'EXISTS 后面要跟 (SELECT ...)'); const q = this.parseSelect(); this.expectOp(')'); return { type: 'exists', q, p }; }
      if (u === 'INTERVAL') { this.next(); return this.parseInterval(p); }
      if ((u === 'DATE' || u === 'TIMESTAMP') && this.peek(1).t === 'str') { this.next(); return { type: 'lit', v: this.next().v, p }; }
      if (u === 'EXTRACT' && this.isOp('(', 1)) {
        this.i += 2; const part = this.next(); if (part.t !== 'id' && part.t !== 'str') this.fail('EXTRACT 的写法：EXTRACT(YEAR FROM 日期)');
        this.expectKw('FROM', 'EXTRACT 的写法：EXTRACT(MONTH FROM 日期)'); const x = this.parseExpr(); this.expectOp(')');
        return { type: 'func', name: 'EXTRACT', args: [{ type: 'lit', v: String(part.v).toUpperCase() }, x], p };
      }
      if (u === 'POSITION' && this.isOp('(', 1)) { this.i += 2; const a = this.parseAdd(); this.expectKw('IN'); const b = this.parseAdd(); this.expectOp(')'); return { type: 'func', name: 'INSTR', args: [b, a], p }; }
      if (['CURRENT_DATE', 'CURRENT_TIMESTAMP', 'CURRENT_TIME', 'LOCALTIMESTAMP', 'SYSDATE'].includes(u) && !this.isOp('(', 1)) { this.next(); return { type: 'func', name: u, args: [], p }; }
      if (this.isOp('(', 1) && !RESERVED.has(u)) return this.parseFunc();
      if (this.isOp('(', 1) && (u === 'LEFT' || u === 'RIGHT')) return this.parseFunc();
      if (RESERVED.has(u)) {
        const hint = u === 'FROM' ? '是不是 SELECT 最后一列后面多了逗号，或者还没写列名？' : (u === 'AND' || u === 'OR') ? `${u} 前后都要有完整的条件` : '';
        this.fail(`这里需要一个值或列名，但出现了关键字 ${u}`, hint);
      }
      this.next();
      return this.colRef(t, p);
    }
    if (t.t === 'op' && t.v === '*') this.fail('这里不能单独用 *', 'COUNT(*) 可以用；SELECT * 要单独写在列的位置');
    if (t.t === 'eof') this.fail('语句不完整，后面还缺东西');
    this.fail('这里需要一个值或列名');
  }
  colRef(t, p) {
    if (this.isOp('.')) {
      this.next(); const c = this.peek();
      if (c.t === 'id' || c.t === 'qid') { this.next(); return { type: 'col', table: t.v.toLowerCase(), name: c.v.toLowerCase(), dn: c.v, p, e: c.e }; }
      if (this.isOp('*')) this.fail('「表.*」只能写在 SELECT 列的位置');
      this.fail('点号后面应该写列名');
    }
    return { type: 'col', table: null, name: t.v.toLowerCase(), dn: t.v, quoted: t.t === 'qid' ? t.q : null, p, e: t.e };
  }
  parseFunc() {
    const t = this.next(), p = t.p, name = t.u === 'SUBSTRING' || t.u === 'MID' ? 'SUBSTR' : t.u;
    this.expectOp('(');
    const node = { type: 'func', name, dname: t.v, args: [], distinct: false, star: false, p };
    if (!this.acceptOp(')')) {
      if (this.isOp('*')) { this.next(); node.star = true; this.expectOp(')', `${t.v}(*) 的括号没有闭合`); }
      else {
        if (this.acceptKw('DISTINCT')) node.distinct = true; else this.acceptKw('ALL');
        if (name === 'SUBSTR') {
          node.args.push(this.parseExpr());
          if (this.acceptKw('FROM')) { node.args.push(this.parseExpr()); if (this.acceptKw('FOR')) node.args.push(this.parseExpr()); }
          else while (this.acceptOp(',')) node.args.push(this.parseExpr());
        } else node.args = this.parseExprList();
        if (this.isKw('ORDER')) { this.next(); this.expectKw('BY'); node.aggOrder = this.parseOrderList(); }
        if (this.acceptKw('SEPARATOR')) node.sep = this.parseExpr();
        this.expectOp(')', `${t.v}(...) 的括号没有闭合`);
      }
    }
    if (UNIT_FUNCS.has(name) && node.args[0] && node.args[0].type === 'col' && !node.args[0].table && DATE_UNITS.has(node.args[0].name)) node.args[0] = { type: 'lit', v: node.args[0].name };
    if (this.isKw('WITHIN')) { this.next(); this.expectKw('GROUP'); this.expectOp('('); this.expectKw('ORDER'); this.expectKw('BY'); node.within = this.parseOrderList(); this.expectOp(')'); }
    if (this.isKw('FILTER') && this.isOp('(', 1)) { this.i += 2; this.expectKw('WHERE'); node.filter = this.parseExpr(); this.expectOp(')'); }
    if (this.acceptKw('OVER')) {
      if (!this.isOp('(')) this.fail('OVER 后面要跟括号：OVER (PARTITION BY ... ORDER BY ...)');
      node.over = this.parseWindow();
    } else if (WIN_ONLY.has(name)) this.fail(`${t.v}() 是窗口函数，后面必须跟 OVER (...)`, `例如：${t.v}() OVER (ORDER BY salary DESC)`);
    node.e = this.prevEnd();
    return node;
  }
  parseWindow() {
    this.expectOp('(');
    const spec = { partitionBy: [], orderBy: [], frame: null };
    if (this.isKw('PARTITION')) { this.next(); this.expectKw('BY', 'PARTITION 后面要跟 BY'); spec.partitionBy = this.parseExprList(); }
    if (this.isKw('ORDER')) { this.next(); this.expectKw('BY', 'ORDER 后面要跟 BY'); spec.orderBy = this.parseOrderList(); }
    if (this.isKw('ROWS') || this.isKw('RANGE') || this.isKw('GROUPS')) {
      const type = this.next().u;
      if (type === 'GROUPS') this.fail('暂不支持 GROUPS 窗口框，请用 ROWS');
      let start, end;
      if (this.acceptKw('BETWEEN')) { start = this.parseBound(); this.expectKw('AND'); end = this.parseBound(); }
      else { start = this.parseBound(); end = { k: 'CURRENT' }; }
      spec.frame = { type, start, end };
    }
    if (this.isKw('PARTITION')) this.fail('PARTITION BY 要写在 ORDER BY 前面');
    this.expectOp(')', 'OVER (...) 的括号没有闭合');
    return spec;
  }
  parseBound() {
    if (this.acceptKw('UNBOUNDED')) { if (this.acceptKw('PRECEDING')) return { k: 'UP' }; this.expectKw('FOLLOWING'); return { k: 'UF' }; }
    if (this.acceptKw('CURRENT')) { this.expectKw('ROW', 'CURRENT 后面要跟 ROW'); return { k: 'CURRENT' }; }
    const n = this.parseAdd();
    if (this.acceptKw('PRECEDING')) return { k: 'P', n };
    this.expectKw('FOLLOWING', '窗口范围的写法：n PRECEDING / CURRENT ROW / n FOLLOWING / UNBOUNDED PRECEDING');
    return { k: 'F', n };
  }
  parseCase() {
    const p = this.next().p; let base = null;
    if (!this.isKw('WHEN')) base = this.parseExpr();
    const whens = [];
    while (this.acceptKw('WHEN')) { const w = this.parseExpr(); this.expectKw('THEN', 'CASE 里每个 WHEN 后面都要跟 THEN'); whens.push({ w, th: this.parseExpr() }); }
    if (!whens.length) this.fail('CASE 后面至少要有一个 WHEN … THEN …');
    let els = null; if (this.acceptKw('ELSE')) els = this.parseExpr();
    this.expectKw('END', 'CASE 要用 END 结尾');
    return { type: 'case', base, whens, els, p };
  }
  parseInterval(p) {
    let n, unit = null; const t = this.peek();
    if (t.t === 'str') {
      this.next(); const m = /^\s*(-?\d+(?:\.\d+)?)\s*([a-zA-Z]+)?\s*$/.exec(t.v);
      if (!m) this.fail("INTERVAL 的写法：INTERVAL '1 day' 或 INTERVAL 1 DAY");
      n = { type: 'lit', v: Number(m[1]) }; unit = m[2] || null;
    } else n = this.parseUnary();
    if (!unit) { const u = this.peek(); if (u.t === 'id' && DATE_UNITS.has(u.v.toLowerCase())) { this.next(); unit = u.v; } }
    if (!unit) this.fail('INTERVAL 后面要写单位：DAY / MONTH / YEAR …');
    if (!DATE_UNITS.has(unit.toLowerCase())) this.fail(`不认识的时间单位 ${unit}`);
    return { type: 'interval', n, unit: normUnit(unit), p };
  }
  skipParens() { this.expectOp('('); let d = 1; while (d > 0) { const t = this.next(); if (t.t === 'eof') this.fail('括号没有闭合'); if (t.t === 'op' && t.v === '(') d++; if (t.t === 'op' && t.v === ')') d--; } }
  parseInsert() {
    this.next(); this.expectKw('INTO', 'INSERT 后面要跟 INTO');
    const table = this.ident('表名').toLowerCase(); let cols = null;
    if (this.isOp('(') && !this.isKw('SELECT', 1)) { this.next(); cols = []; do cols.push(this.ident('列名').toLowerCase()); while (this.acceptOp(',')); this.expectOp(')'); }
    if (this.acceptKw('VALUES') || this.acceptKw('VALUE')) {
      const rows = [];
      do { this.expectOp('(', 'VALUES 后面要跟括号：VALUES (1, \'a\')'); rows.push(this.parseExprList()); this.expectOp(')'); } while (this.acceptOp(','));
      return { type: 'insert', table, cols, rows };
    }
    if (this.isKw('SELECT') || this.isKw('WITH')) return { type: 'insert', table, cols, q: this.parseSelect() };
    this.fail('INSERT INTO 表 (列) 后面要跟 VALUES (...) 或 SELECT ...');
  }
  parseUpdate() {
    this.next(); const table = this.ident('表名').toLowerCase(); const alias = this.optAlias();
    this.expectKw('SET', 'UPDATE 的写法：UPDATE 表 SET 列 = 值 WHERE 条件');
    const sets = [];
    do { let col = this.ident('列名').toLowerCase(); if (this.acceptOp('.')) col = this.ident('列名').toLowerCase(); this.expectOp('=', 'SET 的写法：列 = 新值'); sets.push({ col, x: this.parseExpr() }); } while (this.acceptOp(','));
    let where = null; if (this.acceptKw('WHERE')) where = this.parseExpr();
    return { type: 'update', table, alias: alias && alias.toLowerCase(), sets, where };
  }
  parseDelete() { this.next(); this.expectKw('FROM', 'DELETE 后面要跟 FROM'); const table = this.ident('表名').toLowerCase(); const alias = this.optAlias(); let where = null; if (this.acceptKw('WHERE')) where = this.parseExpr(); return { type: 'delete', table, alias: alias && alias.toLowerCase(), where }; }
  parseCreate() {
    this.next();
    if (this.acceptKw('OR')) this.expectKw('REPLACE');
    if (this.acceptKw('UNIQUE')) this.expectKw('INDEX');
    else if (!this.acceptKw('INDEX')) {
      if (this.acceptKw('VIEW')) { const name = this.ident('视图名'); this.expectKw('AS'); return { type: 'createview', name: name.toLowerCase(), dn: name, q: this.parseSelect() }; }
      if (!this.acceptKw('TEMPORARY')) this.acceptKw('TEMP');
      this.expectKw('TABLE', 'CREATE 后面跟 TABLE / VIEW / INDEX');
      let ifNot = false; if (this.isKw('IF')) { this.next(); this.expectKw('NOT'); this.expectKw('EXISTS'); ifNot = true; }
      const name = this.ident('表名');
      if (this.acceptKw('AS')) return { type: 'create', name: name.toLowerCase(), dn: name, q: this.parseSelect(), ifNot };
      this.expectOp('(', '建表写法：CREATE TABLE 表名 (列名 类型, ...)');
      const cols = [], pk = [];
      do {
        if (this.isKw('PRIMARY')) { this.next(); this.expectKw('KEY'); this.expectOp('('); do pk.push(this.ident('列名').toLowerCase()); while (this.acceptOp(',')); this.expectOp(')'); continue; }
        if (this.isKw('FOREIGN')) { this.next(); this.expectKw('KEY'); this.skipParens(); this.expectKw('REFERENCES'); this.ident('表名'); if (this.isOp('(')) this.skipParens(); continue; }
        if (this.isKw('CONSTRAINT') || this.isKw('UNIQUE') || this.isKw('CHECK') || this.isKw('INDEX') || this.isKw('KEY')) { while (!this.isOp(',') && !this.isOp(')') && this.peek().t !== 'eof') { if (this.isOp('(')) this.skipParens(); else this.next(); } continue; }
        const cn = this.ident('列名');
        let type = { ty: 'TEXT' };
        const nx = this.peek();
        if (nx.t === 'id' && !['PRIMARY', 'NOT', 'NULL', 'UNIQUE', 'DEFAULT', 'REFERENCES', 'CHECK', 'AUTO_INCREMENT', 'AUTOINCREMENT'].includes(nx.u)) type = this.parseTypeName();
        const col = { name: cn.toLowerCase(), dn: cn, type: affinity(type.ty), notNull: false, pk: false, unique: false, def: null };
        for (;;) {
          if (this.isKw('PRIMARY')) { this.next(); this.expectKw('KEY'); col.pk = true; col.notNull = true; }
          else if (this.isKw('NOT')) { this.next(); this.expectKw('NULL'); col.notNull = true; }
          else if (this.acceptKw('NULL')) {}
          else if (this.acceptKw('UNIQUE')) col.unique = true;
          else if (this.acceptKw('DEFAULT')) col.def = this.parseUnary();
          else if (this.acceptKw('AUTO_INCREMENT') || this.acceptKw('AUTOINCREMENT')) col.auto = true;
          else if (this.acceptKw('REFERENCES')) { this.ident('表名'); if (this.isOp('(')) this.skipParens(); }
          else if (this.isKw('CHECK')) { this.next(); this.skipParens(); }
          else break;
        }
        cols.push(col);
      } while (this.acceptOp(','));
      this.expectOp(')', '建表语句的括号没有闭合');
      pk.forEach(k => { const c = cols.find(c => c.name === k); if (c) { c.pk = true; c.notNull = true; } });
      return { type: 'create', name: name.toLowerCase(), dn: name, cols, ifNot };
    }
    const iname = this.ident('索引名'); this.expectKw('ON'); const tb = this.ident('表名'); this.skipParens();
    return { type: 'createindex', name: iname, table: tb.toLowerCase() };
  }
  parseDrop() {
    this.next(); let kind = 'TABLE';
    if (this.acceptKw('VIEW')) kind = 'VIEW'; else if (this.acceptKw('INDEX')) kind = 'INDEX'; else this.expectKw('TABLE', 'DROP 后面跟 TABLE / VIEW / INDEX');
    let ifEx = false; if (this.isKw('IF')) { this.next(); this.expectKw('EXISTS'); ifEx = true; }
    const name = this.ident('名字'); if (kind === 'INDEX' && this.acceptKw('ON')) this.ident('表名');
    return { type: 'drop', kind, name: name.toLowerCase(), dn: name, ifEx };
  }
  parseAlter() {
    this.next(); this.expectKw('TABLE'); const table = this.ident('表名').toLowerCase();
    if (this.acceptKw('ADD')) { this.acceptKw('COLUMN'); const cn = this.ident('列名'); let ty = { ty: 'TEXT' }; if (this.peek().t === 'id') ty = this.parseTypeName(); return { type: 'alter', table, op: 'add', col: { name: cn.toLowerCase(), dn: cn, type: affinity(ty.ty) } }; }
    if (this.acceptKw('DROP')) { this.acceptKw('COLUMN'); return { type: 'alter', table, op: 'dropcol', name: this.ident('列名').toLowerCase() }; }
    if (this.acceptKw('RENAME')) { this.expectKw('TO'); const nn = this.ident('新表名'); return { type: 'alter', table, op: 'rename', to: nn }; }
    this.fail('ALTER TABLE 支持：ADD COLUMN / DROP COLUMN / RENAME TO');
  }
}
function affinity(ty) { ty = String(ty).toUpperCase(); if (/INT|SERIAL/.test(ty)) return 'INTEGER'; if (/REAL|FLOA|DOUB|DEC|NUM|MONEY/.test(ty)) return 'REAL'; return 'TEXT'; }

/* ---------------- 值的工具 ---------------- */
const NUMRE = /^\s*[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?\s*$/;
const numericStr = v => typeof v === 'string' && NUMRE.test(v);
function toNum(v) { if (v === null || v === undefined) return null; if (typeof v === 'number') return v; if (typeof v === 'object') return null; const m = /^\s*[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/.exec(String(v)); return m ? Number(m[0]) : 0; }
function cmpVals(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return a < b ? -1 : a > b ? 1 : 0;
  if (typeof a === 'number' && numericStr(b)) { b = Number(b); return a < b ? -1 : a > b ? 1 : 0; }
  if (typeof b === 'number' && numericStr(a)) { a = Number(a); return a < b ? -1 : a > b ? 1 : 0; }
  if (typeof a === 'number') return -1;
  if (typeof b === 'number') return 1;
  a = String(a); b = String(b); return a < b ? -1 : a > b ? 1 : 0;
}
const truthy = v => v !== null && v !== undefined && typeof v !== 'object' && toNum(v) !== 0;
const tri = v => v === null || v === undefined ? null : (toNum(v) !== 0 ? 1 : 0);
const keyOf = vals => vals.map(v => v === null || v === undefined ? '\u0000' : typeof v === 'number' ? 'n' + v : 's' + v).join('\u0001');
function cmpOrder(ka, kb, items) {
  for (let i = 0; i < items.length; i++) {
    const it = items[i], a = ka[i], b = kb[i];
    const an = a === null || a === undefined, bn = b === null || b === undefined;
    if (an || bn) { if (an && bn) continue; const nf = it.nulls ? it.nulls === 'FIRST' : !it.desc; return an ? (nf ? -1 : 1) : (nf ? 1 : -1); }
    let c = cmpVals(a, b); if (it.desc) c = -c;
    if (c) return c;
  }
  return 0;
}
function fmtText(v) { if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(Math.round(v * 1e10) / 1e10); return String(v); }
function fmt(v) { if (v === null || v === undefined) return 'NULL'; if (typeof v === 'number') { if (Number.isInteger(v)) return String(v); const r = Math.round(v * 1e4) / 1e4; return String(r); } return String(v); }

/* ---------------- 日期 ---------------- */
const pad = (n, w = 2) => String(n).padStart(w, '0');
function parseDate(v) {
  if (v === null || v === undefined || typeof v === 'number' || typeof v === 'object') return null;
  const s = String(v).trim();
  if (s.toLowerCase() === 'now') return parseDate(GAME_NOW);
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(s);
  if (!m) return null;
  const r = { y: +m[1], m: +m[2], d: +m[3], H: +(m[4] || 0), M: +(m[5] || 0), S: +(m[6] || 0), t: !!m[4] };
  if (r.m < 1 || r.m > 12 || r.d < 1 || r.d > 31) return null;
  return r;
}
const isDateStr = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}( \d{2}:\d{2}(:\d{2})?)?$/.test(v);
const toMs = p => Date.UTC(p.y, p.m - 1, p.d, p.H, p.M, p.S);
function fromMs(ms, withTime) { const d = new Date(ms); const s = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; return withTime ? `${s} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}` : s; }
function dayNum(v) { const p = parseDate(v); return p ? Math.round(Date.UTC(p.y, p.m - 1, p.d) / 86400000) : null; }
function addInterval(v, n, unit) {
  const p = parseDate(v); if (!p || n === null) return null;
  const ms = toMs(p);
  const sec = { day: 86400, week: 604800, hour: 3600, minute: 60, second: 1 }[unit];
  if (sec) return fromMs(ms + n * sec * 1000, p.t || unit === 'hour' || unit === 'minute' || unit === 'second');
  const months = unit === 'year' ? n * 12 : unit === 'quarter' ? n * 3 : n;
  let y = p.y, mo = p.m - 1 + months; y += Math.floor(mo / 12); mo = ((mo % 12) + 12) % 12;
  const dim = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
  return fromMs(Date.UTC(y, mo, Math.min(p.d, dim), p.H, p.M, p.S), p.t);
}
function sqliteDate(args, withTime) {
  const p = parseDate(args[0]); if (!p) return null;
  let cur = toMs(p), t = p.t;
  for (let i = 1; i < args.length; i++) {
    if (args[i] === null) return null;
    const s = String(args[i]).trim().toLowerCase(); let m;
    if ((m = /^([+-]?\d+(?:\.\d+)?)\s+(days?|months?|years?|hours?|minutes?|seconds?)$/.exec(s))) { const u = normUnit(m[2]); cur = toMs(parseDate(addInterval(fromMs(cur, true), Number(m[1]), u))); if (/hour|minute|second/.test(u)) t = true; }
    else if (s === 'start of month') { const d = new Date(cur); cur = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1); }
    else if (s === 'start of year') { const d = new Date(cur); cur = Date.UTC(d.getUTCFullYear(), 0, 1); }
    else if (s === 'start of day') { const d = new Date(cur); cur = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()); }
    else if ((m = /^weekday ([0-6])$/.exec(s))) { const want = +m[1]; let d = new Date(cur); while (d.getUTCDay() !== want) { cur += 86400000; d = new Date(cur); } }
    else return null;
  }
  return fromMs(cur, withTime);
}
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
function dparts(v) { const p = parseDate(v); if (!p) return null; const d = new Date(toMs(p)); const jan1 = Date.UTC(p.y, 0, 1); return { ...p, w: d.getUTCDay(), yd: Math.round((Date.UTC(p.y, p.m - 1, p.d) - jan1) / 86400000) }; }
function isoWeek(p) { const d = new Date(Date.UTC(p.y, p.m - 1, p.d)); const day = (d.getUTCDay() + 6) % 7; d.setUTCDate(d.getUTCDate() - day + 3); const fy = d.getUTCFullYear(); const ft = new Date(Date.UTC(fy, 0, 4)); return 1 + Math.round(((d - ft) / 86400000 - 3 + ((ft.getUTCDay() + 6) % 7)) / 7); }
function strftime(fmtS, v) {
  const q = dparts(v); if (!q || fmtS === null) return null;
  return String(fmtS).replace(/%([a-zA-Z%])/g, (_, c) => {
    switch (c) {
      case 'Y': return pad(q.y, 4); case 'm': return pad(q.m); case 'd': return pad(q.d); case 'H': return pad(q.H); case 'M': return pad(q.M); case 'S': return pad(q.S);
      case 'j': return pad(q.yd + 1, 3); case 'w': return String(q.w); case 'W': return pad(Math.floor((q.yd + 7 - ((q.w + 6) % 7)) / 7));
      case 's': return String(Math.floor(toMs(q) / 1000)); case 'f': return pad(q.S) + '.000'; case '%': return '%';
      default: return '%' + c;
    }
  });
}
function dateFormat(v, f) {
  const q = dparts(v); if (!q || f === null) return null;
  return String(f).replace(/%([a-zA-Z%])/g, (_, c) => {
    switch (c) {
      case 'Y': return pad(q.y, 4); case 'y': return pad(q.y % 100); case 'm': return pad(q.m); case 'c': return String(q.m); case 'd': return pad(q.d); case 'e': return String(q.d);
      case 'H': return pad(q.H); case 'k': return String(q.H); case 'h': case 'I': return pad(((q.H + 11) % 12) + 1); case 'i': return pad(q.M); case 's': case 'S': return pad(q.S);
      case 'M': return MONTHS[q.m - 1]; case 'b': return MONTHS[q.m - 1].slice(0, 3); case 'W': return DAYS[q.w]; case 'a': return DAYS[q.w].slice(0, 3);
      case 'j': return pad(q.yd + 1, 3); case 'w': return String(q.w); case 'p': return q.H < 12 ? 'AM' : 'PM';
      case 'u': case 'v': return pad(isoWeek(q)); case 'U': return pad(Math.floor((q.yd + 7 - q.w) / 7)); case '%': return '%';
      default: return c;
    }
  });
}
function toChar(v, f) {
  if (typeof v === 'number') return fmtText(v);
  const q = dparts(v); if (!q || f === null) return null;
  return String(f).replace(/YYYY|YY|MM|DDD|DD|HH24|HH12|HH|MI|SS|Month|MONTH|Mon|MON|Day|DAY|Dy|DY|Q|IW|WW|D/g, k => {
    switch (k) {
      case 'YYYY': return pad(q.y, 4); case 'YY': return pad(q.y % 100); case 'MM': return pad(q.m); case 'DD': return pad(q.d); case 'DDD': return pad(q.yd + 1, 3);
      case 'HH24': return pad(q.H); case 'HH12': case 'HH': return pad(((q.H + 11) % 12) + 1); case 'MI': return pad(q.M); case 'SS': return pad(q.S);
      case 'Month': return MONTHS[q.m - 1].padEnd(9); case 'MONTH': return MONTHS[q.m - 1].toUpperCase().padEnd(9); case 'Mon': return MONTHS[q.m - 1].slice(0, 3); case 'MON': return MONTHS[q.m - 1].slice(0, 3).toUpperCase();
      case 'Day': return DAYS[q.w].padEnd(9); case 'DAY': return DAYS[q.w].toUpperCase().padEnd(9); case 'Dy': return DAYS[q.w].slice(0, 3); case 'DY': return DAYS[q.w].slice(0, 3).toUpperCase();
      case 'Q': return String(Math.ceil(q.m / 3)); case 'IW': return pad(isoWeek(q)); case 'WW': return pad(Math.floor(q.yd / 7) + 1); case 'D': return String(q.w + 1);
    }
  });
}
function dateTrunc(unit, v) {
  const q = dparts(v); if (!q) return null; unit = normUnit(unit);
  switch (unit) {
    case 'year': return `${pad(q.y, 4)}-01-01`;
    case 'quarter': return `${pad(q.y, 4)}-${pad((Math.ceil(q.m / 3) - 1) * 3 + 1)}-01`;
    case 'month': return `${pad(q.y, 4)}-${pad(q.m)}-01`;
    case 'week': return fromMs(Date.UTC(q.y, q.m - 1, q.d) - ((q.w + 6) % 7) * 86400000, false);
    case 'day': return fromMs(Date.UTC(q.y, q.m - 1, q.d), false);
    case 'hour': return fromMs(Date.UTC(q.y, q.m - 1, q.d, q.H), true);
    default: err(`DATE_TRUNC 不认识的单位 ${unit}`);
  }
}
function extract(part, v) {
  const q = dparts(v); if (!q) return null;
  switch (String(part).toUpperCase()) {
    case 'YEAR': return q.y; case 'MONTH': return q.m; case 'DAY': return q.d; case 'HOUR': return q.H; case 'MINUTE': return q.M; case 'SECOND': return q.S;
    case 'DOW': return q.w; case 'ISODOW': return q.w === 0 ? 7 : q.w; case 'DOY': return q.yd + 1; case 'WEEK': return isoWeek(q); case 'QUARTER': return Math.ceil(q.m / 3);
    case 'EPOCH': return Math.floor(toMs(q) / 1000);
    default: err(`EXTRACT 不认识的部分 ${part}`);
  }
}
function diffUnit(unit, a, b) { // b - a
  unit = normUnit(unit); const p = parseDate(a), q = parseDate(b); if (!p || !q) return null;
  if (unit === 'day') return dayNum(b) - dayNum(a);
  if (unit === 'week') return Math.trunc((dayNum(b) - dayNum(a)) / 7);
  if (unit === 'month') { let m = (q.y - p.y) * 12 + (q.m - p.m); if (q.d < p.d && m > 0) m--; else if (q.d > p.d && m < 0) m++; return m; }
  if (unit === 'quarter') return Math.trunc(diffUnit('month', a, b) / 3);
  if (unit === 'year') return Math.trunc(diffUnit('month', a, b) / 12);
  const s = (toMs(q) - toMs(p)) / 1000;
  if (unit === 'hour') return Math.trunc(s / 3600); if (unit === 'minute') return Math.trunc(s / 60); if (unit === 'second') return s;
  err(`不认识的时间单位 ${unit}`);
}

/* ---------------- 字符串 ---------------- */
function substr(s, st, len) {
  const ch = [...String(s)], L = ch.length; st = Math.trunc(toNum(st));
  let from = st > 0 ? st - 1 : st < 0 ? L + st : -1, to;
  if (len === undefined || len === null) { to = L; }
  else { len = Math.trunc(toNum(len)); if (len < 0) { to = from; from = from + len; } else to = from + len; }
  from = Math.max(0, from); to = Math.min(L, to);
  return to > from ? ch.slice(from, to).join('') : '';
}
const likeCache = new Map();
function likeRe(p, esc) {
  const k = p + '\u0000' + (esc || ''); let re = likeCache.get(k); if (re) return re;
  let s = '';
  for (let i = 0; i < p.length; i++) { const c = p[i]; if (esc && c === esc && i + 1 < p.length) { s += p[++i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); continue; } s += c === '%' ? '[\\s\\S]*' : c === '_' ? '[\\s\\S]' : c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
  re = new RegExp('^' + s + '$', 'i'); likeCache.set(k, re); return re;
}
function roundHalf(x, n) { const f = Math.pow(10, n); const v = Math.abs(x) * f; const r = Math.round(v + 1e-9 * Math.max(1, v)) / f; return x < 0 ? -r : r; }

/* ---------------- 执行环境 ---------------- */
class Env {
  constructor(cols, row, outer, ctx) { this.cols = cols; this.row = row; this.outer = outer; this.ctx = ctx; this.grp = null; this.win = null; this.aliases = null; this.aliasMode = null; }
}
function warn(ctx, key, msg) { if (!ctx.warnKeys.has(key)) { ctx.warnKeys.add(key); ctx.warns.push(msg); } }
function findCol(cols, table, name) {
  let found = -1, cnt = 0; const ts = [];
  for (let i = 0; i < cols.length; i++) {
    const c = cols[i];
    if (c.n !== name) continue;
    if (table) { if (c.t !== table) continue; } else if (c.usingDup) continue;
    if (found < 0) found = i; cnt++; ts.push(c.t || c.bt || '');
  }
  if (cnt > 1) {
    if (table) err(`「${table}.${name}」出现了不止一次`, { hint: '子查询里可能有两个同名的列，给它们起不同的别名' });
    const u = [...new Set(ts.filter(Boolean))];
    err(`列「${name}」有歧义：${u.length > 1 ? u.join(' 和 ') + ' 里都有这一列' : '结果里有不止一个叫这个名字的列'}`, { hint: `写成「表别名.${name}」，比如 ${u[0] || 't'}.${name}`, kind: 'ambiguous' });
  }
  return found;
}
function findColSafe(cols, table, name) { try { return findCol(cols, table, name); } catch (e) { return -2; } }
function levenshtein(a, b) { const m = a.length, n = b.length; const d = Array.from({ length: m + 1 }, (_, i) => [i]); for (let j = 1; j <= n; j++) d[0][j] = j; for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) { d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1); } return d[m][n]; }
function closest(name, cands) { let best = null, bd = 99; for (const c of new Set(cands)) { const d = levenshtein(name.toLowerCase(), String(c).toLowerCase()); if (d < bd) { bd = d; best = c; } } const lim = name.length <= 3 ? 1 : name.length <= 6 ? 2 : 3; return best && bd <= lim && bd > 0 ? best : null; }

/* ---------------- 静态检查 ---------------- */
function visit(x, fn, inWin = false) {
  if (!x || typeof x !== 'object') return;
  if (fn(x, inWin) === false) return;
  switch (x.type) {
    case 'neg': case 'not': case 'isnull': case 'cast': visit(x.x, fn, inWin); break;
    case 'bin': case 'cmp': case 'arith': case 'concat': case 'isdist': visit(x.l, fn, inWin); visit(x.r, fn, inWin); break;
    case 'inlist': visit(x.x, fn, inWin); x.list.forEach(e => visit(e, fn, inWin)); break;
    case 'insub': visit(x.x, fn, inWin); break;
    case 'between': visit(x.x, fn, inWin); visit(x.lo, fn, inWin); visit(x.hi, fn, inWin); break;
    case 'like': visit(x.x, fn, inWin); visit(x.pat, fn, inWin); if (x.esc) visit(x.esc, fn, inWin); break;
    case 'case': if (x.base) visit(x.base, fn, inWin); x.whens.forEach(w => { visit(w.w, fn, inWin); visit(w.th, fn, inWin); }); if (x.els) visit(x.els, fn, inWin); break;
    case 'interval': visit(x.n, fn, inWin); break;
    case 'func': {
      const w = inWin || !!x.over;
      x.args.forEach(a => visit(a, fn, w)); if (x.filter) visit(x.filter, fn, w); if (x.sep) visit(x.sep, fn, w);
      (x.aggOrder || []).forEach(o => visit(o.expr, fn, w)); (x.within || []).forEach(o => visit(o.expr, fn, w));
      if (x.over) { x.over.partitionBy.forEach(e => visit(e, fn, true)); x.over.orderBy.forEach(o => visit(o.expr, fn, true)); }
      break;
    }
  }
}
function hasAgg(x) { let f = null; visit(x, n => { if (isAggNode(n)) { f = n; return false; } }); return f; }
function hasWin(x) { let f = null; visit(x, n => { if (n.type === 'func' && n.over) { f = n; return false; } }); return f; }
function checkNesting(x) {
  visit(x, n => {
    if (isAggNode(n)) {
      const inner = n.args.map(a => hasAgg(a) || hasWin(a)).find(Boolean) || (n.within || []).map(o => hasAgg(o.expr)).find(Boolean);
      if (inner) {
        if (inner.over) err(`窗口函数不能放在聚合函数 ${n.dname || n.name}(...) 里面`, { hint: '先在子查询/CTE 里把窗口函数算出来，外层再聚合' });
        err(`聚合函数不能嵌套：${n.dname || n.name}(${inner.dname || inner.name}(...))`, { hint: '先在子查询/CTE 里算出内层结果，外层再聚合；或者用窗口函数，例如 SUM(SUM(x)) OVER ()', kind: 'nested' });
      }
      return false;
    }
    if (n.type === 'func' && n.over) {
      for (const a of n.args) { const w = hasWin(a); if (w) err('窗口函数不能嵌套在另一个窗口函数里', { hint: '分成两层：先在子查询里算一个，外层再算另一个' }); }
    }
  });
}
function checkClause(x, where) {
  const a = hasAgg(x);
  if (a && where !== 'HAVING') {
    if (where === 'WHERE') err(`WHERE 里不能用聚合函数 ${a.dname || a.name}(...)`, { hint: 'WHERE 在分组之前执行，那时还算不出 COUNT/SUM/AVG。→ 对分组结果的条件写在 GROUP BY 后面的 HAVING 里；要和整体平均值比较就用子查询：WHERE x > (SELECT AVG(x) FROM ...)', kind: 'agg-where' });
    err(`${where} 里不能用聚合函数 ${a.dname || a.name}(...)`, { hint: where === 'GROUP BY' ? 'GROUP BY 后面写分组的列，聚合函数写在 SELECT 里' : '聚合函数只能写在 SELECT / HAVING / ORDER BY 里', kind: 'agg-where' });
  }
  const w = hasWin(x);
  if (w) err(`${where} 里不能直接用窗口函数 ${w.dname || w.name}() OVER (...)`, { hint: '窗口函数在 SELECT 阶段才算出来。→ 先在子查询 / CTE 里算好并起别名（如 rn），外层再写 WHERE rn = 1', kind: 'win-where' });
  if (where !== 'HAVING') checkNesting(x);
}
function collectWin(x, list) { visit(x, n => { if (n.type === 'func' && n.over) { list.push(n); return false; } }); }

/* ---------------- 签名（判断表达式是否就是 GROUP BY 里的那个） ---------------- */
function sig(x, cols) {
  if (!x || typeof x !== 'object') return JSON.stringify(x);
  if (x.type === 'col') { const i = findColSafe(cols, x.table, x.name); return i >= 0 ? '#' + i : 'c:' + (x.table || '') + '.' + x.name; }
  if (x.type === 'lit') return 'l:' + JSON.stringify(x.v);
  if (x.type === 'subq' || x.type === 'insub' || x.type === 'exists') return '?' + Math.random();
  let s = x.type + '(' + (x.op || x.name || '') + (x.not ? '!' : '') + (x.distinct ? 'D' : '') + (x.star ? '*' : '');
  for (const k of ['x', 'l', 'r', 'lo', 'hi', 'pat', 'base', 'els', 'n']) if (x[k]) s += ',' + sig(x[k], cols);
  if (x.args) s += ',[' + x.args.map(a => sig(a, cols)).join(',') + ']';
  if (x.list) s += ',[' + x.list.map(a => sig(a, cols)).join(',') + ']';
  if (x.whens) s += ',[' + x.whens.map(w => sig(w.w, cols) + '>' + sig(w.th, cols)).join(',') + ']';
  if (x.to) s += ',' + x.to.ty; if (x.unit) s += ',' + x.unit; if (x.over) s += ',OVER?' + Math.random();
  return s + ')';
}

/* ---------------- 求值 ---------------- */
function ev(x, env) {
  if (++env.ctx.steps > 3e6) err('查询太复杂了（计算量过大），检查一下是不是 JOIN 少了条件', { hint: '没有 ON 条件的 JOIN 会把两张表的每一行都配一遍' });
  if (env.grp && x.type !== 'lit') { const gi = env.grp.sigs.get(sig(x, env.cols)); if (gi !== undefined) return env.grp.keyVals[gi]; }
  switch (x.type) {
    case 'lit': return x.v;
    case 'col': return evCol(x, env);
    case 'neg': { const v = ev(x.x, env); return v === null ? null : -toNum(v); }
    case 'not': { const v = tri(ev(x.x, env)); return v === null ? null : 1 - v; }
    case 'bin': {
      const a = tri(ev(x.l, env));
      if (x.op === 'AND') { if (a === 0) return 0; const b = tri(ev(x.r, env)); if (b === 0) return 0; return a === null || b === null ? null : 1; }
      if (a === 1) return 1; const b = tri(ev(x.r, env)); if (b === 1) return 1; return a === null || b === null ? null : 0;
    }
    case 'cmp': {
      const a = ev(x.l, env), b = ev(x.r, env);
      if (a === null || b === null) { if ((x.r.type === 'lit' && x.r.v === null) || (x.l.type === 'lit' && x.l.v === null)) warn(env.ctx, 'eqnull', `「${x.op} NULL」永远不成立（结果是「不知道」），判断空值要用 IS NULL / IS NOT NULL`); return null; }
      if (typeof a === 'object' || typeof b === 'object') err('INTERVAL 只能和日期做加减');
      const c = cmpVals(a, b);
      switch (x.op) { case '=': return c === 0 ? 1 : 0; case '<>': return c !== 0 ? 1 : 0; case '<': return c < 0 ? 1 : 0; case '<=': return c <= 0 ? 1 : 0; case '>': return c > 0 ? 1 : 0; default: return c >= 0 ? 1 : 0; }
    }
    case 'isnull': { const v = ev(x.x, env); return ((v === null) !== x.not) ? 1 : 0; }
    case 'isdist': { const a = ev(x.l, env), b = ev(x.r, env); const same = (a === null && b === null) || (a !== null && b !== null && cmpVals(a, b) === 0); return same === x.eq ? 1 : 0; }
    case 'inlist': {
      const v = ev(x.x, env); if (v === null) return null;
      let hasNull = false;
      for (const it of x.list) { const w = ev(it, env); if (w === null) { hasNull = true; continue; } if (cmpVals(v, w) === 0) return x.not ? 0 : 1; }
      if (hasNull) return null; return x.not ? 1 : 0;
    }
    case 'insub': {
      const v = ev(x.x, env), r = runSub(x.q, env);
      if (r.cols.length !== 1) err(`IN (子查询) 里的子查询只能返回 1 列，现在返回了 ${r.cols.length} 列`, { hint: '把子查询改成只选一列，例如 IN (SELECT user_id FROM ...)' });
      if (v === null) return r.rows.length ? null : (x.not ? 1 : 0);
      let hasNull = false;
      for (const row of r.rows) { const w = row[0]; if (w === null) { hasNull = true; continue; } if (cmpVals(v, w) === 0) return x.not ? 0 : 1; }
      if (hasNull) { if (x.not) warn(env.ctx, 'notinnull', 'NOT IN 的子查询结果里有 NULL → 条件永远是「不知道」，一行都筛不出来！改用 NOT EXISTS，或在子查询里加 WHERE 列 IS NOT NULL'); return null; }
      return x.not ? 1 : 0;
    }
    case 'between': {
      const v = ev(x.x, env), lo = ev(x.lo, env), hi = ev(x.hi, env);
      const a = v === null || lo === null ? null : (cmpVals(v, lo) >= 0 ? 1 : 0), b = v === null || hi === null ? null : (cmpVals(v, hi) <= 0 ? 1 : 0);
      let r = a === 0 || b === 0 ? 0 : (a === null || b === null ? null : 1);
      if (x.not && r !== null) r = 1 - r; return r;
    }
    case 'like': {
      const v = ev(x.x, env), p = ev(x.pat, env); if (v === null || p === null) return null;
      const r = likeRe(String(p), x.esc ? String(ev(x.esc, env)) : null).test(fmtText(v)) ? 1 : 0; return x.not ? 1 - r : r;
    }
    case 'arith': return arith(x, env);
    case 'concat': { const a = ev(x.l, env), b = ev(x.r, env); if (a === null || b === null) return null; return fmtText(a) + fmtText(b); }
    case 'case': {
      if (x.base) { const b = ev(x.base, env); for (const w of x.whens) { const v = ev(w.w, env); if (b !== null && v !== null && cmpVals(b, v) === 0) return ev(w.th, env); } }
      else for (const w of x.whens) if (truthy(ev(w.w, env))) return ev(w.th, env);
      return x.els ? ev(x.els, env) : null;
    }
    case 'cast': return castTo(ev(x.x, env), x.to);
    case 'subq': {
      const r = runSub(x.q, env);
      if (r.cols.length !== 1) err(`这里的子查询只能返回 1 列，现在返回了 ${r.cols.length} 列`);
      if (r.rows.length > 1) err(`子查询返回了 ${r.rows.length} 行，但这里只能放一个值`, { hint: '判断「在不在里面」用 IN (子查询)；或者在子查询里用 MAX / MIN / LIMIT 1 保证只有一行（PostgreSQL / MySQL 都会报这个错）' });
      return r.rows.length ? r.rows[0][0] : null;
    }
    case 'exists': return runSub(x.q, env).rows.length ? 1 : 0;
    case 'interval': return { iv: true, n: toNum(ev(x.n, env)), unit: x.unit };
    case 'func': return evFunc(x, env);
  }
  err('内部错误：未知表达式 ' + x.type);
}
function arith(x, env) {
  const a = ev(x.l, env), b = ev(x.r, env);
  if (a === null || b === null) return null;
  if (b && b.iv) { if (x.op === '+' || x.op === '-') return addInterval(a, x.op === '+' ? b.n : -b.n, b.unit); err('INTERVAL 只能用来加减日期'); }
  if (a && a.iv) { if (x.op === '+') return addInterval(b, a.n, a.unit); err('INTERVAL 只能用来加减日期'); }
  if (x.op === '-' && isDateStr(a) && isDateStr(b)) { warn(env.ctx, 'datesub', '「日期 - 日期」是 PostgreSQL 的写法（结果是相差天数）；MySQL 要写 DATEDIFF(结束, 开始)'); return dayNum(a) - dayNum(b); }
  if ((x.op === '+' || x.op === '-') && isDateStr(a) && typeof b === 'number' && Number.isInteger(b)) { warn(env.ctx, 'dateint', '「日期 ± 整数」是 PostgreSQL 的写法；MySQL 要写 DATE_ADD(日期, INTERVAL n DAY)'); return addInterval(a, x.op === '+' ? b : -b, 'day'); }
  const p = toNum(a), q = toNum(b);
  switch (x.op) {
    case '+': return p + q; case '-': return p - q; case '*': return p * q;
    case '/': if (q === 0) { warn(env.ctx, 'div0', '出现了除以 0，结果变成 NULL（PostgreSQL 会直接报错）→ 分母写成 NULLIF(分母, 0) 更安全'); return null; } return p / q;
    case 'DIV': if (q === 0) return null; return Math.trunc(p / q);
    case '%': if (q === 0) return null; return p % q;
  }
}
function castTo(v, to) {
  if (v === null) return null;
  const ty = to.ty;
  if (/INT|SIGNED|BIGINT|SMALLINT/.test(ty)) { const n = toNum(v); return Math.trunc(n); }
  if (/REAL|FLOAT|DOUBLE|DEC|NUMERIC|NUMBER|MONEY/.test(ty)) { const n = toNum(v); return to.scale !== null && to.scale !== undefined ? roundHalf(n, to.scale) : n; }
  if (/^DATE$/.test(ty)) { const p = parseDate(v); return p ? fromMs(toMs(p), false) : null; }
  if (/TIMESTAMP|DATETIME/.test(ty)) { const p = parseDate(v); return p ? fromMs(toMs(p), true) : null; }
  if (/CHAR|TEXT|STRING|CLOB/.test(ty)) return fmtText(v);
  if (/BOOL/.test(ty)) return truthy(v) ? 1 : 0;
  err(`不认识的类型 ${ty}`);
}
function valueHint(ctx, name) {
  const low = name.toLowerCase();
  for (const t of ctx.db.tables.values()) for (const r of t.rows) for (const v of r) if (typeof v === 'string' && v.toLowerCase() === low) return v;
  return null;
}
function evCol(x, env) {
  for (let e = env; e; e = e.outer) {
    const i = findCol(e.cols, x.table, x.name);
    if (i >= 0) {
      if (e.grp) { if (!e.grp.allowed.has(i)) nonGrouped(x); return e.grp.first ? e.grp.first[i] : null; }
      return e.row[i];
    }
  }
  if (!x.table && env.aliases) {
    const a = env.aliases.get(x.name);
    if (a !== undefined) {
      if (env.aliasMode === 'where') err(`WHERE 里不能用 SELECT 里起的别名「${x.dn}」`, { hint: 'WHERE 比 SELECT 先执行，那时这个别名还不存在。→ 把原来的表达式直接写进 WHERE，或者外面套一层子查询再筛', kind: 'alias-where' });
      if (env.aliasMode === 'having') warn(env.ctx, 'havingalias', `HAVING 里用了别名「${x.dn}」：MySQL 能跑，PostgreSQL 会报错。面试更稳的写法是在 HAVING 里把聚合函数再写一遍`);
      return a(env);
    }
  }
  if (x.quoted === '"' && !x.table) { warn(env.ctx, 'dq' + x.name, `"${x.dn}" 被当成了字符串。标准 SQL 里双引号表示列名，字符串请用单引号 '${x.dn}'`); return x.dn; }
  unknownCol(x, env);
}
function nonGrouped(x) {
  const nm = x.table ? `${x.table}.${x.dn}` : x.dn;
  err(`「${nm}」既不在 GROUP BY 里，也没有被聚合函数（COUNT/SUM/AVG/MAX/MIN）包住`, { hint: `分组后每组只剩一行，但组里的 ${x.dn} 可能有好几个不同的值，数据库不知道显示哪个。→ 把它加进 GROUP BY，或者用 MAX(${nm}) 这类聚合包起来。（SQLite 会随便挑一个，MySQL 严格模式和 PostgreSQL 会直接报错）`, kind: 'nongroup' });
}
function unknownCol(x, env) {
  const names = [], tables = new Set(), base = new Map();
  for (let e = env; e; e = e.outer) for (const c of e.cols) { names.push(c.n); if (c.t) tables.add(c.t); if (c.bt && c.t && c.t !== c.bt) base.set(c.bt, c.t); }
  if (env.aliases) for (const k of env.aliases.keys()) names.push(k);
  if (x.table) {
    if (!tables.has(x.table)) {
      if (base.has(x.table)) err(`找不到「${x.table}.${x.dn}」：你已经给 ${x.table} 起了别名 ${base.get(x.table)}`, { hint: `起了别名之后就要用别名：${base.get(x.table)}.${x.dn}` });
      err(`FROM 里没有叫「${x.table}」的表或别名`, { hint: tables.size ? `现在能用的表 / 别名有：${[...tables].join(', ')}` : '' });
    }
    const cols = []; for (let e = env; e; e = e.outer) for (const c of e.cols) if (c.t === x.table) cols.push(c.dn || c.n);
    const s = closest(x.name, cols);
    err(`表「${x.table}」里没有「${x.dn}」这一列`, { hint: (s ? `是不是想写 ${x.table}.${s}？` : '') + `它有这些列：${[...new Set(cols)].join(', ')}`, kind: 'nocol' });
  }
  const val = valueHint(env.ctx, x.dn);
  if (val) err(`找不到列「${x.dn}」`, { hint: `「${x.dn}」应该是一个文字值吧？字符串要加单引号：'${val}'`, kind: 'nocol' });
  const s = closest(x.name, names);
  err(`找不到列「${x.dn}」`, { hint: s ? `是不是想写「${s}」？` : (names.length ? `能用的列有：${[...new Set(names)].slice(0, 14).join(', ')}` : '这条查询还没有 FROM 表，没有列可以用'), kind: 'nocol' });
}
function runSub(q, env) { return execSelect(q, env.ctx, env, null); }

const SCALAR = {
  NULLIF: a => a[0] === null ? null : (a[1] !== null && cmpVals(a[0], a[1]) === 0 ? null : a[0]),
  ABS: a => a[0] === null ? null : Math.abs(toNum(a[0])),
  ROUND: a => a[0] === null ? null : roundHalf(toNum(a[0]), a[1] === undefined || a[1] === null ? 0 : Math.trunc(toNum(a[1]))),
  CEIL: a => a[0] === null ? null : Math.ceil(toNum(a[0])), CEILING: a => a[0] === null ? null : Math.ceil(toNum(a[0])),
  FLOOR: a => a[0] === null ? null : Math.floor(toNum(a[0])),
  TRUNC: a => a[0] === null ? null : (a[1] ? Math.trunc(toNum(a[0]) * 10 ** toNum(a[1])) / 10 ** toNum(a[1]) : Math.trunc(toNum(a[0]))),
  TRUNCATE: a => a[0] === null ? null : Math.trunc(toNum(a[0]) * 10 ** toNum(a[1] || 0)) / 10 ** toNum(a[1] || 0),
  POWER: a => a.includes(null) ? null : Math.pow(toNum(a[0]), toNum(a[1])), POW: a => a.includes(null) ? null : Math.pow(toNum(a[0]), toNum(a[1])),
  SQRT: a => a[0] === null ? null : Math.sqrt(toNum(a[0])), EXP: a => a[0] === null ? null : Math.exp(toNum(a[0])),
  LN: a => a[0] === null ? null : Math.log(toNum(a[0])), LOG10: a => a[0] === null ? null : Math.log10(toNum(a[0])), LOG2: a => a[0] === null ? null : Math.log2(toNum(a[0])),
  LOG: a => a.includes(null) ? null : a.length > 1 ? Math.log(toNum(a[1])) / Math.log(toNum(a[0])) : Math.log10(toNum(a[0])),
  MOD: a => a.includes(null) || toNum(a[1]) === 0 ? null : toNum(a[0]) % toNum(a[1]),
  SIGN: a => a[0] === null ? null : Math.sign(toNum(a[0])), PI: () => Math.PI,
  RANDOM: () => Math.floor(Math.random() * 2 ** 31), RAND: () => Math.random(),
  GREATEST: a => { const v = a.filter(x => x !== null); return v.length ? v.reduce((m, x) => cmpVals(x, m) > 0 ? x : m) : null; },
  LEAST: a => { const v = a.filter(x => x !== null); return v.length ? v.reduce((m, x) => cmpVals(x, m) < 0 ? x : m) : null; },
  MAX: a => a.includes(null) ? null : a.reduce((m, x) => cmpVals(x, m) > 0 ? x : m), MIN: a => a.includes(null) ? null : a.reduce((m, x) => cmpVals(x, m) < 0 ? x : m),
  UPPER: a => a[0] === null ? null : fmtText(a[0]).toUpperCase(), UCASE: a => a[0] === null ? null : fmtText(a[0]).toUpperCase(),
  LOWER: a => a[0] === null ? null : fmtText(a[0]).toLowerCase(), LCASE: a => a[0] === null ? null : fmtText(a[0]).toLowerCase(),
  LENGTH: a => a[0] === null ? null : [...fmtText(a[0])].length, LEN: a => a[0] === null ? null : [...fmtText(a[0])].length,
  CHAR_LENGTH: a => a[0] === null ? null : [...fmtText(a[0])].length, CHARACTER_LENGTH: a => a[0] === null ? null : [...fmtText(a[0])].length,
  SUBSTR: a => a[0] === null || a[1] === null ? null : substr(fmtText(a[0]), a[1], a[2]),
  LEFT: a => a.includes(null) ? null : [...fmtText(a[0])].slice(0, Math.max(0, toNum(a[1]))).join(''),
  RIGHT: a => { if (a.includes(null)) return null; const c = [...fmtText(a[0])], n = Math.max(0, toNum(a[1])); return n ? c.slice(-n).join('') : ''; },
  TRIM: a => a[0] === null ? null : trimChars(fmtText(a[0]), a[1], 3), LTRIM: a => a[0] === null ? null : trimChars(fmtText(a[0]), a[1], 1), RTRIM: a => a[0] === null ? null : trimChars(fmtText(a[0]), a[1], 2),
  REPLACE: a => a.includes(null) ? null : (fmtText(a[1]) === '' ? fmtText(a[0]) : fmtText(a[0]).split(fmtText(a[1])).join(fmtText(a[2]))),
  INSTR: a => a.includes(null) ? null : fmtText(a[0]).indexOf(fmtText(a[1])) + 1,
  LOCATE: a => a.includes(null) ? null : fmtText(a[1]).indexOf(fmtText(a[0]), a[2] ? toNum(a[2]) - 1 : 0) + 1,
  STRPOS: a => a.includes(null) ? null : fmtText(a[0]).indexOf(fmtText(a[1])) + 1,
  CONCAT: a => a.filter(x => x !== null).map(fmtText).join(''),
  CONCAT_WS: a => a[0] === null ? null : a.slice(1).filter(x => x !== null).map(fmtText).join(fmtText(a[0])),
  LPAD: a => a.slice(0, 2).includes(null) ? null : padStr(fmtText(a[0]), toNum(a[1]), a[2] === undefined ? ' ' : fmtText(a[2]), true),
  RPAD: a => a.slice(0, 2).includes(null) ? null : padStr(fmtText(a[0]), toNum(a[1]), a[2] === undefined ? ' ' : fmtText(a[2]), false),
  REVERSE: a => a[0] === null ? null : [...fmtText(a[0])].reverse().join(''),
  REPEAT: a => a.includes(null) ? null : fmtText(a[0]).repeat(Math.max(0, toNum(a[1]))),
  SPLIT_PART: a => a.includes(null) ? null : (fmtText(a[0]).split(fmtText(a[1]))[toNum(a[2]) - 1] ?? ''),
  INITCAP: a => a[0] === null ? null : fmtText(a[0]).toLowerCase().replace(/(^|[^a-z0-9])([a-z])/g, (m, p, c) => p + c.toUpperCase()),
  TYPEOF: a => a[0] === null ? 'null' : typeof a[0] === 'number' ? (Number.isInteger(a[0]) ? 'integer' : 'real') : 'text',
  DATE: a => a[0] === null ? null : sqliteDate(a, false), DATETIME: a => a[0] === null ? null : sqliteDate(a, true),
  STRFTIME: a => a[1] === null || a[1] === undefined ? null : strftime(a[0], sqliteDate(a.slice(1), true)),
  JULIANDAY: a => { const d = a[0] === null ? null : sqliteDate(a, true); const p = parseDate(d); return p ? toMs(p) / 86400000 + 2440587.5 : null; },
  DATEDIFF: a => a.length >= 3 ? diffUnit(a[0], a[1], a[2]) : (a.includes(null) ? null : (dayNum(a[0]) === null || dayNum(a[1]) === null ? null : dayNum(a[0]) - dayNum(a[1]))),
  TIMESTAMPDIFF: a => diffUnit(a[0], a[1], a[2]),
  DATE_ADD: (a, env, x) => dateAddFn(a, x, 1), ADDDATE: (a, env, x) => dateAddFn(a, x, 1), DATE_SUB: (a, env, x) => dateAddFn(a, x, -1), SUBDATE: (a, env, x) => dateAddFn(a, x, -1),
  DATEADD: a => a.includes(null) ? null : addInterval(a[2], toNum(a[1]), normUnit(a[0])), TIMESTAMPADD: a => a.includes(null) ? null : addInterval(a[2], toNum(a[1]), normUnit(a[0])),
  YEAR: a => extractOrNull('YEAR', a[0]), MONTH: a => extractOrNull('MONTH', a[0]), DAY: a => extractOrNull('DAY', a[0]), DAYOFMONTH: a => extractOrNull('DAY', a[0]),
  HOUR: a => extractOrNull('HOUR', a[0]), MINUTE: a => extractOrNull('MINUTE', a[0]), SECOND: a => extractOrNull('SECOND', a[0]), QUARTER: a => extractOrNull('QUARTER', a[0]),
  DAYOFWEEK: a => { const q = dparts(a[0]); return q ? q.w + 1 : null; }, WEEKDAY: a => { const q = dparts(a[0]); return q ? (q.w + 6) % 7 : null; },
  DAYOFYEAR: a => { const q = dparts(a[0]); return q ? q.yd + 1 : null; }, WEEKOFYEAR: a => { const q = dparts(a[0]); return q ? isoWeek(q) : null; },
  WEEK: a => { const q = dparts(a[0]); return q ? Math.floor((q.yd + 7 - q.w) / 7) : null; },
  DAYNAME: a => { const q = dparts(a[0]); return q ? DAYS[q.w] : null; }, MONTHNAME: a => { const q = dparts(a[0]); return q ? MONTHS[q.m - 1] : null; },
  LAST_DAY: a => { const q = dparts(a[0]); return q ? fromMs(Date.UTC(q.y, q.m, 0), false) : null; },
  DATE_FORMAT: a => dateFormat(a[0], a[1]), TO_CHAR: a => a[0] === null ? null : toChar(a[0], a[1]),
  DATE_TRUNC: a => a.includes(null) ? null : dateTrunc(a[0], a[1]), DATETRUNC: a => a.includes(null) ? null : dateTrunc(a[0], a[1]),
  EXTRACT: a => a[1] === null ? null : extract(a[0], a[1]), DATE_PART: a => a[1] === null ? null : extract(a[0], a[1]),
  TO_DATE: a => { const p = parseDate(a[0]); return p ? fromMs(toMs(p), false) : null; }, STR_TO_DATE: a => { const p = parseDate(a[0]); return p ? fromMs(toMs(p), false) : null; },
  CURRENT_DATE: () => GAME_TODAY, CURDATE: () => GAME_TODAY, TODAY: () => GAME_TODAY, CURRENT_TIMESTAMP: () => GAME_NOW, NOW: () => GAME_NOW, LOCALTIMESTAMP: () => GAME_NOW, SYSDATE: () => GAME_NOW, CURRENT_TIME: () => GAME_NOW.slice(11), GETDATE: () => GAME_NOW,
};
function extractOrNull(p, v) { return v === null ? null : extract(p, v); }
function trimChars(s, chars, mode) { const set = chars === undefined || chars === null ? ' ' : fmtText(chars); let a = 0, b = s.length; if (mode & 1) while (a < b && set.includes(s[a])) a++; if (mode & 2) while (b > a && set.includes(s[b - 1])) b--; return s.slice(a, b); }
function padStr(s, n, p, left) { if (s.length >= n) return s.slice(0, n); if (!p) return s; let fill = ''; while (fill.length < n - s.length) fill += p; fill = fill.slice(0, n - s.length); return left ? fill + s : s + fill; }
function dateAddFn(a, x, sign) {
  if (a[0] === null || a[1] === null || a[1] === undefined) return null;
  if (a[1] && a[1].iv) return addInterval(a[0], sign * a[1].n, a[1].unit);
  return addInterval(a[0], sign * toNum(a[1]), 'day');
}
function evFunc(x, env) {
  if (x.over) { if (!env.win || !env.win.has(x)) err(`窗口函数 ${x.dname || x.name}() OVER (...) 只能写在 SELECT 或 ORDER BY 里`, { hint: '想按窗口函数的结果筛选：先在子查询 / CTE 里算出来并起别名，外层再 WHERE', kind: 'win-where' }); return env.win.get(x); }
  if (isAggNode(x)) {
    if (!env.grp) err(`聚合函数 ${x.dname || x.name}() 用错了位置`, { hint: '聚合函数不能写在 WHERE / ON / GROUP BY 里；对分组结果筛选请用 HAVING', kind: 'agg-where' });
    return aggregate(x, env.grp.rows.map(r => new Env(env.cols, r, env.outer, env.ctx)), env);
  }
  const n = x.name;
  if (n === 'COALESCE' || n === 'IFNULL' || n === 'NVL' || (n === 'ISNULL' && x.args.length === 2)) { for (const a of x.args) { const v = ev(a, env); if (v !== null) return v; } return null; }
  if (n === 'ISNULL') return ev(x.args[0], env) === null ? 1 : 0;
  if (n === 'IF' || n === 'IIF') { if (x.args.length !== 3) err(`${x.dname}(条件, 成立时的值, 不成立时的值) 需要 3 个参数`); return truthy(ev(x.args[0], env)) ? ev(x.args[1], env) : ev(x.args[2], env); }
  const f = SCALAR[n];
  if (!f) {
    if (WIN_ONLY.has(n)) err(`${x.dname}() 是窗口函数，后面必须跟 OVER (...)`);
    const s = closest(n, Object.keys(SCALAR).concat([...AGG], [...WIN_ONLY], ['COALESCE', 'IFNULL', 'IF', 'CAST']));
    err(`不认识的函数 ${x.dname}()`, { hint: s ? `是不是想写 ${s}()？` : '训练器支持常见的 MySQL / PostgreSQL / SQLite 函数，可以在「秘籍」里查函数表' });
  }
  return f(x.args.map(a => ev(a, env)), env, x);
}
function aggregate(x, envs, env) {
  const name = x.name;
  if (x.star) { if (name !== 'COUNT') err(`${x.dname}(*) 不对，只有 COUNT(*) 能写星号`); let c = 0; for (const e of envs) if (!x.filter || truthy(ev(x.filter, e))) c++; return c; }
  if (name === 'PERCENTILE_CONT' || name === 'PERCENTILE_DISC' || name === 'MEDIAN') {
    const p = name === 'MEDIAN' ? 0.5 : toNum(ev(x.args[0], envs[0] || env));
    const ob = name === 'MEDIAN' ? [{ expr: x.args[0], desc: false }] : x.within;
    if (!ob) err(`${x.dname} 要写成 ${x.dname}(0.5) WITHIN GROUP (ORDER BY 列)`);
    let vals = []; for (const e of envs) { if (x.filter && !truthy(ev(x.filter, e))) continue; const v = ev(ob[0].expr, e); if (v !== null) vals.push(toNum(v)); }
    vals.sort((a, b) => ob[0].desc ? b - a : a - b);
    if (!vals.length) return null;
    if (name === 'PERCENTILE_DISC') { const i = Math.max(0, Math.ceil(p * vals.length) - 1); return vals[i]; }
    const pos = p * (vals.length - 1), lo = Math.floor(pos), hi = Math.ceil(pos); return vals[lo] + (vals[hi] - vals[lo]) * (pos - lo);
  }
  if (!x.args.length) err(`${x.dname}() 里面要写列名，例如 ${x.dname}(amount)`);
  let vals = []; const ord = x.aggOrder && x.aggOrder.length;
  for (const e of envs) {
    if (x.filter && !truthy(ev(x.filter, e))) continue;
    const v = ev(x.args[0], e);
    if (v === null) continue;
    if (v && typeof v === 'object') err('INTERVAL 不能拿来聚合');
    vals.push(ord ? { v, k: x.aggOrder.map(o => ev(o.expr, e)) } : v);
  }
  if (ord) { vals.sort((a, b) => cmpOrder(a.k, b.k, x.aggOrder)); vals = vals.map(o => o.v); }
  if (x.distinct) { const s = new Set(); vals = vals.filter(v => { const k = keyOf([v]); if (s.has(k)) return false; s.add(k); return true; }); }
  const sum = () => vals.reduce((s, v) => s + toNum(v), 0);
  switch (name) {
    case 'COUNT': return vals.length;
    case 'SUM': return vals.length ? sum() : null;
    case 'TOTAL': return sum();
    case 'AVG': return vals.length ? sum() / vals.length : null;
    case 'MIN': return vals.length ? vals.reduce((m, v) => cmpVals(v, m) < 0 ? v : m) : null;
    case 'MAX': return vals.length ? vals.reduce((m, v) => cmpVals(v, m) > 0 ? v : m) : null;
    case 'ANY_VALUE': return vals.length ? vals[0] : null;
    case 'BOOL_OR': return vals.length ? (vals.some(truthy) ? 1 : 0) : null;
    case 'BOOL_AND': return vals.length ? (vals.every(truthy) ? 1 : 0) : null;
    case 'GROUP_CONCAT': case 'STRING_AGG': case 'LISTAGG': {
      let sep = name === 'GROUP_CONCAT' ? ',' : null; const sx = x.sep || x.args[1];
      if (sx) sep = fmtText(ev(sx, envs[0] || env) ?? ','); if (sep === null) sep = ',';
      return vals.length ? vals.map(fmtText).join(sep) : null;
    }
    default: {
      if (!vals.length) return null;
      const m = sum() / vals.length, ss = vals.reduce((s, v) => s + (toNum(v) - m) ** 2, 0);
      const pop = name.endsWith('_POP');
      if (!pop && vals.length < 2) return null;
      const variance = ss / (pop ? vals.length : vals.length - 1);
      return name.startsWith('VAR') ? variance : Math.sqrt(variance);
    }
  }
}

/* ---------------- FROM ---------------- */
function evalFrom(f, ctx, outer) {
  if (f.type === 'table') return tableRel(f, ctx);
  if (f.type === 'sub') { const r = execSelect(f.q, ctx, null, null); return { cols: r.cols.map(c => ({ t: f.alias, n: c.n, dn: c.dn })), rows: r.rows }; }
  const L = evalFrom(f.left, ctx, outer), R = evalFrom(f.right, ctx, outer);
  const lt = new Set(L.cols.map(c => c.t));
  for (const c of R.cols) if (c.t && lt.has(c.t)) err(`表别名「${c.t}」用了两次`, { hint: '同一张表连两次（自连接）时要起两个不同的别名，比如 employees e JOIN employees m' });
  const cols = [...L.cols, ...R.cols.map(c => ({ ...c }))];
  const nl = L.cols.length;
  let using = null;
  if (f.using) using = f.using.map(u => { const li = findColSafe(L.cols, null, u), ri = findColSafe(R.cols, null, u); if (li < 0 || ri < 0) err(`USING(${u})：两边的表都要有 ${u} 这一列`); cols[nl + ri].usingDup = true; return [li, ri]; });
  if (f.on) checkClause(f.on, 'ON');
  const nullsR = new Array(R.cols.length).fill(null), nullsL = new Array(nl).fill(null);
  const rows = [];
  const match = (lr, rr) => {
    if (f.kind === 'CROSS') return true;
    if (using) return using.every(([li, ri]) => lr[li] !== null && rr[ri] !== null && cmpVals(lr[li], rr[ri]) === 0);
    return truthy(ev(f.on, new Env(cols, lr.concat(rr), outer, ctx)));
  };
  const push = r => { rows.push(r); if (rows.length > 200000) err('JOIN 之后超过 20 万行了，是不是少写了连接条件？', { hint: '每个 JOIN 都要有 ON 条件，否则两张表的每一行都会两两配对' }); };
  if (f.kind === 'RIGHT') {
    for (const rr of R.rows) { let any = false; for (const lr of L.rows) if (match(lr, rr)) { push(lr.concat(rr)); any = true; } if (!any) push(nullsL.concat(rr)); }
  } else {
    const rm = f.kind === 'FULL' ? new Array(R.rows.length).fill(false) : null;
    for (const lr of L.rows) {
      let any = false;
      for (let j = 0; j < R.rows.length; j++) if (match(lr, R.rows[j])) { push(lr.concat(R.rows[j])); any = true; if (rm) rm[j] = true; }
      if (!any && (f.kind === 'LEFT' || f.kind === 'FULL')) push(lr.concat(nullsR));
    }
    if (rm) R.rows.forEach((rr, j) => { if (!rm[j]) push(nullsL.concat(rr)); });
  }
  return { cols, rows };
}
function tableRel(f, ctx) {
  const alias = f.alias || f.name;
  for (let i = ctx.ctes.length - 1; i >= 0; i--) { const m = ctx.ctes[i]; if (m.has(f.name)) { const r = m.get(f.name); return { cols: r.cols.map(c => ({ t: alias, n: c.n, dn: c.dn, bt: f.name })), rows: r.rows }; } }
  const v = ctx.db.views.get(f.name);
  if (v) { const r = execSelect(v, { ...ctx, ctes: [] }, null, null); return { cols: r.cols.map(c => ({ t: alias, n: c.n, dn: c.dn, bt: f.name })), rows: r.rows }; }
  const t = ctx.db.tables.get(f.name);
  if (!t) {
    const names = [...ctx.db.tables.keys(), ...ctx.db.views.keys()]; for (const m of ctx.ctes) names.push(...m.keys());
    const s = closest(f.name, names) || names.find(n => n === f.name + 's' || n + 's' === f.name || n.startsWith(f.name) || f.name.startsWith(n));
    err(`找不到表「${f.dn}」`, { hint: s ? `是不是想写「${s}」？` : `现在有这些表：${names.join(', ')}`, kind: 'notable' });
  }
  ctx.used.add(f.name);
  const singlePk = t.cols.filter(c => c.pk).length === 1;
  return { cols: t.cols.map(c => ({ t: alias, n: c.name, dn: c.dn, bt: f.name, pk: c.pk && singlePk })), rows: t.rows };
}

/* ---------------- 窗口函数 ---------------- */
function computeWindows(wins, units) {
  for (const u of units) if (!u.win) u.win = new Map();
  for (const w of wins) {
    const sp = w.over, hasOrd = sp.orderBy.length > 0;
    const parts = new Map();
    units.forEach((u, i) => { const k = sp.partitionBy.length ? keyOf(sp.partitionBy.map(p => ev(p, u))) : ''; let a = parts.get(k); if (!a) parts.set(k, a = []); a.push(i); });
    for (const idxs of parts.values()) {
      const keys = new Map(); idxs.forEach(i => keys.set(i, sp.orderBy.map(o => ev(o.expr, units[i]))));
      const ord = idxs.slice().sort((a, b) => cmpOrder(keys.get(a), keys.get(b), sp.orderBy));
      const N = ord.length, ps = new Array(N), pe = new Array(N);
      for (let j = 0; j < N; j++) ps[j] = hasOrd ? (j > 0 && cmpOrder(keys.get(ord[j]), keys.get(ord[j - 1]), sp.orderBy) === 0 ? ps[j - 1] : j) : 0;
      for (let j = N - 1; j >= 0; j--) pe[j] = hasOrd ? (j < N - 1 && cmpOrder(keys.get(ord[j]), keys.get(ord[j + 1]), sp.orderBy) === 0 ? pe[j + 1] : j) : N - 1;
      let dense = 0;
      for (let j = 0; j < N; j++) {
        const u = units[ord[j]];
        if (j === 0 || ps[j] === j) dense++;
        let v;
        switch (w.name) {
          case 'ROW_NUMBER': v = j + 1; break;
          case 'RANK': v = ps[j] + 1; break;
          case 'DENSE_RANK': v = dense; break;
          case 'PERCENT_RANK': v = N > 1 ? ps[j] / (N - 1) : 0; break;
          case 'CUME_DIST': v = (pe[j] + 1) / N; break;
          case 'NTILE': {
            const nb = Math.trunc(toNum(ev(w.args[0], u))); if (!(nb > 0)) err('NTILE(n) 的 n 要是正整数');
            const base = Math.floor(N / nb), rem = N % nb; let acc = 0, b = 0;
            for (; b < nb; b++) { const size = base + (b < rem ? 1 : 0); if (j < acc + size) break; acc += size; }
            v = b + 1; break;
          }
          case 'LAG': case 'LEAD': {
            if (!w.args[0]) err(`${w.dname}(列) 里要写列名`);
            const off = w.args[1] ? Math.trunc(toNum(ev(w.args[1], u))) : 1, jj = w.name === 'LAG' ? j - off : j + off;
            v = jj >= 0 && jj < N ? ev(w.args[0], units[ord[jj]]) : (w.args[2] ? ev(w.args[2], u) : null); break;
          }
          default: {
            const [fs, fe] = frameOf(sp, j, N, ps, pe, ord, keys, u);
            const fu = []; for (let k = Math.max(0, fs); k <= Math.min(N - 1, fe); k++) fu.push(units[ord[k]]);
            if (w.name === 'FIRST_VALUE') v = fu.length ? ev(w.args[0], fu[0]) : null;
            else if (w.name === 'LAST_VALUE') v = fu.length ? ev(w.args[0], fu[fu.length - 1]) : null;
            else if (w.name === 'NTH_VALUE') { const nn = toNum(ev(w.args[1], u)); v = fu.length >= nn ? ev(w.args[0], fu[nn - 1]) : null; }
            else if (AGG.has(w.name)) { if (w.distinct) err(`窗口里的 ${w.dname}(DISTINCT ...) 大多数数据库都不支持`, { hint: '先在子查询里去重再开窗' }); v = aggregate(w, fu, u); }
            else err(`${w.dname} 不能当窗口函数用`);
          }
        }
        u.win.set(w, v);
      }
    }
  }
}
function frameOf(sp, j, N, ps, pe, ord, keys, u) {
  if (!sp.frame) return sp.orderBy.length ? [0, pe[j]] : [0, N - 1];
  const f = sp.frame;
  const kv = x => { const v = keys.get(ord[x])[0]; return typeof v === 'number' ? v : (dayNum(v) ?? toNum(v)); };
  const bound = (b, isStart) => {
    switch (b.k) {
      case 'UP': return 0;
      case 'UF': return N - 1;
      case 'CURRENT': return f.type === 'ROWS' ? j : (isStart ? ps[j] : pe[j]);
      default: {
        let n = ev(b.n, u); if (n && n.iv) n = n.unit === 'week' ? n.n * 7 : n.n; n = toNum(n);
        if (f.type === 'ROWS') return b.k === 'P' ? j - n : j + n;
        if (sp.orderBy.length !== 1) err('RANGE n PRECEDING 只支持一个 ORDER BY 列', { hint: '大多数场景用 ROWS BETWEEN n PRECEDING AND CURRENT ROW 就够了' });
        const desc = sp.orderBy[0].desc, cur = kv(j);
        const target = (b.k === 'P') !== desc ? cur - n : cur + n;
        if (isStart) { for (let k = 0; k < N; k++) { const v = kv(k); if (desc ? v <= target : v >= target) return k; } return N; }
        for (let k = N - 1; k >= 0; k--) { const v = kv(k); if (desc ? v >= target : v <= target) return k; } return -1;
      }
    }
  };
  return [bound(f.start, true), bound(f.end, false)];
}

/* ---------------- SELECT 核心 ---------------- */
function deriveName(c) { return c.alias || (c.expr.type === 'col' ? c.expr.dn : c.text); }
function evalCore(core, ctx, outer, ob, lim, off, trace) {
  let rel = core.from ? evalFrom(core.from, ctx, outer) : { cols: [], rows: [[]] };
  if (trace) trace.push({ k: 'from', cols: rel.cols.map(c => c.t && core.from && core.from.type === 'join' ? `${c.t}.${c.dn || c.n}` : (c.dn || c.n)), rows: rel.rows, join: !!(core.from && core.from.type === 'join') });
  const selAlias = new Map();
  core.columns.forEach(c => { if (c.alias) selAlias.set(c.alias.toLowerCase(), () => null); });
  let rows = rel.rows;
  if (core.where) {
    checkClause(core.where, 'WHERE');
    const keep = [], removed = [];
    for (const r of rows) {
      const e = new Env(rel.cols, r, outer, ctx); e.aliases = selAlias; e.aliasMode = 'where';
      const ok = truthy(ev(core.where, e));
      if (ok) keep.push(r); removed.push(!ok);
    }
    if (trace) trace.push({ k: 'where', cols: trace[trace.length - 1].cols, rows, removed });
    rows = keep;
  }
  const scan = [...core.columns.filter(c => !c.star).map(c => c.expr), ...(core.having ? [core.having] : []), ...(ob || []).map(o => o.expr)];
  scan.forEach(checkNesting);
  const isAgg = core.groupBy.length > 0 || scan.some(x => hasAgg(x));
  let units, allowed = null;
  if (isAgg) {
    const gx = core.groupBy.map(g => {
      if (g.type === 'lit' && typeof g.v === 'number' && Number.isInteger(g.v)) { const c = core.columns[g.v - 1]; if (!c || c.star) err(`GROUP BY ${g.v}：SELECT 里没有第 ${g.v} 列`); return c.expr; }
      if (g.type === 'col' && !g.table && findColSafe(rel.cols, null, g.name) === -1) { const c = core.columns.find(c => c.alias && c.alias.toLowerCase() === g.name); if (c) return c.expr; }
      return g;
    });
    gx.forEach(g => checkClause(g, 'GROUP BY'));
    allowed = new Set(); const sigs = new Map();
    gx.forEach((g, gi) => {
      sigs.set(sig(g, rel.cols), gi);
      if (g.type === 'col') { const i = findCol(rel.cols, g.table, g.name); if (i >= 0) { allowed.add(i); const c = rel.cols[i]; if (c.pk && c.t) rel.cols.forEach((c2, j2) => { if (c2.t === c.t) allowed.add(j2); }); } }
    });
    const groups = new Map();
    for (const r of rows) {
      const e = new Env(rel.cols, r, outer, ctx);
      const kv = gx.map(g => ev(g, e)), k = keyOf(kv);
      let g = groups.get(k); if (!g) { g = { keyVals: kv, rows: [] }; groups.set(k, g); } g.rows.push(r);
    }
    let gl = [...groups.values()];
    if (!gx.length && !gl.length) gl = [{ keyVals: [], rows: [] }];
    if (trace && gx.length) trace.push({ k: 'group', cols: trace[trace.length - 1].cols, groups: gl, keyNames: core.groupBy.map((g, i) => g.type === 'col' ? g.dn : `分组键${i + 1}`) });
    units = gl.map(g => { const e = new Env(rel.cols, g.rows[0] || null, outer, ctx); e.grp = { rows: g.rows, first: g.rows[0] || null, allowed, sigs, keyVals: g.keyVals }; return e; });
    if (core.having) {
      checkClause(core.having, 'HAVING');
      const keep = [], hr = [];
      for (const u of units) {
        const am = new Map(); core.columns.forEach(c => { if (c.alias) am.set(c.alias.toLowerCase(), e => ev(c.expr, e)); });
        u.aliases = am; u.aliasMode = 'having';
        const ok = truthy(ev(core.having, u)); if (ok) keep.push(u); hr.push(!ok);
        u.aliases = null; u.aliasMode = null;
      }
      if (trace) trace.push({ k: 'having', groups: gl.map((g, i) => ({ keyVals: g.keyVals, n: g.rows.length, removed: hr[i] })), keyNames: core.groupBy.map((g, i) => g.type === 'col' ? g.dn : `分组键${i + 1}`) });
      units = keep;
    }
  } else {
    if (core.having) err('HAVING 要配合 GROUP BY（或聚合函数）使用', { hint: '没有分组时，普通条件请写在 WHERE 里' });
    units = rows.map(r => new Env(rel.cols, r, outer, ctx));
  }
  const wins = [];
  core.columns.forEach(c => { if (!c.star) collectWin(c.expr, wins); });
  (ob || []).forEach(o => collectWin(o.expr, wins));
  if (wins.length) computeWindows(wins, units);
  const oc = [];
  for (const c of core.columns) {
    if (c.star) {
      if (!core.from) err('SELECT * 需要先写 FROM 表');
      let any = false;
      rel.cols.forEach((rc, i) => { if (rc.usingDup && !c.table) return; if (c.table && rc.t !== c.table) return; oc.push({ name: rc.dn || rc.n, idx: i }); any = true; });
      if (c.table && !any) err(`找不到表或别名「${c.table}」，没法写 ${c.table}.*`);
    } else {
      if (c.bare && c.expr.type === 'col' && rel.cols.some(rc => rc.n === String(c.alias).toLowerCase())) warn(ctx, 'bare' + c.alias, `「${c.text} ${c.alias}」被理解成了「${c.text} AS ${c.alias}」（起别名）——是不是两列之间少了逗号？`);
      oc.push({ name: deriveName(c), expr: c.expr, alias: c.alias });
    }
  }
  const starVal = (u, i) => { if (u.grp) { if (!allowed.has(i)) nonGrouped({ dn: rel.cols[i].dn || rel.cols[i].n, table: rel.cols[i].t }); return u.grp.first ? u.grp.first[i] : null; } return u.row[i]; };
  const out = units.map(u => oc.map(o => o.expr ? ev(o.expr, u) : starVal(u, o.idx)));
  if (trace) trace.push({ k: 'select', cols: oc.map(o => o.name), rows: out, win: wins.length > 0, agg: isAgg });
  let order = out.map((_, i) => i);
  if (ob && ob.length) {
    const aIdx = new Map(); oc.forEach((o, i) => { const k = String(o.name).toLowerCase(); if (!aIdx.has(k)) aIdx.set(k, i); });
    const keys = units.map((u, i) => ob.map(o => {
      const x = o.expr;
      if (x.type === 'lit' && typeof x.v === 'number' && Number.isInteger(x.v)) { if (x.v < 1 || x.v > oc.length) err(`ORDER BY ${x.v} 超出范围：结果只有 ${oc.length} 列`, { hint: 'ORDER BY 后面的数字表示「按 SELECT 里第几列排序」' }); return out[i][x.v - 1]; }
      if (x.type === 'col' && !x.table && aIdx.has(x.name) && oc[aIdx.get(x.name)].alias) return out[i][aIdx.get(x.name)];
      u.aliases = new Map([...aIdx].map(([k, j]) => [k, () => out[i][j]])); u.aliasMode = 'order';
      const v = ev(x, u); u.aliases = null; return v;
    }));
    order.sort((a, b) => cmpOrder(keys[a], keys[b], ob));
  }
  let fin = order.map(i => out[i]);
  if (core.distinct) {
    const seen = new Set(), dr = [], rm = [];
    for (const r of fin) { const k = keyOf(r); const dup = seen.has(k); rm.push(dup); if (!dup) { seen.add(k); dr.push(r); } }
    if (trace && rm.some(Boolean)) trace.push({ k: 'distinct', cols: oc.map(o => o.name), rows: fin, removed: rm });
    fin = dr;
  }
  if (trace && ob && ob.length) trace.push({ k: 'order', cols: oc.map(o => o.name), rows: fin });
  if (core.top && !lim) lim = core.top;
  if (lim || off) {
    const L = lim ? toNum(ev(lim, new Env([], [], null, ctx))) : -1, O = off ? toNum(ev(off, new Env([], [], null, ctx))) : 0;
    const before = fin;
    fin = fin.slice(O, L < 0 ? undefined : O + L);
    if (trace) trace.push({ k: 'limit', cols: oc.map(o => o.name), rows: before, removed: before.map((_, i) => i < O || (L >= 0 && i >= O + L)) });
  }
  return { cols: oc.map(o => ({ n: String(o.name).toLowerCase(), dn: String(o.name) })), rows: fin };
}
function dedupe(rows) { const s = new Set(), o = []; for (const r of rows) { const k = keyOf(r); if (!s.has(k)) { s.add(k); o.push(r); } } return o; }
function evalBody(b, ctx, outer) {
  if (b.type === 'core') return evalCore(b, ctx, outer, null, null, null, null);
  if (b.type === 'paren') return execSelect(b.q, ctx, outer, null);
  const L = evalBody(b.left, ctx, outer), R = evalBody(b.right, ctx, outer);
  if (L.cols.length !== R.cols.length) err(`${b.op} 两边的列数不一样：左边 ${L.cols.length} 列，右边 ${R.cols.length} 列`, { hint: `${b.op} 是上下拼接，两边 SELECT 的列数必须相同` });
  let rows;
  if (b.op === 'UNION ALL') rows = L.rows.concat(R.rows);
  else if (b.op === 'UNION') rows = dedupe(L.rows.concat(R.rows));
  else { const rk = new Set(R.rows.map(keyOf)); rows = dedupe(L.rows).filter(r => b.op === 'INTERSECT' ? rk.has(keyOf(r)) : !rk.has(keyOf(r))); }
  return { cols: L.cols, rows };
}
function refersTo(q, name) { return JSON.stringify(q, (k, v) => (k === 'p' || k === 'e') ? undefined : v).includes(`"type":"table","name":"${name}"`); }
function execSelect(stmt, ctx, outer, trace) {
  const scope = new Map(); ctx.ctes.push(scope);
  try {
    for (const w of stmt.withs) {
      const nm = w.name.toLowerCase();
      let r;
      if (stmt.recursive && refersTo(w.q, nm)) {
        const body = w.q.body;
        if (body.type !== 'compound' || (body.op !== 'UNION ALL' && body.op !== 'UNION')) err('递归 CTE 的写法：WITH RECURSIVE t AS (起点查询 UNION ALL 递归查询)');
        const anchor = evalBody(body.left, ctx, outer);
        const cols = w.cols ? w.cols.map(c => ({ n: c.toLowerCase(), dn: c })) : anchor.cols;
        let all = anchor.rows.slice(), work = anchor.rows.slice();
        const seen = body.op === 'UNION' ? new Set(all.map(keyOf)) : null;
        for (let it = 0; work.length && it < 2000; it++) {
          scope.set(nm, { cols, rows: work });
          let nw = evalBody(body.right, ctx, outer).rows;
          if (seen) nw = nw.filter(x => { const k = keyOf(x); if (seen.has(k)) return false; seen.add(k); return true; });
          all = all.concat(nw); work = nw;
          if (all.length > 5000) err('递归 CTE 产生了太多行（超过 5000），是不是忘了写终止条件？');
        }
        r = { cols, rows: all };
      } else r = execSelect(w.q, ctx, outer, null);
      if (w.cols && !(stmt.recursive && refersTo(w.q, nm))) { if (w.cols.length !== r.cols.length) err(`WITH ${w.name}(…) 写了 ${w.cols.length} 个列名，但查询返回了 ${r.cols.length} 列`); r = { cols: w.cols.map(c => ({ n: c.toLowerCase(), dn: c })), rows: r.rows }; }
      scope.set(nm, r);
      if (trace) trace.push({ k: 'cte', name: w.name, cols: r.cols.map(c => c.dn), rows: r.rows });
    }
    if (stmt.body.type === 'core') return evalCore(stmt.body, ctx, outer, stmt.orderBy, stmt.limit, stmt.offset, trace);
    let r = evalBody(stmt.body, ctx, outer);
    if (stmt.orderBy) {
      const cols = r.cols.map(c => ({ t: null, n: c.n, dn: c.dn }));
      const keys = r.rows.map(row => stmt.orderBy.map(o => {
        const x = o.expr;
        if (x.type === 'lit' && typeof x.v === 'number' && Number.isInteger(x.v)) { if (x.v < 1 || x.v > cols.length) err(`ORDER BY ${x.v} 超出范围：结果只有 ${cols.length} 列`); return row[x.v - 1]; }
        if (x.type === 'col' && x.table) { const i = findColSafe(cols, null, x.name); if (i >= 0) return row[i]; }
        return ev(x, new Env(cols, row, outer, ctx));
      }));
      const idx = r.rows.map((_, i) => i).sort((a, b) => cmpOrder(keys[a], keys[b], stmt.orderBy));
      r = { cols: r.cols, rows: idx.map(i => r.rows[i]) };
    }
    if (stmt.limit || stmt.offset) {
      const L = stmt.limit ? toNum(ev(stmt.limit, new Env([], [], null, ctx))) : -1, O = stmt.offset ? toNum(ev(stmt.offset, new Env([], [], null, ctx))) : 0;
      r = { cols: r.cols, rows: r.rows.slice(O, L < 0 ? undefined : O + L) };
    }
    if (trace) trace.push({ k: 'final', cols: r.cols.map(c => c.dn), rows: r.rows });
    return r;
  } finally { ctx.ctes.pop(); }
}

/* ---------------- 增删改 / 建表 ---------------- */
function coerce(v, type) { if (v === null || v === undefined) return null; if ((type === 'INTEGER' || type === 'REAL') && numericStr(v)) return Number(v); if (typeof v === 'object') err('不能把 INTERVAL 存进表里'); return v; }
function checkRow(t, nr, old) {
  t.cols.forEach((c, i) => { if (c.notNull && nr[i] === null) err(`列「${c.dn}」不能为空（NOT NULL）`, { hint: c.pk ? '主键必须有值' : '' }); });
  const pk = t.cols.map((c, i) => c.pk ? i : -1).filter(i => i >= 0);
  if (pk.length) { const k = keyOf(pk.map(i => nr[i])); for (const r of t.rows) if (r !== old && keyOf(pk.map(i => r[i])) === k) err(`主键冲突：${pk.map(i => t.cols[i].dn + ' = ' + fmt(nr[i])).join(', ')} 已经存在了`, { hint: '主键（PRIMARY KEY）要求每一行都唯一，不能重复', kind: 'pk' }); }
  t.cols.forEach((c, i) => { if (c.unique && nr[i] !== null) for (const r of t.rows) if (r !== old && r[i] !== null && cmpVals(r[i], nr[i]) === 0) err(`唯一约束冲突：${c.dn} = ${fmt(nr[i])} 已经存在了`); });
}
function getTable(ctx, name) { const t = ctx.db.tables.get(name); if (!t) { const s = closest(name, [...ctx.db.tables.keys()]); err(`找不到表「${name}」`, { hint: s ? `是不是想写「${s}」？` : '' }); } return t; }
function execDML(s, ctx) {
  const db = ctx.db, E0 = new Env([], [], null, ctx);
  switch (s.type) {
    case 'insert': {
      const t = getTable(ctx, s.table);
      const ci = s.cols ? s.cols.map(c => { const i = t.cols.findIndex(tc => tc.name === c); if (i < 0) err(`表 ${t.dn} 里没有列「${c}」`, { hint: `它有：${t.cols.map(c => c.dn).join(', ')}` }); return i; }) : t.cols.map((_, i) => i);
      const rows = s.q ? execSelect(s.q, ctx, null, null).rows : s.rows.map(r => r.map(x => ev(x, E0)));
      for (const r of rows) {
        if (r.length !== ci.length) err(`给了 ${r.length} 个值，但要插入 ${ci.length} 列`, { hint: s.cols ? '列的个数和 VALUES 里值的个数要一样' : `没写列名时要按顺序给全部 ${t.cols.length} 列：${t.cols.map(c => c.dn).join(', ')}` });
        const nr = t.cols.map(c => c.def ? ev(c.def, E0) : null);
        ci.forEach((c, k) => { nr[c] = coerce(r[k], t.cols[c].type); });
        t.cols.forEach((c, i) => { if (c.pk && nr[i] === null && c.type === 'INTEGER' && t.cols.filter(x => x.pk).length === 1) nr[i] = t.rows.reduce((m, rr) => Math.max(m, toNum(rr[i]) || 0), 0) + 1; });
        checkRow(t, nr, null); t.rows.push(nr);
      }
      return { kind: 'msg', text: `✓ 插入了 ${rows.length} 行到 ${t.dn}` };
    }
    case 'update': {
      const t = getTable(ctx, s.table), alias = s.alias || s.table;
      const cols = t.cols.map(c => ({ t: alias, n: c.name, dn: c.dn, bt: s.table }));
      if (s.where) checkClause(s.where, 'WHERE');
      const si = s.sets.map(st => { const i = t.cols.findIndex(c => c.name === st.col); if (i < 0) err(`表 ${t.dn} 里没有列「${st.col}」`); return i; });
      const ups = [];
      for (const r of t.rows) { const e = new Env(cols, r, null, ctx); if (s.where && !truthy(ev(s.where, e))) continue; ups.push([r, s.sets.map(st => ev(st.x, e))]); }
      for (const [r, vals] of ups) { const nr = r.slice(); si.forEach((c, k) => { nr[c] = coerce(vals[k], t.cols[c].type); }); checkRow(t, nr, r); r.splice(0, r.length, ...nr); }
      return { kind: 'msg', text: `✓ 更新了 ${ups.length} 行` + (s.where ? '' : '（⚠ 没写 WHERE，整张表都被改了！）') };
    }
    case 'delete': {
      const t = getTable(ctx, s.table), alias = s.alias || s.table;
      const cols = t.cols.map(c => ({ t: alias, n: c.name, dn: c.dn, bt: s.table }));
      if (s.where) checkClause(s.where, 'WHERE');
      const before = t.rows.length;
      t.rows = s.where ? t.rows.filter(r => !truthy(ev(s.where, new Env(cols, r, null, ctx)))) : [];
      return { kind: 'msg', text: `✓ 删除了 ${before - t.rows.length} 行` + (s.where ? '' : '（⚠ 没写 WHERE，整张表都清空了！）') };
    }
    case 'create': {
      if (db.tables.has(s.name) || db.views.has(s.name)) { if (s.ifNot) return { kind: 'msg', text: `表 ${s.dn} 已存在，跳过` }; err(`表「${s.dn}」已经存在了`, { hint: '换个名字，或者写 CREATE TABLE IF NOT EXISTS' }); }
      if (s.q) { const r = execSelect(s.q, ctx, null, null); db.addTable({ name: s.dn, cols: r.cols.map((c, i) => ({ name: c.dn, type: r.rows.length && typeof r.rows[0][i] === 'number' ? 'REAL' : 'TEXT' })), rows: r.rows.map(x => x.slice()) }); return { kind: 'msg', text: `✓ 建好了表 ${s.dn}（${r.rows.length} 行）` }; }
      db.tables.set(s.name, { name: s.name, dn: s.dn, cols: s.cols, rows: [], desc: '你新建的表' });
      return { kind: 'msg', text: `✓ 建好了表 ${s.dn}（${s.cols.length} 列）` };
    }
    case 'createview': if (db.tables.has(s.name)) err(`已经有叫「${s.dn}」的表了`); db.views.set(s.name, s.q); return { kind: 'msg', text: `✓ 建好了视图 ${s.dn}：之后可以像表一样 SELECT * FROM ${s.dn}` };
    case 'createindex': getTable(ctx, s.table); return { kind: 'msg', text: `✓ 索引 ${s.name} 已创建（训练器里只做语法演示：真实数据库里索引能让按这几列查找变快，但会让写入变慢）` };
    case 'drop': {
      if (s.kind === 'INDEX') return { kind: 'msg', text: `✓ 索引 ${s.dn} 已删除（演示）` };
      const m = s.kind === 'VIEW' ? db.views : db.tables;
      if (!m.has(s.name)) { if (s.ifEx) return { kind: 'msg', text: `${s.dn} 不存在，跳过` }; err(`找不到${s.kind === 'VIEW' ? '视图' : '表'}「${s.dn}」`); }
      m.delete(s.name); return { kind: 'msg', text: `✓ ${s.kind === 'VIEW' ? '视图' : '表'} ${s.dn} 已删除（连同表结构一起没了）` };
    }
    case 'truncate': { const t = getTable(ctx, s.table); const n = t.rows.length; t.rows = []; return { kind: 'msg', text: `✓ 清空了 ${t.dn} 的 ${n} 行（表结构还在）` }; }
    case 'alter': {
      const t = getTable(ctx, s.table);
      if (s.op === 'add') { if (t.cols.some(c => c.name === s.col.name)) err(`列「${s.col.dn}」已经存在`); t.cols.push(s.col); t.rows.forEach(r => r.push(null)); return { kind: 'msg', text: `✓ 给 ${t.dn} 加了一列 ${s.col.dn}（旧数据这一列都是 NULL）` }; }
      if (s.op === 'dropcol') { const i = t.cols.findIndex(c => c.name === s.name); if (i < 0) err(`找不到列「${s.name}」`); t.cols.splice(i, 1); t.rows.forEach(r => r.splice(i, 1)); return { kind: 'msg', text: `✓ 删掉了列 ${s.name}` }; }
      if (s.op === 'rename') { db.tables.delete(t.name); t.name = s.to.toLowerCase(); t.dn = s.to; db.tables.set(t.name, t); return { kind: 'msg', text: `✓ 表改名为 ${s.to}` }; }
    }
  }
  err('暂不支持这种语句');
}

/* ---------------- 对外接口 ---------------- */
class Database {
  constructor(tables = []) { this.tables = new Map(); this.views = new Map(); tables.forEach(t => this.addTable(t)); }
  addTable(t) { this.tables.set(t.name.toLowerCase(), { name: t.name.toLowerCase(), dn: t.name, desc: t.desc || '', cols: t.cols.map(c => ({ name: c.name.toLowerCase(), dn: c.name, type: c.type || 'TEXT', pk: !!c.pk, notNull: !!c.pk, desc: c.desc || '' })), rows: t.rows.map(r => r.slice()) }); }
  clone() { const d = new Database(); for (const [k, t] of this.tables) d.tables.set(k, { ...t, cols: t.cols.map(c => ({ ...c })), rows: t.rows.map(r => r.slice()) }); for (const [k, v] of this.views) d.views.set(k, v); return d; }
  run(sql, opts = {}) {
    const warns = [];
    const src = normalizeSrc(String(sql), warns);
    const stmts = new Parser(src, tokenize(src)).parseScript();
    const ctx = { db: this, ctes: [], warns, warnKeys: new Set(), used: new Set(), steps: 0 };
    const results = []; let trace = null;
    stmts.forEach((s, i) => {
      if (s.type === 'select') { const tr = opts.trace && i === stmts.length - 1 ? [] : null; const r = execSelect(s, ctx, null, tr); results.push({ kind: 'rows', cols: r.cols.map(c => c.dn), rows: r.rows }); if (tr) trace = tr; }
      else results.push(execDML(s, ctx));
    });
    return { results, last: results[results.length - 1], warnings: warns, trace, used: [...ctx.used], dml: stmts.some(s => s.type !== 'select') };
  }
}
function parseOnly(sql) { const w = []; const s = normalizeSrc(String(sql), w); return new Parser(s, tokenize(s)).parseScript(); }
function tablesIn(sql) {
  const out = new Set();
  try { const st = parseOnly(sql); JSON.stringify(st, (k, v) => { if (v && v.type === 'table' && v.name) out.add(v.name); if (v && (v.type === 'insert' || v.type === 'update' || v.type === 'delete')) out.add(v.table); return v; }); }
  catch (e) { const re = /\b(?:FROM|JOIN|INTO|UPDATE)\s+([A-Za-z_]\w*)/gi; let m; while ((m = re.exec(sql))) out.add(m[1].toLowerCase()); }
  return [...out];
}

/* 结果对比：给出人话反馈 */
function normA(v) { if (v === null || v === undefined) return 'N'; const n = typeof v === 'number' ? v : (numericStr(v) ? Number(v) : null); if (n !== null) return 'n' + Math.round(n * 1e6) / 1e6; return 's' + v; }
function normB(v) { if (v === null || v === undefined) return 'N'; const n = typeof v === 'number' ? v : (numericStr(v) ? Number(v) : null); if (n !== null) return 'n' + Math.round(n * 100) / 100; return 's' + v; }
function compare(exp, act, ordered) {
  if (exp.cols.length !== act.cols.length) return { ok: false, why: 'cols', msg: `列数不对：期望 ${exp.cols.length} 列（${exp.cols.join(', ')}），你的结果是 ${act.cols.length} 列（${act.cols.join(', ')}）` };
  const keys = (rows, f) => rows.map(r => r.map(f).join('\u0001'));
  const msEq = (a, b) => { const x = a.slice().sort(), y = b.slice().sort(); return x.length === y.length && x.every((k, i) => k === y[i]); };
  if (exp.rows.length === act.rows.length) {
    for (const f of [normA, normB]) {
      const ek = keys(exp.rows, f), ak = keys(act.rows, f);
      if (ordered ? ek.every((k, i) => k === ak[i]) : msEq(ek, ak)) return { ok: true, lenient: f === normB };
      if (ordered && msEq(ek, ak)) return { ok: false, why: 'order', msg: '数据都对了，就是顺序不对 → 检查 ORDER BY（升降序、排序列、并列时的第二排序列）' };
    }
    const colSig = (rows, j) => rows.map(r => normB(r[j])).sort().join('|');
    const es = exp.cols.map((_, j) => colSig(exp.rows, j)), as = act.cols.map((_, j) => colSig(act.rows, j));
    if (msEq(es, as)) return { ok: false, why: 'colorder', msg: '每一列的数据都对，但列的顺序和要求的不一样 → 按题目要求的顺序写 SELECT 的列' };
    return { ok: false, why: 'values', msg: '行数对了，但有些值不一样 → 对比一下下面的期望结果' };
  }
  const ek = keys(exp.rows, normB), ak = keys(act.rows, normB);
  const de = dedupe(act.rows.map(r => [r.map(normB).join('\u0001')])).map(r => r[0]);
  if (act.rows.length > exp.rows.length && msEq(de, ek)) return { ok: false, why: 'dup', msg: `你的结果有重复行（${act.rows.length} 行，去重后正好是期望的 ${exp.rows.length} 行）→ 少了 DISTINCT？或者 JOIN 把行「复制」了？` };
  const bag = new Map(); ek.forEach(k => bag.set(k, (bag.get(k) || 0) + 1));
  let inExp = 0; ak.forEach(k => { const c = bag.get(k) || 0; if (c > 0) { inExp++; bag.set(k, c - 1); } });
  if (act.rows.length < exp.rows.length && inExp === act.rows.length) return { ok: false, why: 'missing', msg: `少了 ${exp.rows.length - act.rows.length} 行（期望 ${exp.rows.length} 行）→ 筛选条件太严了？还是 LEFT JOIN 写成了 JOIN？` };
  if (act.rows.length > exp.rows.length && inExp === exp.rows.length) return { ok: false, why: 'extra', msg: `多了 ${act.rows.length - exp.rows.length} 行（期望 ${exp.rows.length} 行）→ 是不是少了筛选条件？` };
  return { ok: false, why: 'rows', msg: `行数不对：期望 ${exp.rows.length} 行，你的结果是 ${act.rows.length} 行` };
}

/* 语法高亮 */
const HLK = new Set('SELECT FROM WHERE GROUP BY HAVING ORDER LIMIT OFFSET AS AND OR NOT IN IS NULL LIKE ILIKE BETWEEN CASE WHEN THEN ELSE END JOIN INNER LEFT RIGHT FULL OUTER CROSS ON USING UNION ALL INTERSECT EXCEPT DISTINCT WITH RECURSIVE ASC DESC NULLS FIRST LAST EXISTS OVER PARTITION ROWS RANGE UNBOUNDED PRECEDING FOLLOWING CURRENT ROW INSERT INTO VALUES UPDATE SET DELETE CREATE TABLE DROP VIEW INDEX PRIMARY KEY FOREIGN REFERENCES TRUNCATE ALTER ADD COLUMN DEFAULT UNIQUE INTERVAL DAY MONTH YEAR WEEK TRUE FALSE FILTER WITHIN SEPARATOR'.split(' '));
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function highlight(sql) {
  let o = '', i = 0; const s = String(sql), n = s.length;
  while (i < n) {
    const c = s[i];
    if (c === '-' && s[i + 1] === '-') { const j = s.indexOf('\n', i); const e = j < 0 ? n : j; o += `<span class="hc">${esc(s.slice(i, e))}</span>`; i = e; continue; }
    if (c === "'" || c === '‘') { let j = i + 1; while (j < n && s[j] !== "'" && s[j] !== '’') j++; j = Math.min(n, j + 1); o += `<span class="hs">${esc(s.slice(i, j))}</span>`; i = j; continue; }
    if (/[0-9]/.test(c) && !/[A-Za-z_]/.test(s[i - 1] || '')) { let j = i; while (j < n && /[0-9.]/.test(s[j])) j++; o += `<span class="hn">${esc(s.slice(i, j))}</span>`; i = j; continue; }
    if (/[A-Za-z_]/.test(c)) { let j = i; while (j < n && /[A-Za-z0-9_]/.test(s[j])) j++; const w = s.slice(i, j), u = w.toUpperCase(); let k = j; while (k < n && s[k] === ' ') k++; if (HLK.has(u) && !(s[k] === '(' && (u === 'LEFT' || u === 'RIGHT'))) o += `<span class="hk">${esc(w)}</span>`; else if (s[k] === '(') o += `<span class="hf">${esc(w)}</span>`; else o += esc(w); i = j; continue; }
    o += esc(c); i++;
  }
  return o;
}
/* 骨架提示：保留关键字和函数，其余挖空 */
function skeleton(sql) {
  let toks; try { const w = []; toks = tokenize(normalizeSrc(sql, w)); } catch (e) { return sql; }
  const out = []; let prevKw = '';
  for (let i = 0; i < toks.length - 1; i++) {
    const t = toks[i], nx = toks[i + 1];
    if (t.t === 'id' && (HLK.has(t.u) || (nx.t === 'op' && nx.v === '('))) { out.push(t.v); prevKw = t.u; continue; }
    if (t.t === 'op') { if (t.v === '.' ) { continue; } out.push(t.v); continue; }
    if (t.t === 'id' && (prevKw === 'FROM' || prevKw === 'JOIN') && !(toks[i - 1] && toks[i - 1].t === 'id' && !HLK.has(toks[i - 1].u))) { out.push(t.v); continue; }
    if (out[out.length - 1] === '___') continue;
    if (toks[i - 1] && toks[i - 1].t === 'op' && toks[i - 1].v === '.' && out[out.length - 1] === '___') continue;
    out.push('___');
  }
  return out.join(' ').replace(/ ([,)])/g, '$1').replace(/\( /g, '(').replace(/ \(/g, (m, off, str) => /[A-Za-z_]$/.test(str.slice(0, off)) && !/\b(AS|IN|OVER|FROM|JOIN|EXISTS)$/i.test(str.slice(0, off)) ? '(' : ' (');
}
/* 把 SQL 按子句切成积木块（用于拼图模式） */
function splitClauses(sql) {
  const s = String(sql).replace(/\s+/g, ' ').trim();
  const kws = ['WITH', 'SELECT', 'FROM', 'WHERE', 'GROUP BY', 'HAVING', 'ORDER BY', 'LIMIT', 'LEFT JOIN', 'RIGHT JOIN', 'FULL JOIN', 'INNER JOIN', 'CROSS JOIN', 'JOIN', 'UNION ALL', 'UNION', 'AND'];
  const parts = []; let cur = '', depth = 0, stack = [], i = 0;
  const upper = s.toUpperCase();
  while (i < s.length) {
    const c = s[i];
    if (c === "'") { let j = s.indexOf("'", i + 1); if (j < 0) j = s.length - 1; cur += s.slice(i, j + 1); i = j + 1; continue; }
    if (c === '(') { const before = cur.trimEnd(); stack.push(/[A-Za-z_]$/.test(before) && !/\b(AS|IN|FROM|JOIN|EXISTS)$/i.test(before) ? 'f' : 'g'); cur += c; i++; continue; }
    if (c === ')') { stack.pop(); cur += c; i++; continue; }
    const inFunc = stack.includes('f');
    if (!inFunc && (i === 0 || /\s/.test(s[i - 1]))) {
      const kw = kws.find(k => upper.startsWith(k, i) && !/[A-Za-z0-9_]/.test(s[i + k.length] || ''));
      if (kw && cur.trim() && !(kw === 'JOIN' && /\b(LEFT|RIGHT|FULL|INNER|CROSS)\s*$/i.test(cur)) && !(kw === 'AND' && (/BETWEEN\s+\S+\s*$/i.test(cur) || stack.length > 0 || !/\b(WHERE|HAVING|ON)\b/i.test(cur)))) { parts.push(cur.trim()); cur = ''; }
    }
    if (c === ',' && !inFunc && stack.length === 0 && /^SELECT/i.test(cur.trim()) && cur.length > 45) { cur += c; parts.push(cur.trim()); cur = ''; i++; continue; }
    cur += c; i++;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

return { Database, SqlError, compare, highlight, skeleton, splitClauses, tablesIn, fmt, esc, parseOnly, GAME_TODAY };
})();
