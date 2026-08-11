'use strict';
const $ = s => document.querySelector(s);

const DEFAULT_TEMPLATE =
`#include <bits/stdc++.h>
using namespace std;

int main() {
    // 在这里编写你的代码

    return 0;
}
`;

let problems = [];
let current = null;
let groupStore = {version:1, groups:[]};
let activeGroupId = localStorage.getItem('active_problem_group') || '';
let managerGroupId = '';
let groupSaveHandle = null;
let deleteArmed = false;

/* =========================================================
 *  代码编辑器引擎：行号 + 语法高亮 + 智能缩进 + 括号补全
 * ========================================================= */
const ta = $('#code'), hl = $('#hl'), gutter = $('#gutter');

const CPP_KEYWORDS = new Set(('alignas alignof and asm auto bool break case catch char char16_t char32_t class '+
'const constexpr const_cast continue decltype default delete do double dynamic_cast else enum explicit export '+
'extern false float for friend goto if inline int long mutable namespace new noexcept nullptr operator or '+
'private protected public register reinterpret_cast return short signed sizeof static static_cast struct switch '+
'template this throw true try typedef typeid typename union unsigned using virtual void volatile wchar_t while '+
'string vector map set pair queue stack deque priority_queue unordered_map unordered_set cin cout endl std '+
'size_t make_pair push_back sort swap min max abs').split(/\s+/));

function escapeHtml(s){return s.replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));}

// 语法高亮：先转义，再按 注释/字符串/预处理/数字/标识符 分词着色
function highlight(src){
  let out = '';
  const n = src.length;
  let i = 0;
  const push = (cls, text) => { out += cls ? `<span class="${cls}">${escapeHtml(text)}</span>` : escapeHtml(text); };
  while(i < n){
    const c = src[i];
    // 行注释
    if(c==='/' && src[i+1]==='/'){ let j=i+2; while(j<n && src[j]!=='\n') j++; push('tok-com', src.slice(i,j)); i=j; continue; }
    // 块注释
    if(c==='/' && src[i+1]==='*'){ let j=i+2; while(j<n && !(src[j]==='*'&&src[j+1]==='/')) j++; j=Math.min(n,j+2); push('tok-com', src.slice(i,j)); i=j; continue; }
    // 字符串 / 字符
    if(c==='"' || c==="'"){ let j=i+1; while(j<n && src[j]!==c){ if(src[j]==='\\') j++; j++; } j=Math.min(n,j+1); push('tok-str', src.slice(i,j)); i=j; continue; }
    // 预处理指令
    if(c==='#'){ let j=i+1; while(j<n && /[a-zA-Z]/.test(src[j])) j++; push('tok-pre', src.slice(i,j)); i=j; continue; }
    // 数字
    if(/[0-9]/.test(c)){ let j=i; while(j<n && /[0-9a-fA-FxX.]/.test(src[j])) j++; push('tok-num', src.slice(i,j)); i=j; continue; }
    // 标识符 / 关键字
    if(/[A-Za-z_]/.test(c)){ let j=i; while(j<n && /[A-Za-z0-9_]/.test(src[j])) j++; const w=src.slice(i,j);
      push(CPP_KEYWORDS.has(w) ? 'tok-key' : '', w); i=j; continue; }
    // 其他
    push('', c); i++;
  }
  return out;
}

function refresh(){
  const v = ta.value;
  hl.innerHTML = highlight(v) + '\n';           // 末尾补行，保证最后一行有高度
  const lines = v.split('\n').length;
  let g = '';
  for(let k=1;k<=lines;k++) g += k + (k<lines?'\n':'');
  gutter.textContent = g;
  syncScroll();
}
function syncScroll(){ const pre = hl.parentElement;
  pre.scrollTop = ta.scrollTop; pre.scrollLeft = ta.scrollLeft;
  gutter.scrollTop = ta.scrollTop; }

// 用 execCommand 插入，保留原生撤销栈
function insert(text){ ta.focus(); document.execCommand('insertText', false, text); }
function setCaret(p){ ta.selectionStart = ta.selectionEnd = p; }
function lineStartOf(pos){ return ta.value.lastIndexOf('\n', pos-1)+1; }
function curIndent(pos){ const ls=lineStartOf(pos); const line=ta.value.slice(ls,pos); return (line.match(/^[ \t]*/)||[''])[0]; }

const OPEN={'(' :')','[':']','{':'}'}, CLOSE=new Set([')',']','}']), QUOTES=new Set(['"',"'"]);

