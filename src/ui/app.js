import { renderToolStatus } from './tool-status.js'
import { landscape } from './sky.js'
import { renderCrewPage, renderMorningPage, tickCrew, tickMorning, h } from './crew-view.js'
import { renderNightContracts, renderSleepContracts } from './night-view.js'
import { renderHistoryPage, tickHistory } from './history-view.js'
import { TABS, TOOLS_TAB, labRun, pickMorning, resolveRoute } from './history-format.js'
import { pickCrew, queueView } from './crew-format.js'
import { attachDropdowns } from './dropdown.js'
import { drawerKey, renderDrawer } from './drawer.js'
import { isNight, pickAgent, runningNow } from './night-format.js'
import { BEAT_MS, nextCatch, pickMoments, renderMoment, renderReplay } from './replay.js'
import { zoomTo } from './stage.js'
const $ = s => document.querySelector(s)
const main = $('#main'), dialog = $('dialog')
const esc = v => String(v ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;')
const paths = {
  crew:'M21 13A9 9 0 0 1 11 3a9 9 0 1 0 10 10',
  runs:'M3 12h4l3-9 4 18 3-9h4',
  contracts:'M12 2 3.5 5.5v6Q4 18 12 22q8-4 8.5-10.5v-6z M8 12l3 3 5-6',
  reports:'M6 2h8l5 5v15H5V2z M14 2v6h5 M9 12h6 M9 16h5',
  plus:'M5 12h14 M12 5v14', right:'m9 6 6 6-6 6', arrow:'M4 12h16m-6-6 6 6-6 6',
  close:'m6 6 12 12M6 18 18 6', down:'m6 9 6 6 6-6', clock:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M12 7v5l3 2',
  sun:'M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1',
  moon:'M21 13A9 9 0 0 1 11 3a9 9 0 1 0 10 10',
  check:'m5 12 4 4 10-10', code:'m8 6-6 6 6 6m8-12 6 6-6 6M14 3l-4 18',
  layers:'m12 3 10 5-10 5L2 8z M2 12l10 5 10-5 M2 16l10 5 10-5',
  download:'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5', branch:'M6 3v12M18 8c0 8-12 4-12 10M9 18a3 3 0 1 1-6 0 3 3 0 1 1 6 0M21 6a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  filter:'M3 7h5m4 0h9M3 17h9m4 0h5M8 5h4v4H8zm4 10h4v4h-4z',
  target:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0M12 11v2',
  box:'m12 2 9 5v10l-9 5-9-5V7z M3 7l9 5 9-5M12 12v10M7 5l9 5',
  team:'M15 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0M3 21v-2c0-6 16-6 16 0v2M18 5q5 3 0 6m2 4q3 1 2 5',
  external:'M6 18 18 6M7 6h11v11'
}
const icon = (k,size=17) => '<svg aria-hidden="true" width="'+size+'" height="'+size+'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="'+paths[k]+'"/></svg>'
const labels = Object.fromEntries([...TABS,TOOLS_TAB].map(t=>[t.route,t.label]))
const modes = {demo:'Scripted demo',live:'Live repair',patrol:'Night patrol',night:'Sonar watch',triage:'Sonar triage'}
const num = v => Number(v).toLocaleString('en-US')
const shortId = id => id.startsWith('web-') ? id.slice(0,12) : id
const stamp = t => new Date(t).toLocaleTimeString('en-GB')
const date = t => new Date(t).toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'})
const btn = (action,label,cls='') => '<button class="'+cls+'" data-do="'+action+'">'+label+'</button>'
const link = (href,label,cls='') => '<a href="'+esc('#'+href)+'" class="'+cls+'">'+label+'</a>'
const tag = (text,tone='') => '<span class="tag '+tone+'"><i></i>'+esc(text)+'</span>'
const last = (r,role,event) => r.events.findLast(e=>e.role===role && (!event || event===e.event))
function status(r) {
  if (r.decision) return r.decision.status==='approved'?'Approved':'Rejected'
  if (last(r,'release')?.event==='review') return r.patch?'Needs review':'Completed'
  if (last(r,'release') || last(r,'patrol','mismatch')) return 'Held'
  if (last(r,'shift','ended')) return 'Completed'
  if(Date.now() - Date.parse(r.events.at(-1)?.at ?? new Date(r.started).toISOString())>420000) return 'No signal'
  return 'Running'
}
const stateTag = r => tag(status(r),({'Running':'green','Approved':'green','Held':'red','Rejected':'red','Needs review':'amber'})[status(r)])
let db={runs:[],queue:[],crews:[],nightContracts:[]}, page, run, lastData='', filter='all', busy=false, waiting='', toastTimer, loaded=false
const art=document.createElement('canvas')
landscape(art)
function theme(light) {
  document.documentElement.dataset.theme=light?'light':'dark'
  $('#theme').innerHTML=icon(light?'moon':'sun',20)
  localStorage.setItem('tnm-theme', light?'light':'dark')
}
theme(localStorage.getItem('tnm-theme')==='light')
$('#theme').onclick=()=>theme(document.documentElement.dataset.theme!=='light')
// The round button is the account menu. Tools lives here instead of in the top bar.
$('#account').onclick=()=>{
  modal('Workspace','')
  dialog.querySelector('#error').before(
    h(document,'ul',{class:'accountMenu'},
      h(document,'li',{},h(document,'a',{href:'#tools','data-do':'close'},h(document,'span',{class:'name'},'Tools',h(document,'small',{text:'Check your tools and inspect a GitHub repository'})))),
      h(document,'li',{},h(document,'a',{href:'https://github.com/Nishannt-X/TNM.ai',target:'_blank',rel:'noreferrer',text:'GitHub repository'}))),
    h(document,'p',{text:'Nishannt-X / TNM.ai'}),
    h(document,'p',{text:'Local console · '+(db.runs.length+db.crews.length)+' entries in History · Time zone '+Intl.DateTimeFormat().resolvedOptions().timeZone}))
}
function header(title,actions='') {
  return '<div class="heading"><h1>'+title+'</h1><div class="actions">'+actions+'</div></div>'
}
const team=[
 ['Scout','Boundary analysis','scout','violet'],
 ['Tirion','Code repair','repair','peach'],
 ['Verifier','Behavior checks','verify','blue'],
 ['Patrol','Continuous audit','patrol','mint']
]
function robot(i) {
  const silhouettes=[
    ['001000100','000101000','011111110','111111111','110010011','110010011','011111110','001101100'],
    ['000010000','000111000','011111110','111111111','100111001','100111001','011111110','010000010'],
    ['000111000','011111110','111111111','110111011','110111011','111111111','111111111','101010101'],
    ['010000010','011111110','111111111','100110011','100110011','111111111','001111100','010000010']
  ]
  return '<svg viewBox="0 0 9 8" width="23" height="21" fill="currentColor" shape-rendering="crispEdges" aria-hidden="true">'+silhouettes[i].map((row,y)=>[...row].map((c,x)=>c==='1'?'<rect x="'+x+'" y="'+y+'" width="1" height="1"/>':'').join('')).join('')+'</svg>'
}
function crew(r) {
  const active=status(r)==='Running'
  const latest=r.events.findLast(e=>['scout','repair','patrol','verify','appeal','challenge'].includes(e.role))?.role
  return '<section class="panel"><div class="panelHead"><h2>Agent crew</h2>'+btn('crew','Details '+icon('right',14),'text')+'</div>'+
    team.map(([name,desc,role,color],i)=>{
      const working=active && (latest===role || (role==='repair' && latest==='appeal') || (role==='verify' && latest==='challenge'))
      const complete=!!last(r,role) && !working
      return '<button class="agent" data-do="agent'+i+'"><span class="bot '+color+'">'+robot(i)+'</span><span class="name">'+name+'<small>'+desc+'</small></span>'+
        (working?tag('Active','green'):complete?'<span class="done">'+icon('check',14)+' Done</span>':'<span class="done">Idle</span>')+'</button>'
    }).join('')+'</section>'
}
function describe(e) {
  const d=e.data
  if(e.event==='batch')return ['layers','mint','Batch '+(d.index+1)+' passed',num(d.checked)+' baskets checked · No mismatches']
  if(e.event==='rejected'||e.event==='mismatch')return ['target','red','Price mismatch detected','Expected $'+d.witness?.before+' · Received $'+d.witness?.after]
  if(e.event==='equivalent')return ['contracts','blue',e.role==='verify'?'Verification passed':'Behavior matched',num(d.checked)+' contract baskets compared']
  if(e.event==='after_superstep')return ['box','violet','Checkpoint '+(d.step+1)+' saved',d.next?.length?'Next step · '+d.next.join(', '):'All steps complete']
  const names={
    finding:['target','violet','Issue selected',(d.issue?.rule??'')+(d.issue?.line?' · line '+d.issue.line:'')],
    draft_ready:['code','peach','Local PR draft ready','Verified in isolated workspace'],
    stale_scan:['contracts','red','Stale scan blocked','SonarQube revision differs from main'],
    plan:['layers','violet','Triage queue ranked',num(d.selected??0)+' selected of '+num(d.total??0)+' open'],
    cycle:['clock','blue','Triage cycle started','Polling live SonarQube issues'],
    verified:['contracts','blue','Verification passed','Isolated checks passed'],
    auditing:['runs','mint','Patrol started','Comparing prices at one-cent intervals'],
    resume:['clock','peach','Resumed from checkpoint','Saved work restored'],
    review:['code','peach','Patch ready for review','Waiting for a local decision'],
    held:['contracts','red','Patch held','Check the run log for details'],
    finished:['check','blue','Omega workflow complete','All agent steps recorded'],
    poll:['target','violet','SonarQube checked','Baseline · '+d.baseline],
    started:['code','peach',({repair:'Repair started',scout:'Scout started',appeal:'Revision check started'})[e.role]??'Agent started',e.role==='scout'?'Inspecting shipping thresholds':'sample/pricing.js']
  }
  return names[e.event]??['runs','blue',e.event,e.role]
}
function activity(r) {
  const latestBatch=last(r,'patrol','batch')
  const rows=r.events.map((e,i)=>({e,i})).reverse().filter(({e})=>filter==='checkpoints'?e.role==='omega':filter==='checks'?['challenge','verify','patrol'].includes(e.role):filter==='allEvents'?true:e.event!=='after_superstep' && (e.event!=='batch'||e===latestBatch))
  return '<section class="panel activity"><div class="panelHead"><h2>Run activity</h2><label class="select">'+icon('filter',15)+'<select aria-label="Filter activity" id="filter">'+
    [['all','Highlights'],['checks','Checks'],['checkpoints','Checkpoints'],['allEvents','All events']].map(([v,t])=>'<option value="'+v+'" '+(filter===v?'selected':'')+'>'+t+'</option>').join('')+'</select>'+icon('down',14)+'</label></div>'+
    (rows.map(({e,i})=>{
      const [shape,color,title,description]=describe(e)
      const detail = e.event==='review' && r.decision ? 'Local decision · '+r.decision.status : description
      return '<button class="event" data-do="event'+i+'"><span class="eventIcon '+color+'">'+icon(shape,17)+'</span><span class="name">'+esc(title)+'<small>'+esc(detail)+'</small></span><time>'+stamp(e.at)+'</time>'+icon('right',14)+'</button>'
    }).join('')||'<p class="empty">No matching events yet.</p>')+
    '</section>'
}
// Morning report: the latest version 2 shift, or the newest shift. Older reports and single runs are in History.
function morningPage(id) {
  main.replaceChildren(renderMorningPage(document,{crews:db.crews??[],id,queue:db.queue??[],now:Date.now()}))
}
function historyPage() {
  main.replaceChildren(renderHistoryPage(document,{crews:db.crews??[],runs:db.runs,queue:db.queue??[],now:Date.now(),morningId:pickMorning(db.crews)?.id??null}))
}
function review(r) {
  const released=last(r,'release')?.event==='review' && r.patch
  const witness=r.events.find(e=>e.data?.witness)?.data.witness
  return '<section class="panel detail"><div class="panelHead"><h2>'+icon('code')+'Patch review</h2>'+stateTag(r)+'</div><p>sample/pricing.js · S3358</p>'+
    (witness?'<div class="witness"><b>Regression caught</b><p>$'+witness.input.subtotal+' basket · Shipping changed from $'+witness.before+' to $'+witness.after+'</p>'+btn('witness','Inspect basket','text')+'</div>':'')+
    (r.candidate?btn('diff','Compare code '+icon('external'),'button')+btn('basket','Test a basket '+icon('box'),'button'):'<p>No candidate yet.</p>')+
    (released?'<p>Local decisions never merge or apply changes.</p><div class="actions">'+btn('approved','Approve','primary')+btn('rejected','Reject','button')+'</div>':
    '<p>Approval requires a released review patch.</p>')+
    (r.pull?'<hr>'+external('Open draft PR',r.pull):released && r.mode!=='demo' && r.decision?.status==='approved'?btn('publish','Create draft PR '+icon('external'),'button'):'')+
    '<hr><p>SonarQube baseline · '+esc(last(r,'sonar')?.data.baseline??'Unavailable')+'<br>Candidate gate · Pending CI</p>'+btn('log','Download event log '+icon('download',15),'text')+'</section>'
}
function report(r) {
  const latest=r.events.at(-1)
  const batches=r.events.filter(e=>e.role==='patrol' && e.event==='batch')
  const mismatch=r.events.find(e=>e.data.witness)?.data.witness
  const errors=r.events.filter(e=>['error','held'].includes(e.event)).length
  const row=(label,value)=>'<div class="fact">'+label+'<strong>'+esc(value)+'</strong></div>'
  const summary=mismatch?'A $'+mismatch.input.subtotal+' basket exposed a shipping change from $'+mismatch.before+' to $'+mismatch.after+'.':
    errors?'A check needs attention. Inspect the event log before reviewing.':
    r.events.some(e=>e.event==='equivalent')?'No price difference found in the baskets checked so far.':'Waiting for comparison results.'
  const progress=r.mode==='patrol'?'<h3>Patrol coverage</h3><div class="ticks" aria-hidden="true">'+
    Array.from({length:73},(_,i)=>'<i class="'+(i<batches.length?'filled':'')+'"></i>').join('')+
    '</div><small>'+batches.length+' of 73 batches · '+num(batches.at(-1)?.data.total??0)+' baskets</small>':''
  return header(link('reports','Morning report')+' / Handover',r.report?btn('report','Download '+icon('download'),'button'):'')+
    '<div class="columns"><section class="panel detail"><h2>'+modes[r.mode]+'</h2><p>'+date(r.started)+' · '+esc(shortId(r.id))+'</p>'+
    '<div class="summary">'+icon('moon',23)+'<span>'+esc(summary)+'</span></div>'+progress+'<h3>Evidence</h3>'+
    row('Started',stamp(r.started))+row('Last event',latest?stamp(latest.at):'Pending')+
    row('Contract baskets checked',num(last(r,'verify')?.data.checked??0))+
    row('Omega checkpoints',r.events.filter(e=>e.event==='after_superstep').length)+
    row('Resumes',r.events.filter(e=>e.event==='resume').length)+row('Errors or holds',errors)+
    row('Decision',r.decision?.status??status(r))+
    link('runs/'+r.id,'View run '+icon('arrow'),'button')+'</section>'+review(r)+'</div>'
}
function scope() {
  return '<label>Run type<select name="mode"><option value="demo">Scripted demo</option><option value="live">Live repair with Tirion</option><option value="patrol">Night patrol · 6 hours</option></select></label>'
}
// Contracts: rules waiting for approval and rules in force. The timed grants for single runs sit in a closed section below.
function contractsPage() {
  return h(document,'div',{class:'contractsPage'},
    h(document,'div',{class:'heading'},h(document,'h1',{text:'Contracts'})),
    renderNightContracts(document,db.nightContracts??[]),
    renderSleepContracts(document,db.contract))
}
function iconNode(k,size=16) {
  const ns='http://www.w3.org/2000/svg', svg=document.createElementNS(ns,'svg'), path=document.createElementNS(ns,'path')
  for(const [name,value] of [['aria-hidden','true'],['width',size],['height',size],['viewBox','0 0 24 24'],['fill','none'],['stroke','currentColor'],['stroke-width','1.7'],['stroke-linecap','round'],['stroke-linejoin','round']])svg.setAttribute(name,String(value))
  path.setAttribute('d',paths[k])
  svg.append(path)
  return svg
}
function render() {
  if(!loaded)return
  if(!location.hash.startsWith('#crew')&&location.hash)showDrawer(null,null)
  const route=resolveRoute(location.hash,{crews:db.crews??[],runs:db.runs})
  if(route.replace)history.replaceState(null,'',route.replace)
  const {id,agent:rawAgent}=route
  page=route.route
  showRunning()
  if(page!=='replay')stopReplay()
  $('nav').replaceChildren(...TABS.map(t=>h(document,'a',{href:'#'+t.route,'aria-current':page===t.route||(page==='replay'&&t.route==='runs')?'page':null},iconNode(t.route),t.label)))
  run=id?db.runs.find(r=>r.id===id):db.runs.find(r=>status(r)==='Running')??db.runs[0]
  document.title=(labels[page]??'Replay')+' · TNM.ai'
  if(page==='replay'){replayPage(id);return}
  if(page==='branch'){toolsPage().catch(()=>{$('#offline').hidden=false});return}
  if(page==='crew'){
    const crew=pickCrew(db.crews??[],id)
    const selected=isNight(crew)?pickAgent(rawAgent):null
    const view=renderCrewPage(document,{crews:db.crews??[],id,queue:db.queue??[],now:Date.now(),selected:rawAgent,results:resultsAgent})
    keepStage(view)
    main.replaceChildren(view)
    view.querySelector('.scene')?.append(art)
    showStage()
    showDrawer(crew,selected)
    return
  }
  if(page==='reports' && (!id || db.crews?.some(c=>c.id===id))){morningPage(id);return}
  if(page==='contracts'){main.replaceChildren(contractsPage());return}
  if(page==='runs' && !id){historyPage();return}
  if(!run){
    main.replaceChildren(
      h(document,'div',{class:'heading'},h(document,'h1',{text:labels[page]})),
      h(document,'section',{class:'panel detail'},h(document,'h2',{text:'Run unavailable'}),h(document,'p',{text:'This run is not in the local history.'}),h(document,'a',{class:'button',href:'#runs',text:'View history'})))
    return
  }
  if(page==='reports'){main.innerHTML=report(run);return}
  main.innerHTML=header(link('runs','History')+' / '+esc(shortId(run.id)),link('reports/'+run.id,'View report '+icon('reports'),'button'))+
    '<div class="columns">'+activity(run)+'<aside>'+review(run)+crew(run)+'</aside></div>'
  $('#filter').onchange=e=>{filter=e.target.value;render();$('#filter').focus()}
}
function modal(title,body) {
  dialog.innerHTML='<div class="panelHead"><h2 id="dialogTitle">'+esc(title)+'</h2>'+btn('close',icon('close',20),'close')+'</div>'+body+'<div role="alert" id="error"></div>'
  dialog.showModal()
}
function notify(message) {
  clearTimeout(toastTimer)
  $('#notice').textContent=message
  toastTimer=setTimeout(()=>$('#notice').textContent='',4000)
}
function saveFile(name,body) { download(run.id+'-'+name,body) }
function download(name,body) {
  const a=document.createElement('a')
  a.href=URL.createObjectURL(new Blob([body],{type:'text/plain'}))
  a.download=name
  a.click()
  setTimeout(()=>URL.revokeObjectURL(a.href),1000)
}
function confirmForm(action,text,fields='',title='Confirm') {
  return '<form data-action="'+action+'">'+fields+'<p>'+text+'</p><button class="primary">'+title+'</button></form>'
}
document.addEventListener('click',e=>{
  const a=e.target.closest('[data-do]')?.dataset.do
  if(!a)return
  if(a==='close')dialog.close()
  if(a==='basket'||a==='lab')openBasket(a==='basket'?run:labRun(db.runs))
  if(a==='launch') {
    modal('New run',confirmForm('launch','','<strong>sample/pricing.js</strong>'+scope()+'<div id="modeInfo"></div>','Start run'))
    const select=dialog.querySelector('select')
    select.onchange=()=>$('#modeInfo').textContent=({demo:'Scripted answers on the real Omega workflow. No model calls.',live:'Send the sample to your configured Tirion model for a repair. Uses your model allowance.',patrol:'Tirion proposes a repair, then Omega checks 73 batches over six hours. Keep the server awake. Uses your model allowance.'})[select.value]+(db.contract?.mode===select.value?' Sleep contract applies.':'')
    select.onchange()
  }
  if(a==='publish')modal('Publish draft pull request',confirmForm('publish','Publish this approved pricing change on a new branch in the public Nishannt-X/TNM.ai repository. Main stays unchanged.','','Publish draft'))
  if(a==='grant')modal('Grant sleep contract',confirmForm('contract','Automatically approve verified local patches in this scope. This replaces any existing contract.',scope()+'<label>Duration<select name="hours"><option value="1">1 hour</option><option value="6">6 hours</option><option value="12">12 hours</option></select></label>','Grant contract'))
  if(a==='revoke')modal('Revoke contract',confirmForm('revoke','All future patches will need manual approval.','','Revoke now'))
  if(a==='approved'||a==='rejected')modal(a==='approved'?'Approve patch':'Reject patch',confirmForm(a,'Record a local decision for '+esc(shortId(run.id))+'. The repository stays unchanged.'))
  if(a==='diff') {
    modal('Compare code','<h3>Original</h3><pre class="old">'+esc(run.source)+'</pre><h3>Tirion candidate'+(run.mode==='demo'?' · scripted':'')+'</h3><pre class="new">'+esc(run.candidate)+'</pre>'+(run.patch?btn('patch','Download patch '+icon('download'),'button'):'<p>Preview only · Patch pending</p>'))
  }
  if(a==='log')saveFile('events.jsonl',run.events.map(e=>JSON.stringify(e)).join('\n'))
  if(a==='patch')saveFile('review.patch',run.patch)
  if(a==='report')saveFile('report.md',run.report)
  if(a==='crewreport'||a==='copydigest'){
    const c=pickCrew(db.crews,location.hash.split('/')[1])
    if(c && a==='crewreport')download(c.id+'-morning-report.md',c.report??'')
    if(c && a==='copydigest')navigator.clipboard.writeText(c.digest??'').then(()=>notify('Digest copied'),()=>notify('Copy failed. Select the text instead.'))
  }
  if(a==='nightagent'){
    // The choice lives in the address (#crew/<run>/<agent>), so a refresh or a shared link opens the same panel.
    const b=e.target.closest('[data-do]')
    const base='#crew/'+b.dataset.run
    history.replaceState(null,'',location.hash===base+'/'+b.dataset.agent?base:base+'/'+b.dataset.agent)
    const y=window.scrollY
    render()
    window.scrollTo(0,y)
    if(!$('#drawer').hidden)$('#drawer .iconButton').focus()
  }
  if(a==='closedrawer')closeDrawer()
  if(a==='replayplay')playReplay(!tape.timer)
  if(a==='replaynext'||a==='replayback'){playReplay(false);moveReplay(nextCatch(replayMoments(),tape.index,a==='replaynext'?1:-1))}
  if(a==='replayspeed'){tape.speed=Number(e.target.closest('[data-speed]').dataset.speed);drawReplay();if(tape.timer)playReplay(true);$('[data-speed="'+tape.speed+'"]')?.focus({preventScroll:true})}
  if(a==='allresults'){
    resultsAgent=e.target.closest('[data-do]').dataset.agent
    closeDrawer()
    $('#nightResults').scrollIntoView({behavior:matchMedia('(prefers-reduced-motion:reduce)').matches?'auto':'smooth',block:'start'})
  }
  if(a==='zoomin'||a==='zoomout'||a==='zoomfit')zoomStage(a==='zoomfit'?1:zoom+(a==='zoomin'?.25:-.25))
  if(a==='nightcontract'){
    const b=e.target.closest('[data-do]')
    const {id,status}=b.dataset
    b.disabled=true
    void fetch('/api/night/contract',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id,status})}).then(async r=>{const j=await r.json();if(!r.ok)throw Error(j.error);notify(status==='approved'?'Rule approved':'Rule rejected');await sync()}).catch(err=>{b.disabled=false;notify(err.message||'Could not save the decision')})
  }
  if(a==='nightpatch'){
    const b=e.target.closest('[data-do]')
    fetch('/api/patch?run='+encodeURIComponent(b.dataset.run)+'&job='+encodeURIComponent(b.dataset.job)).then(async r=>{const j=await r.json();if(!r.ok)throw Error(j.error);return j}).then(({patch})=>{
      modal(b.dataset.title,'')
      dialog.querySelector('#error').before(h(document,'pre',{class:'new',text:patch||'This change has no patch text.'}),h(document,'p',{text:'Nothing is merged until you merge the draft PR on GitHub.'}))
    }).catch(err=>notify(err.message||'Could not load the change'))
  }
  if(a.startsWith('qdiff')) {
    const item=(db.queue??[])[Number(a.slice(5))]
    if(item){
      const view=queueView(item)
      modal(view.title,'')
      dialog.querySelector('#error').before(h(document,'p',{text:view.subtitle}),h(document,'pre',{class:'new',text:item.patch}),h(document,'p',{text:'Local draft only. Nothing is pushed or merged automatically.'}))
    }
  }
  if(a.startsWith('qapp')||a.startsWith('qrej')) {
    const status=a.startsWith('qapp')?'approved':'rejected'
    const item=(db.queue??[])[Number(a.slice(4))]
    if(item)void fetch('/api/queue/decision',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({runId:item.runId,key:item.key,status})}).then(async r=>{const j=await r.json();if(!r.ok)throw Error(j.error);notify('Draft '+status);await sync()}).catch(err=>notify(err.message||'Could not save decision'))
  }
  if(a==='crew')modal('Agent crew',team.map(([name,desc,,color],i)=>'<div class="agent"><span class="bot '+color+'">'+robot(i)+'</span><div>'+name+'<small>'+desc+'</small></div></div>').join('')+'<p>Omega saves each handoff. Scout and repair use Tirion in live runs. Verification and patrol use deterministic tools.</p>')
  if(a.startsWith('agent')) {
    const [name,desc,role]=team[Number(a.slice(5))]
    const ev=last(run,role)
    modal(name,'<p>'+desc+' · '+modes[run.mode]+'</p>'+(ev?'<pre>'+esc(JSON.stringify(ev,null,2))+'</pre>':'<p>No activity in this run.</p>'))
  }
  if(a.startsWith('event')||a==='witness') {
    const ev=a==='witness'?run.events.find(e=>e.data.witness):run.events[Number(a.slice(5))]
    modal(describe(ev)[2],'<p>'+esc(ev.role)+' · '+stamp(ev.at)+'</p><pre>'+esc(JSON.stringify(ev.data,null,2))+'</pre>')
  }
})
// A dot in "Results through the night" names its job on hover and on keyboard focus.
const showDot=e=>{
  const dot=e.target.closest?.('.chartDot'), out=$('#nightChartCaption')
  if(dot&&out)out.textContent=dot.getAttribute('aria-label')
}
document.addEventListener('mouseover',showDot)
document.addEventListener('focusin',showDot)
dialog.onsubmit=async e=>{
  e.preventDefault()
  if(busy)return
  const form=e.target, action=form.dataset.action, data=Object.fromEntries(new FormData(form))
  if(data.hours)data.hours=Number(data.hours)
  const [path,body]=action==='publish'?['publish',{id:run.id,confirm:'Nishannt-X/TNM.ai'}]:action==='revoke'?['contract',{revoke:true}]:['approved','rejected'].includes(action)?['decision',{id:run.id,status:action}]:[action,data]
  busy=true
  e.submitter.disabled=true
  try{
    const response=await fetch('/api/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
    const result=await response.json()
    if(!response.ok)throw Error(result.error)
    dialog.close()
    if(result.id){waiting=result.id;setTimeout(()=>{if(waiting===result.id){waiting='';notify('Run did not start. Check the server log.')}},30000)}
    notify(result.id?'Starting run…':result.url?'Draft PR created':'Saved locally')
    await sync()
  }catch(error){$('#error').textContent=error.message}
  finally{busy=false;e.submitter.disabled=false}
}
// ---------- Side panel, results dropdown and the scene ----------
let resultsAgent=null, zoom=1, view={x:0,y:0}, drag=null
const dropdowns=attachDropdowns(document)
document.addEventListener('choose',e=>{
  if(e.detail.id==='replayPick'){
    Object.assign(tape,{pick:e.detail.value,index:0})
    drawReplay()
    playReplay(true)
    $('#replayPick-button')?.focus({preventScroll:true})
    return
  }
  if(e.detail.id!=='resultsAgent')return
  resultsAgent=e.detail.value
  render()
  $('#resultsAgent-button')?.focus({preventScroll:true})
})
function showDrawer(crew,id){
  const box=$('#drawer')
  document.body.classList.toggle('hasDrawer',!!id)
  if(!id){box.hidden=true;box.replaceChildren();return}
  if(box.firstElementChild?.dataset.key!==drawerKey(crew,id)){
    const y=box.scrollTop
    box.replaceChildren(renderDrawer(document,{crew,id,now:Date.now()}))
    box.scrollTop=y
  }
  box.hidden=false
}
function closeDrawer(){
  const [,run,agent]=location.hash.slice(1).split('/')
  if(!agent)return
  history.replaceState(null,'','#crew/'+run)
  render()
  main.querySelector('.tile[data-agent="'+agent+'"]')?.focus({preventScroll:true})
}
// A refresh that changes nothing in the scene keeps the running animation.
function keepStage(next){
  const old=main.querySelector('.stageScene'), fresh=next.querySelector('.stageScene')
  const box=$('#stage')
  if(box)view={x:box.scrollLeft,y:box.scrollTop}
  if(old&&fresh&&old.dataset.key===fresh.dataset.key)fresh.replaceWith(old)
}
function showStage(){
  const box=$('#stage')
  if(!box)return
  box.style.setProperty('--zoom',zoom)
  box.scrollLeft=view.x
  box.scrollTop=view.y
}
function zoomStage(next){
  view=zoomTo(next,zoom,$('#stage'))
  zoom=view.zoom
  showStage()
}
document.addEventListener('pointerdown',e=>{
  const box=e.target.closest?.('#stage')
  if(box&&e.button===0&&e.pointerType==='mouse')drag={box,x:e.clientX,y:e.clientY,left:box.scrollLeft,top:box.scrollTop,moved:false}
})
document.addEventListener('pointermove',e=>{
  if(!drag)return
  const dx=e.clientX-drag.x, dy=e.clientY-drag.y
  drag.moved||=Math.hypot(dx,dy)>5
  if(drag.moved){drag.box.classList.add('is-dragging');drag.box.scrollLeft=drag.left-dx;drag.box.scrollTop=drag.top-dy}
})
document.addEventListener('pointerup',()=>{
  const last=drag
  drag=null
  last?.box.classList.remove('is-dragging')
  if(last?.moved)document.addEventListener('click',e=>{e.stopPropagation();e.preventDefault()},{capture:true,once:true})
})
document.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&!dialog.open)closeDrawer()
  const tile=e.target.closest?.('.tile[role=button]')
  if(tile&&(e.key==='Enter'||e.key===' ')){e.preventDefault();tile.dispatchEvent(new MouseEvent('click',{bubbles:true}))}
})

