// Private pilot: never call a production homework write endpoint.
const path = '/api/admin/notmeter-pilot';
const format = n => n == null ? '—' : Number(n).toLocaleString('ko-KR');
const timestamp = n => n ? new Date(n).toLocaleString('ko-KR',{timeZone:'Asia/Seoul'}) : '—';
const key = (server,name,field,ticket=0) => JSON.stringify([Number(server),name,field,Number(ticket)]);
async function request(url, method='GET', body) {
  const res=await fetch(url,{method,credentials:'same-origin',cache:'no-store',
    ...(body === undefined ? {} : {headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
  const data=await res.json().catch(()=>({}));
  if (!res.ok) { const e=new Error(data.error || '서버 응답 오류 ('+res.status+')'); e.status=res.status; throw e; }
  return data;
}
export function setupHomeworkTest(onDenied) {
  const $=id=>document.getElementById(id);
  const tab=$('homeworkTestTab'), panel=$('homeworkTestPanel'), settings=$('hwTestSettings');
  const enabled=$('hwTestEnabled'), fields=[...settings.querySelectorAll('[name=hwTestField]')];
  const pair=$('hwTestPair'), revoke=$('hwTestRevoke'), reload=$('hwTestReload'), msg=$('hwTestMessage');
  let nickname=null, allowed=false, active=false, busy=false, generation=0, baseline=null, state=null;
  function clearKey(){ $('hwTestKey').value=''; $('hwTestKeyRow').hidden=true; }
  function controls(){ settings.disabled=busy||!state; pair.disabled=busy||!state; revoke.disabled=busy||!state?.paired; reload.disabled=busy; }
  function hide(){
    const wasActive=active; allowed=false; active=false; generation++; busy=false; baseline=null; state=null;
    tab.hidden=true; panel.hidden=true; clearKey(); $('hwTestRows').replaceChildren(); $('hwTestHead').replaceChildren();
    $('hwTestConnection').textContent=''; msg.textContent=''; controls();
    if(wasActive)onDenied();
  }
  async function check(){
    if(!nickname)return;
    const current=generation;
    try{
      const s=await request('/api/admin/status');
      if(current!==generation||!nickname)return;
      if(s.authorized&&s.notMeterPilot){allowed=true;tab.hidden=false;}
      else hide();
    }catch(e){if(current===generation && [401,403,404,503].includes(e.status))hide();}
  }
  function setUser(value){ hide(); nickname=value; if(value)void check(); }
  function cell(row,value,observation,extra=''){
    const c=row.insertCell();c.textContent=value;
    if(observation){c.classList.add('hw-test-observed');c.title='낫미터 관측: '+timestamp(observation.observedAt)+extra;}
    return c;
  }
  function render(){
    if(!baseline||!state)return;
    enabled.checked=state.enabled;
    for(const box of fields)box.checked=!!(state.fields & Number(box.value));
    pair.textContent=state.paired?'PC 연결 키 재발급':'PC 연결 키 발급';
    $('hwTestConnection').textContent=(state.enabled?'동기화 켜짐':'동기화 꺼짐')+' · '+(state.paired?'PC 키 발급됨':'PC 연결 대기')+' · 마지막 수신 '+timestamp(state.lastReceivedAt);
    $('hwTestWeek').textContent=baseline.weekStart+' 시작 주간';
    const ranks=new Map((baseline.order||[]).map((id,i)=>[Number(id),i]));
    const chars=[...(baseline.characters||[])].sort((a,b)=>(ranks.get(Number(a.id))??1e9)-(ranks.get(Number(b.id))??1e9)||Number(b.naddolK||0)-Number(a.naddolK||0)||a.name.localeCompare(b.name,'ko'));
    const tasks=[...(baseline.tasks||[]).map(t=>({...t,label:t.key==='craft'?'오드구매&제작':t.label})),...(baseline.customTasks||[])];
    const taskByKey=new Map(tasks.map(t=>[t.key,t]));
    const ordered=[...(baseline.taskOrder||[]).map(k=>taskByKey.get(k)).filter(Boolean),...tasks.filter(t=>!(baseline.taskOrder||[]).includes(t.key))];
    if(!ordered.some(t=>t.label==='악몽'))ordered.push({key:'pilot-nightmare',label:'악몽',type:'count',maxCount:14,custom:true});
    const all=(state.observations||[]);
    const flags={od:1,nightmare:2,itemLevel:4,sanctuary:8};
    const observations=all.filter(o=>(state.fields&flags[o.field])&&(o.field!=='sanctuary'||o.week===baseline.weekStart));
    const map=new Map(observations.map(o=>[key(o.serverId,o.characterName,o.field,o.ticketId),o]));
    const ticketIds=[...new Set(observations.filter(o=>o.field==='sanctuary').map(o=>o.ticketId))].sort((a,b)=>a-b);
    $('hwTestCharacterCount').textContent=chars.length;
    $('hwTestSyncedCount').textContent=new Set(observations.map(o=>key(o.serverId,o.characterName,''))).size;
    $('hwTestObservationCount').textContent=observations.length;
    const head=$('hwTestHead');head.replaceChildren();
    for(const label of ['캐릭터명','직업','아이템 레벨','남툴','오드1','오드2','오드합',...ordered.map(t=>t.label),'멤버십',...ticketIds.map(id=>'성역 #'+id)]){
      const th=document.createElement('th');th.textContent=label;head.append(th);
    }
    const tbody=$('hwTestRows');tbody.replaceChildren();
    if(!chars.length){const c=tbody.insertRow().insertCell();c.colSpan=head.children.length;c.textContent='본인 소유 캐릭터가 등록되어 있지 않습니다.';return;}
    for(const ch of chars){
      const row=tbody.insertRow();
      if(ch.rowColor){row.style.setProperty('--hw-row-color',ch.rowColor);row.classList.add('hw-colored-row');}
      const get=(field,ticket=0)=>map.get(key(ch.serverId,ch.name,field,ticket));
      const od=get('od'), level=get('itemLevel'), nightmare=get('nightmare');
      cell(row,ch.name);cell(row,ch.className||'—');cell(row,format(level?.amount??ch.itemLevel),level);
      cell(row,format(ch.naddolK)+'k');
      const o1=od?.amount??ch.od1,o2=od?.bonus??ch.od2;
      cell(row,format(o1),od);cell(row,format(o2),od);
      cell(row,o1==null&&o2==null?'—':format(Number(o1||0)+Number(o2||0)),od);
      for(const task of ordered){
        if(task.label==='악몽'&&nightmare){
          cell(row,format(nightmare.amount)+' / '+(task.maxCount||14)+(nightmare.bonus?' +'+nightmare.bonus:''),nightmare);continue;
        }
        if(task.type==='count'){
          const value=ch.customCounts?.[task.key];
          cell(row,value==null?'—':format(value)+' / '+task.maxCount);
        }else{
          const done=(task.custom?ch.customCompleted:ch.completed||[])?.includes(task.key);
          const c=cell(row,done?'완료':'미완료');if(done)c.classList.add('hw-test-complete');
        }
      }
      cell(row,ch.od1Membership===1?'✓':'—');
      for(const id of ticketIds){const t=get('sanctuary',id);cell(row,format(t?.amount),t);}
    }
  }
  async function update(action,full=false){
    if(!allowed||!active||busy)return;
    const current=generation;busy=true;controls();msg.textContent='';
    try{
      if(action){const result=await action();if(current!==generation)return;
        if(result?.token){$('hwTestKey').value=result.token;$('hwTestKeyRow').hidden=false;}}
      const [next,base]=await Promise.all([request(path),full||!baseline?request('/api/admin/homework-test'):Promise.resolve(baseline)]);
      if(current!==generation||!active)return;
      state=next;baseline=base;render();if(action)msg.textContent='설정 저장 완료';
    }catch(e){
      if(current!==generation)return;
      if([401,403,404].includes(e.status)){hide();return;}
      msg.textContent=e.message;
      if(state&&baseline)render();
    }finally{if(current===generation){busy=false;controls();}}
  }
  function setActive(value){
    if(active===value)return;
    active=value;generation++;busy=false;clearKey();
    if(value)void update(null,true);else {baseline=null;state=null;controls();}
  }
  function save(){const selected=fields.reduce((n,f)=>n+(f.checked?Number(f.value):0),0);
    if(enabled.checked&&!selected){msg.textContent='동기화할 항목을 선택해 주세요.';if(state)render();return;}
    void update(()=>request(path,'POST',{enabled:enabled.checked,fields:selected}));}
  enabled.addEventListener('change',save);fields.forEach(f=>f.addEventListener('change',save));
  pair.addEventListener('click',()=>void update(()=>request(path+'/pair','POST',{})));
  revoke.addEventListener('click',()=>{clearKey();void update(()=>request(path+'/pair','DELETE'));});
  reload.addEventListener('click',()=>void update(null,true));
  window.addEventListener('focus',()=>{if(nickname)void check();});
  setInterval(()=>{if(active&&allowed)void update(null,false);},30000);
  controls();
  return {setUser,setActive,allowed:()=>allowed};
}