ta.addEventListener('keydown', e=>{
  const s = ta.selectionStart, en = ta.selectionEnd, v = ta.value;

  // F9 运行 / Ctrl+Enter 评测
  if(e.key==='F9'){ e.preventDefault(); runCode(); return; }
  if((e.ctrlKey||e.metaKey) && e.key==='Enter'){ e.preventDefault(); runJudge(); return; }

  // Tab / Shift+Tab
  if(e.key==='Tab'){
    e.preventDefault();
    const multiline = v.slice(s,en).indexOf('\n')>=0;
    if(!multiline && !e.shiftKey){ insert('    '); return; }
    // 批量缩进/取消缩进选中的整行
    const from = lineStartOf(s);
    let to = en; if(to>from && v[to-1]==='\n') to--;
    to = v.indexOf('\n', to); if(to<0) to=v.length;
    const block = v.slice(from,to);
    let changed;
    if(e.shiftKey){ changed = block.replace(/^( {1,4}|\t)/gm,''); }
    else { changed = block.replace(/^/gm,'    '); }
    ta.selectionStart=from; ta.selectionEnd=to;
    insert(changed);
    ta.selectionStart=from; ta.selectionEnd=from+changed.length;   // 保持整块选中
    return;
  }

  // Enter 智能缩进
  if(e.key==='Enter' && s===en){
    const indent = curIndent(s);
    const before = v[s-1], after = v[s];
    if(before==='{'){
      e.preventDefault();
      if(after==='}'){ insert('\n'+indent+'    '+'\n'+indent); setCaret(s+1+indent.length+4); }
      else { insert('\n'+indent+'    '); }
      return;
    }
    e.preventDefault(); insert('\n'+indent); return;
  }

  // 括号 / 引号 自动补全
  if(OPEN[e.key]){
    e.preventDefault();
    const sel = v.slice(s,en);
    if(sel){ insert(e.key+sel+OPEN[e.key]); ta.selectionStart=s+1; ta.selectionEnd=s+1+sel.length; }
    else { insert(e.key+OPEN[e.key]); setCaret(s+1); }
    return;
  }
  if(QUOTES.has(e.key) && s===en){
    if(v[s]===e.key){ e.preventDefault(); setCaret(s+1); return; }   // 跳过右引号
    e.preventDefault(); insert(e.key+e.key); setCaret(s+1); return;
  }
  if(CLOSE.has(e.key) && s===en && v[s]===e.key){                    // 跳过右括号
    e.preventDefault(); setCaret(s+1); return;
  }
  // Backspace：成对删除空括号/引号
  if(e.key==='Backspace' && s===en && s>0){
    const b=v[s-1], a=v[s];
    if((OPEN[b] && OPEN[b]===a) || (QUOTES.has(b) && a===b)){
      e.preventDefault(); ta.selectionStart=s-1; ta.selectionEnd=s+1; insert(''); return;
    }
  }
});

ta.addEventListener('input', ()=>{ refresh(); scheduleSave(); });
ta.addEventListener('scroll', syncScroll);

/* 代码保存：本地即时 + 硬盘文件（防丢，换浏览器/清缓存/换端口都不丢） */
let _saveHandle=null;
function postCode(id, code){
  fetch('/api/savecode', {method:'POST', headers:{'Content-Type':'application/x-www-form-urlencoded'},
    body:'problem='+encodeURIComponent(id)+'&code='+encodeURIComponent(code)}).catch(()=>{});
}
function scheduleSave(){
  if(current==null) return;
  localStorage.setItem('code_'+current, ta.value);   // 即时本地兜底
  clearTimeout(_saveHandle);
  const id=current, code=ta.value;
  _saveHandle=setTimeout(()=>postCode(id, code), 600); // 停手 0.6s 后写入硬盘
}
function flushSave(){    // 立即落盘（切题 / 关页面前）
  if(current==null) return;
  clearTimeout(_saveHandle);
  localStorage.setItem('code_'+current, ta.value);
  postCode(current, ta.value);
}
window.addEventListener('beforeunload', ()=>{
  if(current==null) return;
  localStorage.setItem('code_'+current, ta.value);
  try{ navigator.sendBeacon('/api/savecode', new URLSearchParams({problem:current, code:ta.value})); }catch(e){}
});

/* =========================================================
 *  题面 Markdown 渲染
 * ========================================================= */
function renderMath(source, display=false){
  let body=escapeHtml(source.trim());

  // 常见 LaTeX 命令。题面离线运行，因此在项目内直接完成轻量渲染。
  body=body.replace(/\\(?:left|right)\b/g,'')
    .replace(/\\(?:,|:|;|!)\s*/g,' ')
    .replace(/\\quad\b/g,'　').replace(/\\qquad\b/g,'　　');

  // 简单分数、根号和正文；循环几次以兼容少量嵌套写法。
  for(let i=0;i<4;i++){
    const before=body;
    body=body
      .replace(/\\frac\s*\{([^{}]+)\}\s*\{([^{}]+)\}/g,'<span class="math-frac"><span>$1</span><span>$2</span></span>')
      .replace(/\\sqrt\s*\{([^{}]+)\}/g,'<span class="math-sqrt">√<span>$1</span></span>')
      .replace(/\\text\s*\{([^{}]*)\}/g,'<span class="math-text">$1</span>');
    if(body===before) break;
  }

  const symbols={
    le:'≤',leq:'≤',ge:'≥',geq:'≥',ne:'≠',neq:'≠',approx:'≈',equiv:'≡',
    times:'×',div:'÷',pm:'±',mp:'∓',cdot:'·',cdots:'⋯',ldots:'…',dots:'…',
    infty:'∞',in:'∈',notin:'∉',subset:'⊂',subseteq:'⊆',supset:'⊃',supseteq:'⊇',
    cup:'∪',cap:'∩',to:'→',rightarrow:'→',leftarrow:'←',Rightarrow:'⇒',Leftarrow:'⇐',
    sum:'Σ',prod:'Π',forall:'∀',exists:'∃',because:'∵',therefore:'∴',angle:'∠',degree:'°',
    alpha:'α',beta:'β',gamma:'γ',delta:'δ',epsilon:'ε',theta:'θ',lambda:'λ',mu:'μ',
    pi:'π',rho:'ρ',sigma:'σ',phi:'φ',omega:'ω'
  };
  const operators=new Set(['min','max','gcd','lcm','log','ln','sin','cos','tan','mod']);
  body=body.replace(/\\([A-Za-z]+)\b/g,(all,name)=>{
    if(Object.prototype.hasOwnProperty.call(symbols,name)) return symbols[name];
    if(operators.has(name)) return `<span class="math-op">${name}</span>`;
    return name;
  });

  body=body
    .replace(/_\{([^{}]+)\}/g,'<sub>$1</sub>')
    .replace(/_([A-Za-z0-9])/g,'<sub>$1</sub>')
    .replace(/\^\{([^{}]+)\}/g,'<sup>$1</sup>')
    .replace(/\^([A-Za-z0-9+-]+)/g,'<sup>$1</sup>')
    .replace(/[{}]/g,'');

  return display
    ? `<div class="math-block" role="math">${body}</div>`
    : `<span class="math-inline" role="math">${body}</span>`;
}