// ---------- Is anything running? Shown on every page. ----------
function showRunning(){
  const state=runningNow(db.crews,Date.now()), node=$('#running')
  node.className='runningNow '+(state.live?'is-live':'')
  node.href=state.href
  node.lastElementChild.textContent=state.live&&state.left?state.label+', '+state.left:state.label
}

// ---------- Replay: a past run, played back from its log ----------
const tape={id:null,story:null,pick:'all',index:0,speed:1,timer:null,failed:''}
const replayRun=()=>db.crews?.find(c=>c.id===tape.id)??db.runs.find(r=>r.id===tape.id)??{id:tape.id}
const replayMoments=()=>pickMoments(tape.story??{},tape.pick)
function drawReplay(){
  if(!tape.story){
    main.replaceChildren(h(document,'div',{class:'heading'},h(document,'h1',{text:'Replay'})),h(document,'section',{class:'panel detail'},h(document,'p',{text:tape.failed||'Reading the log of this run…'})))
    return
  }
  main.replaceChildren(renderReplay(document,{run:replayRun(),story:tape.story,pick:tape.pick,index:tape.index,playing:!!tape.timer,speed:tape.speed}))
  showStage()
}
function replayPage(id){
  if(tape.id===id){if(!main.querySelector('.replayPage'))drawReplay();return}
  stopReplay()
  Object.assign(tape,{id,story:null,pick:'all',index:0,failed:''})
  // Only a run that the console listed itself is asked for, never whatever stands in the address bar.
  const run=[...db.crews??[],...db.runs].find(r=>r.id===id)
  if(!run)tape.failed='This run is not in the local history.'
  drawReplay()
  if(!run)return
  fetch('/api/story?run='+encodeURIComponent(run.id)).then(async r=>{const j=await r.json();if(!r.ok)throw Error(j.error);return j})
    .then(story=>{if(tape.id===id&&page==='replay'){tape.story=story;playReplay(!matchMedia('(prefers-reduced-motion:reduce)').matches);drawReplay()}})
    .catch(()=>{if(tape.id===id&&page==='replay'){tape.failed='The log of this run could not be read.';drawReplay()}})
}
// Only the changing parts are redrawn, so the slider keeps its focus while someone drags it.
function moveReplay(index){
  const moments=replayMoments()
  tape.index=Math.max(0,Math.min(moments.length-1,index))
  const now=$('#replayNow')
  if(!now)return
  now.replaceWith(renderMoment(document,{run:replayRun(),moments,index:tape.index,playing:!!tape.timer}))
  $('#replayAt').value=tape.index
  $('#replayCount').textContent=(tape.index+1)+' of '+moments.length
  showStage()
}
function stopReplay(){clearInterval(tape.timer);tape.timer=null}
function playReplay(on){
  stopReplay()
  const last=()=>tape.index>=replayMoments().length-1
  if(on){
    if(last())moveReplay(0)
    tape.timer=setInterval(()=>{if(last())playReplay(false);else moveReplay(tape.index+1)},BEAT_MS/tape.speed)
  }
  const play=$('.replayPlay')
  if(play){play.textContent=on?'Pause':last()?'Play again':'Play';play.setAttribute('aria-label',play.textContent)}
}
document.addEventListener('input',e=>{if(e.target.id==='replayAt'){playReplay(false);moveReplay(Number(e.target.value))}})
document.addEventListener('keydown',e=>{
  if(page!=='replay'||e.key!==' '||e.target.closest?.('button,input,a,.dropdown'))return
  e.preventDefault()
  playReplay(!tape.timer)
})