function renderMarkdown(md){
  const lines = md.replace(/\r/g,'').split('\n');
  let html='', inCode=false, inMath=false, mathLines=[], listType='';
  const esc = s=>s.replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));
  const inline = s=>{
    const held=[];
    const hold=content=>`\u0001${held.push(content)-1}\u0002`;
    let text=s
      .replace(/`([^`]+)`/g,(_,code)=>hold('<code>'+esc(code)+'</code>'))
      .replace(/\$([^$\n]+)\$/g,(_,math)=>hold(renderMath(math)));
    text=esc(text).replace(/\*\*([^*]+)\*\*/g,'<b>$1</b>');
    return text.replace(/\u0001(\d+)\u0002/g,(_,index)=>held[Number(index)]);
  };
  const closeList=()=>{ if(listType){ html+=`</${listType}>`; listType=''; } };
  const cells=s=>{
    let t=s.trim(); if(t.startsWith('|')) t=t.slice(1); if(t.endsWith('|')) t=t.slice(0,-1);
    return t.split('|').map(x=>x.trim());
  };
  const tableDivider=s=>{ const c=cells(s); return c.length>0&&c.every(x=>/^:?-{3,}:?$/.test(x)); };
  for(let i=0;i<lines.length;i++){
    const raw=lines[i];
    const trimmed=raw.trim();
    if(raw.trim().startsWith('```')){
      closeList();
      if(!inCode){html+='<pre><code>';inCode=true;} else {html+='</code></pre>';inCode=false;}
      continue;
    }
    if(inCode){ html+=esc(raw)+'\n'; continue; }

    // 支持单行和多行的 $$...$$ 独立公式。
    if(inMath){
      if(trimmed.endsWith('$$')){
        mathLines.push(trimmed.slice(0,-2));
        html+=renderMath(mathLines.join(' '),true); inMath=false; mathLines=[];
      }else mathLines.push(raw);
      continue;
    }
    if(trimmed.startsWith('$$')){
      closeList();
      const content=trimmed.slice(2);
      if(content.endsWith('$$')) html+=renderMath(content.slice(0,-2),true);
      else { inMath=true; mathLines=[content]; }
      continue;
    }

    // Markdown 表格：表头下一行必须是 --- / :---: 分隔行。
    if(raw.includes('|') && i+1<lines.length && tableDivider(lines[i+1])){
      closeList();
      html+='<div class="table-wrap"><table><thead><tr>'+cells(raw).map(x=>'<th>'+inline(x)+'</th>').join('')+'</tr></thead><tbody>';
      i+=2;
      while(i<lines.length && lines[i].trim() && lines[i].includes('|')){
        html+='<tr>'+cells(lines[i]).map(x=>'<td>'+inline(x)+'</td>').join('')+'</tr>'; i++;
      }
      html+='</tbody></table></div>'; i--;
      continue;
    }

    const unordered=/^\s*[-*]\s+/.test(raw), ordered=/^\s*\d+\.\s+/.test(raw);
    if(unordered||ordered){
      const wanted=ordered?'ol':'ul';
      if(listType!==wanted){ closeList(); listType=wanted; html+=`<${wanted}>`; }
      html+='<li>'+inline(raw.replace(ordered?/^\s*\d+\.\s+/:/^\s*[-*]\s+/,''))+'</li>';
      continue;
    }
    closeList();
    if(/^#\s+/.test(raw)) html+='<h1>'+inline(raw.slice(2))+'</h1>';
    else if(/^##\s+/.test(raw)) html+='<h2>'+inline(raw.slice(3))+'</h2>';
    else if(/^###\s+/.test(raw)) html+='<h3>'+inline(raw.slice(4))+'</h3>';
    else if(raw.trim()==='') html+='';
    else html+='<p>'+inline(raw)+'</p>';
  }
  if(inCode) html+='</code></pre>';
  if(inMath) html+=renderMath(mathLines.join(' '),true);
  closeList();
  return html;
}

/* 给题面里每个样例代码块加一个一键复制按钮 */
const COPY_SVG='<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
const CHECK_SVG='<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';
async function copyText(text){
  try{ await navigator.clipboard.writeText(text); return true; }
  catch(e){
    const t=document.createElement('textarea'); t.value=text; t.style.position='fixed'; t.style.opacity='0';
    document.body.appendChild(t); t.select();
    let ok=false; try{ ok=document.execCommand('copy'); }catch(_){}
    document.body.removeChild(t); return ok;
  }
}
function labelBefore(el){   // 代码块前最近的一段文字（如“输入：”“输出：”）
  let n=el.previousElementSibling;
  while(n){ const t=(n.textContent||'').trim(); if(t) return t; n=n.previousElementSibling; }
  return '';
}
function addCopyButtons(){
  document.querySelectorAll('#statement .md pre').forEach(pre=>{
    // 只给“输入样例”加复制按钮；输出样例、解释块等不加
    if(!/输入/.test(labelBefore(pre))) return;
    const code=pre.querySelector('code');
    const text=(code?code.textContent:pre.textContent).replace(/\s+$/,'');
    const wrap=document.createElement('div'); wrap.className='pre-wrap';
    pre.parentNode.insertBefore(wrap, pre); wrap.appendChild(pre);
    const btn=document.createElement('button'); btn.type='button'; btn.className='copy-btn'; btn.title='复制输入';
    const reset=()=>{ btn.classList.remove('done'); btn.innerHTML=COPY_SVG+'<span>复制</span>'; };
    reset();
    btn.addEventListener('click', async ()=>{
      const ok=await copyText(text);
      btn.classList.add('done'); btn.innerHTML=CHECK_SVG+'<span>'+(ok?'已复制':'复制失败')+'</span>';
      setTimeout(reset, 1400);
    });
    wrap.appendChild(btn);
  });
}

/* =========================================================
 *  题目列表 / 选择
 * ========================================================= */
async function loadProblems(){
  try{
    const responses=await Promise.all([fetch('/api/problems'),fetch('/api/groups')]);
    problems=responses[0].ok ? await responses[0].json() : [];
    const rawGroups=responses[1].ok ? await responses[1].json() : null;
    groupStore=normalizeGroupStore(rawGroups);
  }catch(e){ problems=[]; groupStore={version:1,groups:[]}; }
  if(activeGroupId && !groupStore.groups.some(g=>g.id===activeGroupId)) activeGroupId='';
  renderGroupNav();
  renderList();
}

function normalizeGroupStore(raw){
  const valid=new Set(problems.map(p=>p.id)), seen=new Set(), groups=[];
  const source=raw&&Array.isArray(raw.groups) ? raw.groups : [];
  source.forEach((g,i)=>{
    let id=String(g&&g.id||`group-${i+1}`).replace(/[^a-zA-Z0-9_-]/g,'-').slice(0,64);
    if(!id||seen.has(id)) id=`group-${Date.now().toString(36)}-${i}`;
    const name=String(g&&g.name||'').trim().slice(0,30);
    if(!name) return;
    seen.add(id);
    const ids=[...new Set(Array.isArray(g.problemIds)?g.problemIds.map(String):[])].filter(x=>valid.has(x));
    groups.push({id,name,problemIds:ids});
  });
  return {version:1,groups};
}
function activeGroup(){ return groupStore.groups.find(g=>g.id===activeGroupId)||null; }
function managerGroup(){ return groupStore.groups.find(g=>g.id===managerGroupId)||null; }

function renderGroupNav(){
  const nav=$('#group-nav'); nav.innerHTML='';
  const addButton=(id,name,count,isAll=false)=>{
    const b=document.createElement('button'); b.type='button'; b.className='scope-item';
    b.classList.toggle('active',id===activeGroupId); b.setAttribute('aria-current',id===activeGroupId?'page':'false');
    b.innerHTML=`<span class="scope-icon">${isAll?'ALL':String(groupStore.groups.findIndex(g=>g.id===id)+1).padStart(2,'0')}</span><span class="scope-name">${escapeHtml(name)}</span><span class="scope-count">${count}</span>`;
    b.addEventListener('click',()=>{ activeGroupId=id; localStorage.setItem('active_problem_group',id); renderGroupNav(); renderList(); });
    nav.appendChild(b);
  };
  addButton('','全部题目',problems.length,true);
  groupStore.groups.forEach(g=>addButton(g.id,g.name,g.problemIds.length));
}
function renderList(){
  const q = ($('#search').value||'').trim().toLowerCase();
  const selected=activeGroup(), allowed=selected?new Set(selected.problemIds):null;
  const ul=$('#plist'); ul.innerHTML='';
  if(!problems.length){ ul.innerHTML='<li class="no-result">题库为空</li>'; return; }
  let shown=0;
  problems.forEach((p,i)=>{
    const idx=String(i+1).padStart(2,'0');
    const hay=(idx+' '+(i+1)+' '+p.title+' '+p.id+' '+(p.group||'')).toLowerCase();
    if((allowed&&!allowed.has(p.id))||(q&&!hay.includes(q))) return;
    shown++;
    const li=document.createElement('li'); li.dataset.id=p.id; li.classList.toggle('active',p.id===current);
    const solved=localStorage.getItem('ac_'+p.id)==='1';
    li.innerHTML=`<button type="button" class="problem-row" aria-current="${p.id===current?'true':'false'}"><span class="idx">${idx}</span><span class="problem-copy"><span class="t">${escapeHtml(p.title)}</span><span class="problem-id">${escapeHtml(p.id)}</span></span>${solved?'<span class="badge-ac" title="已通过">AC</span>':`<span class="meta">${p.cases} 点</span>`}</button>`;
    li.title=p.title;
    li.querySelector('button').addEventListener('click',()=>selectProblem(p.id));
    ul.appendChild(li);
  });
  const label=activeGroup();
  $('#list-label').textContent=label?label.name:'全部题目';
  $('#list-count').textContent=shown+' 题';
  if(shown===0){ const li=document.createElement('li'); li.className='no-result'; li.innerHTML='<strong>没有找到题目</strong><span>'+(q?'换个关键词试试':'可在“管理分组”中加入题目')+'</span>'; ul.appendChild(li); }
}

function setGroupSaveStatus(text,state=''){
  const el=$('#group-save-status'); el.textContent=text; el.className='save-status '+state;
}
function scheduleGroupSave(){
  clearTimeout(groupSaveHandle); setGroupSaveStatus('正在记录修改…','saving');
  groupSaveHandle=setTimeout(saveGroups,350);
}
async function saveGroups(){
  try{
    const r=await fetch('/api/groups',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:'data='+encodeURIComponent(JSON.stringify(groupStore))});
    if(!r.ok) throw new Error('save failed');
    setGroupSaveStatus('已自动保存到本机','saved');
  }catch(e){ setGroupSaveStatus('保存失败，请确认判题服务正在运行','error'); }
}
function renderManagerGroups(){
  const box=$('#manager-group-list'); box.innerHTML=''; $('#group-total').textContent=groupStore.groups.length+' 个';
  groupStore.groups.forEach(g=>{
    const b=document.createElement('button'); b.type='button'; b.className='manager-group'; b.classList.toggle('active',g.id===managerGroupId);
    b.innerHTML=`<span>${escapeHtml(g.name)}</span><small>${g.problemIds.length} 题</small>`;
    b.addEventListener('click',()=>{ managerGroupId=g.id; deleteArmed=false; renderGroupManager(); }); box.appendChild(b);
  });
}
function filteredManagerProblems(){
  const q=($('#group-problem-search').value||'').trim().toLowerCase();
  return problems.filter((p,i)=>!q||(String(i+1)+' '+p.id+' '+p.title).toLowerCase().includes(q));
}
function renderManagerProblemList(){
  const g=managerGroup(), box=$('#group-problem-list'); box.innerHTML=''; if(!g) return;
  const selected=new Set(g.problemIds), list=filteredManagerProblems();
  list.forEach(p=>{
    const i=problems.findIndex(x=>x.id===p.id), label=document.createElement('label'); label.className='member-row';
    label.innerHTML=`<input type="checkbox" ${selected.has(p.id)?'checked':''}><span class="custom-check"></span><span class="member-index">${String(i+1).padStart(2,'0')}</span><span class="member-copy"><strong>${escapeHtml(p.title)}</strong><small>${escapeHtml(p.id)} · ${p.cases} 个测试点</small></span>`;
    label.querySelector('input').addEventListener('change',e=>{
      const ids=new Set(g.problemIds); e.target.checked?ids.add(p.id):ids.delete(p.id); g.problemIds=[...ids];
      $('#group-member-count').textContent='已选 '+g.problemIds.length+' 题'; renderManagerGroups(); renderGroupNav(); renderList(); scheduleGroupSave();
    }); box.appendChild(label);
  });
  if(!list.length) box.innerHTML='<div class="member-empty">没有匹配的题目</div>';
}
function renderGroupManager(){
  renderManagerGroups(); const g=managerGroup(), has=!!g;
  $('#manager-editor').hidden=!has; $('#manager-empty').hidden=has;
  if(!g) return;
  $('#group-name').value=g.name; $('#group-member-count').textContent='已选 '+g.problemIds.length+' 题';
  const del=$('#btn-delete-group'); del.textContent=deleteArmed?'再次点击确认删除':'删除分组'; del.classList.toggle('armed',deleteArmed);
  renderManagerProblemList();
}
function openGroupManager(){
  managerGroupId=(activeGroup()||groupStore.groups[0]||{}).id||''; deleteArmed=false;
  $('#group-modal').hidden=false; document.body.classList.add('modal-open'); renderGroupManager();
  setTimeout(()=>$(managerGroupId?'#group-name':'#new-group-name').focus(),0);
}
function closeGroupManager(){ $('#group-modal').hidden=true; document.body.classList.remove('modal-open'); $('#btn-groups').focus(); }

$('#btn-groups').addEventListener('click',openGroupManager);
document.querySelectorAll('[data-close-groups]').forEach(b=>b.addEventListener('click',closeGroupManager));
$('#group-modal').addEventListener('mousedown',e=>{ if(e.target===$('#group-modal')) closeGroupManager(); });
$('#new-group-form').addEventListener('submit',e=>{
  e.preventDefault(); const input=$('#new-group-name'), name=input.value.trim();
  if(!name){ setGroupSaveStatus('请先填写分组名称','error'); input.focus(); return; }
  if(groupStore.groups.some(g=>g.name===name)){ setGroupSaveStatus('已经有同名分组了','error'); input.select(); return; }
  const id='group-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,6);
  groupStore.groups.push({id,name:name.slice(0,30),problemIds:[]}); managerGroupId=id; input.value=''; scheduleGroupSave(); renderGroupManager(); $('#group-name').focus();
});
$('#group-name').addEventListener('change',e=>{
  const g=managerGroup(), name=e.target.value.trim(); if(!g) return;
  if(!name||groupStore.groups.some(x=>x.id!==g.id&&x.name===name)){ e.target.value=g.name; setGroupSaveStatus(!name?'分组名称不能为空':'已经有同名分组了','error'); return; }
  g.name=name.slice(0,30); renderManagerGroups(); renderGroupNav(); renderList(); scheduleGroupSave();
});
$('#group-problem-search').addEventListener('input',renderManagerProblemList);
$('#btn-select-all').addEventListener('click',()=>{
  const g=managerGroup(); if(!g) return; const ids=new Set(g.problemIds); filteredManagerProblems().forEach(p=>ids.add(p.id)); g.problemIds=[...ids]; renderGroupManager(); renderGroupNav(); renderList(); scheduleGroupSave();
});
$('#btn-clear-group').addEventListener('click',()=>{
  const g=managerGroup(); if(!g||!g.problemIds.length) return; g.problemIds=[]; renderGroupManager(); renderGroupNav(); renderList(); scheduleGroupSave();
});
$('#btn-delete-group').addEventListener('click',()=>{
  const g=managerGroup(); if(!g) return;
  if(!deleteArmed){ deleteArmed=true; renderGroupManager(); return; }
  groupStore.groups=groupStore.groups.filter(x=>x.id!==g.id); if(activeGroupId===g.id){ activeGroupId=''; localStorage.setItem('active_problem_group',''); }
  managerGroupId=(groupStore.groups[0]||{}).id||''; deleteArmed=false; renderGroupManager(); renderGroupNav(); renderList(); scheduleGroupSave();
});
async function selectProblem(id){
  flushSave();          // 先把上一题的代码落盘
  current=id;
  renderTimer();        // 显示这一题的计时按钮状态
  document.querySelectorAll('.plist li').forEach(li=>{
    const selected=li.dataset.id===id; li.classList.toggle('active',selected);
    const row=li.querySelector('.problem-row'); if(row) row.setAttribute('aria-current',selected?'true':'false');
  });
  const p=problems.find(x=>x.id===id);
  $('#btn-judge').disabled=false;
  // 载入代码：优先硬盘保存的，其次浏览器本地，最后默认模板
  let code=null;
  try{ const r=await fetch('/api/loadcode?id='+encodeURIComponent(id)); if(r.ok){ const t=await r.text(); if(t!=='') code=t; } }catch(e){}
  if(code==null){ const s=localStorage.getItem('code_'+id); code = s!=null ? s : DEFAULT_TEMPLATE; }
  if(current!==id) return;        // 期间又切了题就放弃
  ta.value=code; localStorage.setItem('code_'+id, code); refresh();
  let md='（本题暂无题面说明）';
  try{ md=await (await fetch('/api/statement?id='+encodeURIComponent(id))).text(); }catch(e){}
  if(current!==id) return;
  const effective=p.effective_time_limit||p.time_limit;
  const timeText=effective===p.time_limit ? `${p.time_limit} ms` : `${p.time_limit} ms（本机有效 ${effective} ms）`;
  $('#statement').innerHTML=`<h1>${escapeHtml(p.title)}</h1>
    <div class="lim">时间限制 ${timeText}　·　内存限制 ${formatMemory(p.memory_limit)}　·　测试点 ${p.cases} 个</div>
    <div class="md">${renderMarkdown(md)}</div>`;
  addCopyButtons();
  $('#result').innerHTML='<span class="hint">点「✓ 提交评测」跑全部测试点（Ctrl+Enter）。</span>';
}