let loading=false
async function sync(){
  if(loading)return
  loading=true
  try {
    const res=await fetch('/api/state')
    if(!res.ok)throw Error()
    const text=await res.text()
    $('#offline').hidden=true
    if(text!==lastData || waiting) {
      db=JSON.parse(text)
      loaded=true
      if(waiting && db.runs.some(r=>r.id===waiting)) {
        location.hash='runs/'+waiting
        waiting=''
      }
      if(!dialog.open&&!dropdowns.isOpen()&&!drag){if(page==='replay'&&tape.story)showRunning();else if(page!=='branch'||!$('#inspect'))render();lastData=text}
    }
  }catch{$('#offline').hidden=false}
  finally{loading=false}
}
window.onhashchange=()=>{filter=location.hash.startsWith('#runs/')?'allEvents':'all';dialog.close();render();window.scrollTo(0,0)}
setInterval(()=>{
  const now=Date.now(), id=location.hash.split('/')[1]
  showRunning()
  if(page==='crew')tickCrew(main,pickCrew(db.crews,id,now),now)
  else if(page==='reports')tickMorning(main,pickMorning(db.crews,id),now)
  else if(page==='runs' && !id)tickHistory(main,{crews:db.crews,runs:db.runs,queue:db.queue,now})
},1000)
setInterval(sync,3000)
queueMicrotask(sync)