/* 常见 Windows 崩溃码 → 人话提示 */
function crashHint(code){
  const u = code>>>0;
  const M = {
    0xC00000FD:'栈溢出：递归太深，或数组下标越界写入（本地正常、别的电脑崩溃，多半是数组开小了/下标越界）',
    0xC0000005:'访问越界：数组下标越界、使用了空指针或野指针',
    0xC0000094:'整数除以 0',
    0xC000001D:'非法指令：常由除以 0 或未定义行为在 -O2 优化下触发',
    0xC0000409:'栈被破坏：通常是数组越界写坏了相邻内存',
    0xC000041D:'运行中触发了异常',
    0x00000005:'内存访问被拒绝'
  };
  return M[u] || '';
}

function formatMemory(kb){
  const n=Number(kb)||0;
  if(n<=0) return '—';
  if(n<1024) return `${Math.round(n)} KB`;
  const mb=n/1024;
  return `${mb>=100?Math.round(mb):mb.toFixed(1)} MB`;
}

/* =========================================================
 *  编译运行（自测）
 * ========================================================= */
async function runCode(){
  switchTab('run');
  const out=$('#run-output'), meta=$('#run-meta');
  out.innerHTML='<span class="hint"><span class="spinner"></span> 正在编译并运行…</span>'; meta.textContent='';
  let d;
  try{
    const body='code='+encodeURIComponent(ta.value)+'&stdin='+encodeURIComponent($('#stdin').value);
    d=await (await fetch('/api/run',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body})).json();
  }catch(e){ out.innerHTML='<span class="err">运行服务连接失败，请确认判题服务窗口仍在运行。</span>'; return; }

  if(d.compile_ok===false){
    meta.innerHTML='<span class="bad">编译错误</span>';
    out.innerHTML='<span class="err">'+escapeHtml(d.compile_msg||'编译失败')+'</span>';
    return;
  }
  let html='';
  if(d.stdout) html+=escapeHtml(d.stdout);
  if(d.stderr) html+='<span class="err">'+(d.stdout?'\n':'')+escapeHtml(d.stderr)+'</span>';
  if(!d.stdout && !d.stderr) html='<span class="hint">（程序没有输出）</span>';
  out.innerHTML=html;
  const st = d.status;
  let tag;
  if(st==='OK') tag = `<span class="ok">正常结束</span>`;
  else if(st==='TLE') tag = `<span class="bad">超时（CPU 限 ${d.effective_time_limit||d.time_limit}ms）</span>`;
  else if(st==='MLE') tag = `<span class="bad">超出内存限制（${formatMemory(d.memory_limit)}）</span>`;
  else { const h=crashHint(d.exit_code); tag = `<span class="bad">运行错误（退出码 ${d.exit_code}）</span>`+(h?`<div class="hint" style="color:var(--coral);margin-top:4px">💡 ${h}</div>`:''); }
  meta.innerHTML = `${tag}　CPU ${d.time_ms}ms　·　墙钟 ${d.wall_ms}ms　·　峰值内存 ${formatMemory(d.memory_kb)}`;
}

/* =========================================================
 *  提交评测
 * ========================================================= */
const VNAME={AC:'通过',WA:'答案错误',TLE:'超时',MLE:'超内存',RE:'运行错误',CE:'编译错误',NO_CASE:'无测试点'};
async function runJudge(){
  if(!current) return;
  switchTab('judge');
  flushSave();
  $('#btn-judge').disabled=true;
  $('#result').innerHTML='<span class="hint"><span class="spinner"></span> 正在编译并运行测试点…</span>';
  let d;
  try{
    const body='problem='+encodeURIComponent(current)+'&code='+encodeURIComponent(ta.value);
    d=await (await fetch('/api/judge',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body})).json();
  }catch(e){ $('#result').innerHTML='<span class="hint" style="color:var(--coral)">评测服务连接失败。</span>'; $('#btn-judge').disabled=false; return; }
  renderResult(d);
  $('#btn-judge').disabled=false;
}
function renderResult(d){
  const box=$('#result');
  if(d.compile_ok===false){
    box.innerHTML=`<div class="verdict-big v-CE">编译错误 CE</div><div class="compile-err">${escapeHtml(d.compile_msg||'编译失败')}</div>`;
    return;
  }
  const v=d.verdict, allAC=v==='AC'&&d.total>0;
  if(allAC){ localStorage.setItem('ac_'+current,'1'); stopTimerOnAC(); }
  let maxT=0, maxM=0;
  const caseHtml=(d.cases||[]).map(c=>{ maxT=Math.max(maxT,c.time_ms||0); maxM=Math.max(maxM,c.memory_kb||0);
    return `<div class="case c-${c.verdict}" title="墙钟 ${c.wall_ms||0}ms"><span class="n">#${c.id}</span><span class="cv">${c.verdict}</span><span class="tm">${c.time_ms||0}ms</span><span class="mem">${formatMemory(c.memory_kb)}</span></div>`;
  }).join('');
  const diffHtml=(d.cases||[]).filter(c=>c.diff).map(c=>{
    const x=c.diff, expected=x.expected_missing?'（无此行）':escapeHtml(x.expected), actual=x.actual_missing?'（无此行）':escapeHtml(x.actual);
    return `<details class="diff-block"><summary>测试点 #${c.id}：查看第 ${x.line} 行差异</summary>
      <div class="diff-row"><span class="diff-label expected">期望</span><code>${expected||'（空行）'}</code></div>
      <div class="diff-row"><span class="diff-label actual">实际</span><code>${actual||'（空行）'}</code></div></details>`;
  }).join('');
  const configured=d.time_limit, effective=d.effective_time_limit||configured;
  const limitText=effective===configured ? `${configured} ms` : `${configured} ms，本机有效 ${effective} ms`;
  box.innerHTML=`<div><span class="verdict-big v-${v}">${VNAME[v]||v} ${v}</span>
    <span class="score">通过 ${d.passed} / ${d.total} 个测试点　·　最大 CPU ${maxT} ms（限 ${limitText}）　·　峰值内存 ${formatMemory(maxM)}（限 ${formatMemory(d.memory_limit)}）</span></div>
    <div class="cases">${caseHtml}</div>${diffHtml}`
    + (d.compile_msg?`<details><summary class="hint">编译器警告</summary><div class="compile-err">${escapeHtml(d.compile_msg)}</div></details>`:'');
  if(allAC) loadProblems().then(()=>document.querySelectorAll('.plist li').forEach(li=>li.classList.toggle('active',li.dataset.id===current)));
}