function openBasket(r) {
  const witness=last(r,'challenge','rejected')?.data.witness
  modal('Counterexample lab','<p>'+modes[r.mode]+' · '+esc(shortId(r.id))+'</p>'+
    '<div id="basket"><label>Subtotal ($)<input id="amount" type="number" min="0" max="100" step="0.01" value="'+(witness?.input.subtotal??35)+'"></label>'+
    '<label>Weight<input type="number" min="0" max="20" id="weight" value="0"></label>'+
    '<label><input type="checkbox" id="member" checked> Member</label><label><input type="checkbox" id="express"> Express</label></div>'+
    '<div class="actions">'+[34.99,35,50].map(n=>'<button class="button" data-price="'+n+'">$'+n+'</button>').join('')+'</div>'+
    '<div aria-live="polite" id="quotes"></div><p>Prices come from the saved code for this run. Try changing membership or shipping speed.</p>')
  let seq=0
  async function compare(){
    const ticket=++seq
    const fields=[$('#amount'),$('#weight')]
    if(fields.some(f=>f.value===''||!f.validity.valid)){
      $('#quotes').textContent='Enter $0–100 and a whole weight from 0 to 20.'
      return
    }
    const body={id:r.id,subtotal:Math.round(fields[0].valueAsNumber*100),weight:fields[1].valueAsNumber,member:$('#member').checked,express:$('#express').checked}
    const res=await fetch('/api/basket',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
    const prices=await res.json()
    if(!res.ok)throw Error()
    if(ticket!==seq || !$('#quotes'))return
    $('#quotes').innerHTML=[['original','Original'],['rejected','Rejected patch'],['candidate','Candidate']].filter(([key])=>prices[key]!=null).map(([k,label])=>
      '<div>'+label+'<b class="'+(prices[k]!==prices.original?'red':k==='candidate'?'mint':'')+'">$'+prices[k].toFixed(2)+'</b></div>').join('')
  }
  const update=()=>compare().catch(()=>{if($('#quotes'))$('#quotes').textContent='Could not compare these prices.'})
  $('#basket').oninput=update
  dialog.querySelectorAll('[data-price]').forEach(b=>b.onclick=()=>{$('#amount').value=b.dataset.price;void update()})
  void update()
}

const external = (label, url) => '<a class="text" target="_blank" rel="noreferrer" href="'+esc(url)+'">'+esc(label)+icon('external',14)+'</a>'
async function toolsPage(){
  main.innerHTML=header('Tools & repositories')+'<div class="columns"><section class="panel detail"><h2>Inspect a GitHub repository</h2><p>Choose a public project. TNM reads the default branch without checking out or executing its code.</p>'+
    '<form id="inspect"><label>GitHub URL or owner/repository<input name="repo" required value="Nishannt-X/TNM.ai"></label><button class="primary">Inspect repository</button></form><div id="result" aria-live="polite"></div></section>'+
    '<section class="panel detail" id="connections"><h2>Your tools</h2><p>Checking local installations and SonarQube…</p></section></div>'
  const panel=$('#connections')
  $('#inspect').onsubmit=inspectProject
  try{
    const res=await fetch('/api/tools')
    if(!res.ok)throw Error()
    const {tirion,omega,key,gate}=await res.json()
    panel.innerHTML='<h2>Your tools</h2><h3>Tirion</h3><p><span id="tirion-version"></span><br>Writes proposed repairs. Open Terminal and run <code>tirion command-center</code> to see recent coding sessions.</p>'+
      external('Tirion guide','https://www.tirioncode.com/reference/sessions/command-center/')+
      '<hr><h3>Omega</h3><p>Core <span id="omega-version"></span> · Coordinates the agents and records checkpoints. See each step in History.</p>'+
      link('runs','Open history '+icon('arrow'),'text')+
      '<hr><h3>SonarQube Cloud</h3><p>Checks code quality in GitHub Actions. <span id="sonar-status"></span></p>'+
      '<a class="text" id="sonar-project" target="_blank" rel="noreferrer"></a>'+
      '<hr>'+external('View GitHub checks','https://github.com/Nishannt-X/TNM.ai/actions')
    renderToolStatus(panel,{tirion,omega,key,gate})
  }catch{panel.textContent='Could not check tools. Reload to retry.'}
}
async function repoPost(action,data){
  const res=await fetch('/api/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)})
  const value=await res.json()
  if(!res.ok)throw Error(value.error)
  return value
}
async function inspectProject(event){
  event.preventDefault()
  const form=event.target
  const repo=String(new FormData(form).get('repo')).trim().replace(/^https:\/\/github\.com\//i,'').replace(/\/$/,'').replace(/\.git$/,'')
  const result=$('#result')
  form.querySelector('button').disabled=true
  result.textContent='Reading the default branch…'
  try{
    const info=await repoPost('inspect',{repo})
    const fact=(name,value)=>'<div class="fact">'+name+'<strong>'+esc(value)+'</strong></div>'
    result.innerHTML='<h3>'+esc(info.repo)+'</h3>'+fact('Revision',info.branch+' · '+info.sha.slice(0,8))+
      fact('Primary language',info.language??'Unknown')+fact('Open issues',info.issues)+fact('Pull requests',info.openPRs)+
      fact('JS / TS files',info.files.length+(info.truncated?' (partial)':''))+
      external('View pinned source','https://github.com/'+info.repo+'/tree/'+info.sha)+
      (info.files.length?'<p>Select a file up to 32 KiB to check for nested conditional returns.</p><form id="scan"><select aria-label="Source file">'+
        info.files.map(file=>'<option '+(file==='sample/pricing.js'?'selected':'')+'>'+esc(file)+'</option>').join('')+
        '</select><button class="primary">Analyze file</button></form><div id="findings"></div>':'<p>No eligible JavaScript or TypeScript files found.</p>')
    const scan=result.querySelector('#scan')
    if(scan)scan.onsubmit=async e=>{
      e.preventDefault()
      const path=scan.querySelector('select').value
      const target={repo,sha:info.sha,path}
      const out=result.querySelector('#findings')
      out.textContent='Checking the syntax tree…'
      scan.querySelector('button').disabled=true
      try{
        const {findings}=await repoPost('analyze',target)
        out.innerHTML=findings.length?'<p>Local analysis · Select a return to send only that statement to Tirion. Omega compares every branch and return expression. Review the resulting file and run its tests before use.</p>':'<p>No supported nested returns found in '+esc(path)+'.</p>'
        for(const f of findings){
          const item=document.createElement('section')
          item.innerHTML='<h3>Line '+f.line+'</h3><pre>'+esc(f.text)+'</pre><button class="button">Send to Tirion</button><div></div>'
          const button=item.querySelector('button'), answer=item.querySelector('div')
          button.onclick=async()=>{
            button.disabled=true
            answer.textContent='Omega is checking the proposed repair…'
            try{
              const proposal=await repoPost('propose',{...target,line:f.line,confirm:true})
              answer.innerHTML='<h3>Branch structure matched</h3><pre class="new">'+esc(proposal.after)+'</pre><button class="button">Download proposed file</button>'
              answer.querySelector('button').onclick=()=>download(path.split('/').at(-1),proposal.candidate)
            }catch(error){answer.textContent=error.message;button.disabled=false}
          }
          out.append(item)
        }
      }catch(error){out.textContent=error.message}
      finally{scan.querySelector('button').disabled=false}
    }
  }catch(error){result.textContent=error.message}
  finally{form.querySelector('button').disabled=false}
}