/* =========================================================
 *  Tab 切换 & 按钮绑定
 * ========================================================= */
function switchTab(name){
  document.querySelectorAll('.tab').forEach(t=>t.classList.toggle('active',t.dataset.tab===name));
  document.querySelectorAll('.tab-pane').forEach(p=>p.classList.toggle('active',p.id==='pane-'+name));
}
document.querySelectorAll('.tab').forEach(t=>t.addEventListener('click',()=>switchTab(t.dataset.tab)));
$('#btn-run').addEventListener('click', runCode);
$('#btn-judge').addEventListener('click', runJudge);
$('#btn-reset').addEventListener('click', ()=>{ ta.value=DEFAULT_TEMPLATE; refresh(); scheduleSave(); ta.focus(); });

/* =========================================================
 *  布局：可折叠侧栏 + 可拖动分隔条（尺寸持久化）
 * ========================================================= */
(function(){
  const root=document.documentElement, layout=$('#layout'),
        sp=$('#statement-pane'), bottom=$('#bottom'),
        vsplit=$('#vsplit'), hsplit=$('#hsplit'), editorPane=bottom.parentElement;

  // 载入上次的布局
  const L=JSON.parse(localStorage.getItem('layout')||'{}');
  if(L.sw) root.style.setProperty('--statement-w', L.sw+'px');
  if(L.bh) root.style.setProperty('--bottom-h', L.bh+'px');
  if(L.hidden) layout.classList.add('sidebar-hidden');

  function saveLayout(){
    localStorage.setItem('layout', JSON.stringify({
      sw: Math.round(sp.getBoundingClientRect().width),
      bh: Math.round(bottom.getBoundingClientRect().height),
      hidden: layout.classList.contains('sidebar-hidden')
    }));
  }

  function startDrag(e, axis){
    e.preventDefault();
    document.body.style.userSelect='none';
    document.body.style.cursor = axis==='x' ? 'col-resize' : 'row-resize';
    function move(ev){
      if(axis==='x'){
        const spRect=sp.getBoundingClientRect(), lay=layout.getBoundingClientRect();
        let w=ev.clientX - spRect.left;
        const maxW = lay.right - spRect.left - 386;      // 给编辑器至少留 ~380px
        w=Math.max(220, Math.min(w, maxW));
        root.style.setProperty('--statement-w', w+'px');
      }else{
        const ep=editorPane.getBoundingClientRect();
        let h=ep.bottom - ev.clientY;
        h=Math.max(110, Math.min(h, ep.height-180));     // 给编辑器至少留 ~180px
        root.style.setProperty('--bottom-h', h+'px');
      }
      syncScroll();
    }
    function up(){ document.removeEventListener('mousemove',move); document.removeEventListener('mouseup',up);
      document.body.style.userSelect=''; document.body.style.cursor=''; saveLayout(); }
    document.addEventListener('mousemove',move); document.addEventListener('mouseup',up);
  }
  vsplit.addEventListener('mousedown', e=>startDrag(e,'x'));
  hsplit.addEventListener('mousedown', e=>startDrag(e,'y'));

  function toggleSidebar(){ layout.classList.toggle('sidebar-hidden'); saveLayout(); syncScroll(); }
  $('#btn-sidebar').addEventListener('click', toggleSidebar);
  document.addEventListener('keydown', e=>{
    if((e.ctrlKey||e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase()==='b'){ e.preventDefault(); toggleSidebar(); }
  });
})();

/* =========================================================
 *  写题计时（手动秒表）：点击开始，AC 时自动停止
 *    每题状态存 localStorage：sw_<id> = {run, start, elapsed}
 * ========================================================= */
function fmt(sec){
  sec=Math.max(0,Math.floor(sec));
  const h=Math.floor(sec/3600), m=Math.floor(sec%3600/60), s=sec%60, p=n=>String(n).padStart(2,'0');
  return h>0 ? `${h}:${p(m)}:${p(s)}` : `${p(m)}:${p(s)}`;
}
function getSW(id){ try{ return JSON.parse(localStorage.getItem('sw_'+id)||'null'); }catch(e){ return null; } }
function setSW(id, v){ if(v==null) localStorage.removeItem('sw_'+id); else localStorage.setItem('sw_'+id, JSON.stringify(v)); }
function swElapsed(sw){ return sw ? (sw.run ? (Date.now()-sw.start)/1000 : sw.elapsed) : 0; }

function renderTimer(){
  const el=$('#timer'); if(!el) return;
  el.classList.remove('run','done');
  if(current==null){ el.textContent='⏱ 开始计时'; el.classList.add('paused'); return; }
  el.classList.remove('paused');
  const sw=getSW(current);
  if(!sw){ el.textContent='▶ 开始计时'; }
  else if(sw.run){ el.textContent='⏱ '+fmt(swElapsed(sw)); el.classList.add('run'); }
  else { el.textContent='✓ 用时 '+fmt(sw.elapsed); el.classList.add('done'); }
}
// 每秒刷新（仅当前题在计时时更新显示）
setInterval(()=>{ const sw=current!=null&&getSW(current); if(sw&&sw.run) renderTimer(); }, 1000);

// AC 时自动停表
function stopTimerOnAC(){
  if(current==null) return;
  const sw=getSW(current);
  if(sw&&sw.run){ setSW(current, {run:false, elapsed:swElapsed(sw)}); renderTimer(); }
}

// 点击按钮：未开始→开始；计时中→手动停止；已结束→重新开始
$('#timer').addEventListener('click', ()=>{
  if(current==null) return;
  const sw=getSW(current);
  if(!sw || !sw.run){ setSW(current, {run:true, start:Date.now()}); }        // 开始 / 重新开始
  else { setSW(current, {run:false, elapsed:swElapsed(sw)}); }               // 手动停止
  renderTimer();
});

// 搜索：题号 / 题名 模糊过滤
$('#search').addEventListener('input', renderList);
document.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&!$('#group-modal').hidden){ e.preventDefault(); closeGroupManager(); return; }
  const typing=/^(INPUT|TEXTAREA|SELECT)$/.test((e.target&&e.target.tagName)||'');
  if(e.key==='/'&&!typing&&$('#group-modal').hidden){ e.preventDefault(); $('#search').focus(); }
});

// 初始化
ta.value = DEFAULT_TEMPLATE;
refresh();
renderTimer();
loadProblems();
