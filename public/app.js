import { estimatedOd1, nextOdRecoveryAt, OD1_INPUT_MAX, OD2_INPUT_MAX } from "./od-recovery.js";
import { setupHomeworkTest } from "./homework-test.js?v=1";
const $ = id => document.getElementById(id);
$('hwCountErrorClose')?.addEventListener('click', () => $('hwCountErrorDialog')?.close());
function showHomeworkPopup(title, message) {
  const dialog = $('hwCountErrorDialog');
  if (!dialog) { window.alert(message); return; }
  $('hwCountErrorTitle').textContent = title;
  $('hwCountErrorText').textContent = message;
  if (!dialog.open) dialog.showModal();
}
let user = null;
let characters = [];
let bulkRefresh = { last: null, active: null };
let editId = null;
let servers = [];
const serverById = new Map();
const DEFAULT_SERVER_ID = 2003; // 트리니엘

function populateServerSelect(selectedId = DEFAULT_SERVER_ID) {
  const select = $('serverId');
  select.replaceChildren();
  select.add(new Option('서버를 선택하세요', ''));
  for (const faction of ['마족', '천족']) {
    const group = document.createElement('optgroup');
    group.label = faction;
    for (const server of servers.filter(item => item.faction === faction)) {
      group.append(new Option(server.name, String(server.id)));
    }
    select.append(group);
  }
  if (selectedId != null && !serverById.has(Number(selectedId))) {
    // 과거 데이터에 매핑되지 않은 서버가 있어도 기존 선택값을 잃지 않음
    select.add(new Option('기존 서버 (목록에 없음)', String(selectedId)));
  }
  select.value = selectedId != null ? String(selectedId) : '';
}

async function loadServers() {
  const result = await api('/api/servers');
  servers = result.servers || [];
  serverById.clear();
  servers.forEach(server => serverById.set(Number(server.id), server));
  if (!servers.length) throw new Error('서버 목록을 불러오지 못했습니다.');
  populateServerSelect();
}


async function api(path, method = 'GET', body) {
  const response = await fetch(path, {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    ...(body !== undefined ? {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    } : {})
  });
  let result;
  try { result = await response.json(); }
  catch { throw new Error('서버 응답을 읽지 못했습니다.'); }
  if (!response.ok) throw new Error(result.error || '요청에 실패했습니다.');
  return result;
}

const homeworkTest = setupHomeworkTest(() => {
  if (activeSection === 'homework-test') void switchSection('characters');
});

function showApp(nickname) {
  user = { nickname };
  resetHomeworkView();
  $('loginView').hidden = true;
  $('appView').hidden = false;
  $('logout').hidden = false;
  $('currentNick').textContent = `${nickname} 님`;
  homeworkTest.setUser(nickname);
}

function showLogin() {
  user = null;
  homeworkTest.setUser(null);
  resetHomeworkView();
  $('loginView').hidden = false;
  $('appView').hidden = true;
  $('logout').hidden = true;
  $('currentNick').textContent = '';
}

function addCell(row, value) {
  const cell = row.insertCell();
  cell.textContent = String(value ?? '');
  return cell;
}

function resetForm() {
  editId = null;
  $('characterForm').reset();
  if (servers.length) populateServerSelect();
  $('formTitle').textContent = '캐릭터 등록';
  $('saveCharacter').textContent = '조회 후 캐릭터 등록';
  $('cancelEdit').hidden = true;
  $('characterMessage').textContent = '';
}

function editCharacter(character) {
  editId = character.id;
  $('characterName').value = character.character_name;
  if (servers.length) populateServerSelect(character.server_id);
  $('formTitle').textContent = '캐릭터 수정';
  $('saveCharacter').textContent = '조회 후 변경 저장';
  $('cancelEdit').hidden = false;
  $('characterMessage').textContent = '';
  $('characterName').focus();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

async function deleteCharacter(character) {
  if (!confirm(`${character.character_name} 캐릭터를 삭제할까요?`)) return;
  try {
    await api(`/api/characters/${character.id}`, 'DELETE');
    if (editId === character.id) resetForm();
    await loadCharacters();
  } catch (error) {
    $('characterMessage').textContent = error.message;
  }
}

async function refreshCharacter(character, button) {
  button.disabled = true;
  const message = $('characterMessage');
  message.textContent = `${character.character_name} 전투력 갱신 중...`;
  try {
    await api(`/api/characters/${character.id}/refresh`, 'POST');
    await loadCharacters();
    message.textContent = `${character.character_name} 전투력 갱신 완료`;
  } catch (error) {
    message.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

// 로그인 닉네임과 캐릭터 소유자를 같은 규칙으로 비교한다.
function nicknameKey(value) {
  return String(value ?? '').trim().normalize('NFC').toLocaleLowerCase('ko-KR');
}

// 로그인한 소유자의 캐릭터를 맨 위에 배치한다.
// 나머지 소유자는 가나다순으로 묶고, 각 소유자의 캐릭터는 남툴 높은 순으로 정렬한다.
function orderedCharacters(items, currentNickname) {
  const mine = nicknameKey(currentNickname);
  const compare = (a, b) => String(a ?? '').localeCompare(String(b ?? ''), 'ko-KR', {
    sensitivity: 'base', numeric: true
  });
  const power = item => {
    const value = Number(item.naddol_k);
    return Number.isFinite(value) ? value : 0;
  };
  return [...items].sort((a, b) => {
    const aMine = Boolean(mine) && nicknameKey(a.owner_name) === mine;
    const bMine = Boolean(mine) && nicknameKey(b.owner_name) === mine;
    if (aMine !== bMine) return aMine ? -1 : 1;
    return compare(a.owner_name, b.owner_name)
      || power(b) - power(a)
      || compare(a.character_name, b.character_name)
      || compare(a.server_id, b.server_id)
      || Number(a.id) - Number(b.id);
  });
}

// 파티 편성에서는 해당 고정 참여자 이름으로 등록된 캐릭터만 선택한다.
function charactersForParticipant(items, participantNickname) {
  const owner = nicknameKey(participantNickname);
  if (!owner) return [];
  return items.filter(c => nicknameKey(c.owner_name) === owner)
    .sort((a, b) => String(a.character_name).localeCompare(String(b.character_name), 'ko-KR', {
      sensitivity: 'base', numeric: true
    }));
}

function renderCharacters() {
  $('characterCount').textContent = characters.length;
  $('ownerCount').textContent = new Set(characters.map(item => item.owner_name)).size;
  $('classCount').textContent = new Set(characters.map(item => item.class_name)).size;
  const body = $('characterRows');
  body.replaceChildren();
  if (!characters.length) {
    const cell = body.insertRow().insertCell();
    cell.colSpan = 9;
    cell.textContent = '등록된 캐릭터가 없습니다. 캐릭터명과 서버를 선택해 등록해 보세요.';
    return;
  }
  for (const item of orderedCharacters(characters, user?.nickname)) {
    const row = body.insertRow();
    if (nicknameKey(item.owner_name) === nicknameKey(user?.nickname)) {
      row.classList.add('my-character-row');
    }
    addCell(row, item.owner_name);
    addCell(row, item.character_name);
    addCell(row, serverById.get(Number(item.server_id))?.name || '서버 확인 필요');
    addCell(row, item.class_name);
    addCell(row, Number(item.item_level).toLocaleString('ko-KR'));
    addCell(row, `${Number(item.naddol_k).toLocaleString('ko-KR', {maximumFractionDigits:2})}k`);
    addCell(row, item.synced_at
      ? new Date(item.synced_at * 1000).toLocaleString('ko-KR', {timeZone:'Asia/Seoul'})
      : '미조회 (기존 등록)');
    addCell(row, item.updated_by);
    const controls = row.insertCell();
    const refresh = document.createElement('button');
    refresh.className = 'secondary small';
    refresh.textContent = '전투력 갱신';
    refresh.addEventListener('click', () => refreshCharacter(item, refresh));
    const edit = document.createElement('button');
    edit.className = 'secondary small';
    edit.textContent = '수정';
    edit.style.marginLeft = '6px';
    edit.addEventListener('click', () => editCharacter(item));
    const del = document.createElement('button');
    del.className = 'danger small';
    del.textContent = '삭제';
    del.style.marginLeft = '6px';
    del.addEventListener('click', () => deleteCharacter(item));
    controls.append(refresh, edit, del);
  }
}

function renderBulkRefreshStatus() {
  const label = $('characterBulkRefreshTime');
  if (!label) return;
  const {last, active} = bulkRefresh || {};
  const when = last?.finished_at ? new Date(Number(last.finished_at) * 1000).toLocaleString('ko-KR', {
    timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false
  }) : '';
  const previous = when
    ? `최근 전체 갱신: ${when} · ${Number(last.success_count || 0)}/${Number(last.total_count || 0)}명`
    : '최근 전체 갱신: 아직 없음';
  if (active) {
    const completed = Number(active.success_count || 0) + Number(active.failed_count || 0);
    label.textContent = `${previous} | 현재 갱신 중 ${completed}/${Number(active.total_count || 0)}명`;
    label.title = '등록된 캐릭터를 순서대로 갱신하고 있습니다.';
    return;
  }
  label.textContent = previous;
  label.title = Number(last?.failed_count || 0)
    ? `조회 실패 ${last.failed_count}명은 기존 정보를 유지했습니다.`
    : '매일 오전 6시 · 오후 6시 (한국시간) 자동 갱신';
}

async function loadCharacters() {
  const response = await api('/api/characters');
  characters = response.characters;
  bulkRefresh = response.bulkRefresh || {last:null,active:null};
  renderCharacters();
  renderBulkRefreshStatus();
}

$('loginForm').addEventListener('submit', async event => {
  event.preventDefault();
  const button = $('loginForm').querySelector('button[type=submit]');
  button.disabled = true;
  $('loginMessage').textContent = '';
  try {
    const response = await api('/api/login', 'POST', {
      nickname: $('nickname').value.trim(),
      accessCode: $('accessCode').value
    });
    $('accessCode').value = '';
    showApp(response.nickname);
    await loadServers();
    await loadCharacters();
  } catch (error) {
    (user ? $('characterMessage') : $('loginMessage')).textContent = error.message;
  } finally { button.disabled = false; }
});

$('logout').addEventListener('click', async () => {
  try {
    await api('/api/logout', 'POST');
    resetForm();
    showLogin();
  } catch (error) { $('characterMessage').textContent = error.message; }
});

$('characterForm').addEventListener('submit', async event => {
  event.preventDefault();
  const button = $('saveCharacter');
  button.disabled = true;
  $('characterMessage').textContent = '캐릭터 정보 조회 및 저장 중...';
  try {
    const payload = {
      characterName: $('characterName').value.trim(),
      serverId: Number($('serverId').value)
    };
    await api(editId === null ? '/api/characters' : `/api/characters/${editId}`,
      editId === null ? 'POST' : 'PUT', payload);
    resetForm();
    await loadCharacters();
    $('characterMessage').textContent = '캐릭터 정보 조회 및 저장 완료';
  } catch (error) {
    $('characterMessage').textContent = error.message;
  } finally { button.disabled = false; }
});

$('cancelEdit').addEventListener('click', resetForm);
$('refresh').addEventListener('click', () => loadCharacters().catch(error => {
  $('characterMessage').textContent = error.message;
}));

(async () => {
  try {
    const response = await api('/api/me');
    showApp(response.nickname);
    await loadServers();
    await loadCharacters();
  } catch (error) {
    if (user) $('characterMessage').textContent = error.message;
    else showLogin();
  }
})();


// =====================================================
// 성역 일정: 4 델트라스 / 3 무스펠 / 2 침식 독립 관리
// =====================================================
const sanctuaryNames = { '4': '4성역 · 델트라스', '3': '3성역 · 무스펠', '2': '2성역 · 침식' };
const weekDayNames = ['수', '목', '금', '토', '일', '월', '화'];
const availabilityLabels = { '': '미입력', am: '오전 가능', pm: '오후 가능', yes: '가능', no: '불가능' };
const availabilityInputOptions = [['', '미입력'], ['am', '오전 가능'], ['pm', '오후 가능'], ['yes', '가능'], ['no', '불가능']];
let activeSection = 'characters';
let activeWeek = sanctuaryWednesdayForCurrentCycle();
let sanctuaryRows = [];
let sanctuaryIsMember = false;
let activeSanctuaryView = 'schedule';
let sanctuaryPartyRows = [];
const PARTY_MARKS = [['', '징표 없음'], ['1','1'], ['2','2'], ['3','3'], ['4','4'], ['5','5'], ['star','★ 별'], ['skull','☠ 해골'], ['moon','☾ 달']];
const PARTY_MARK_SYMBOLS = { '1':'1', '2':'2', '3':'3', '4':'4', '5':'5', star:'★', skull:'☠', moon:'☾' };
function appendMarkOptions(select) {
  for (const [value, label] of PARTY_MARKS) select.add(new Option(label, value));
}
function markText(value) { return PARTY_MARK_SYMBOLS[value] || ''; }
const FORCE_COUNT = 4;
const PARTIES_PER_FORCE = 2;
const PARTY_CAPACITY = 5;
const TOTAL_PARTIES = FORCE_COUNT * PARTIES_PER_FORCE;


function shiftDay(date, days) {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
function wednesdayFor(date) {
  const d = new Date(date + 'T00:00:00Z');
  return shiftDay(date, -((d.getUTCDay() + 4) % 7));
}
// AION2_SANCTUARY_MONDAY_RESET_KEEP_WED_TUE_V2
// Calendar columns remain Wed..Tue. At Monday midnight, switch to the next
// Wednesday's seven-day view; do not switch again on Wednesday morning.
function sanctuaryWednesdayForCurrentCycle() {
  const kstDay = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
  return wednesdayFor(shiftDay(kstDay, 2));
}
function shortDate(date) {
  return `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;
}
function weekDates() {
  return weekDayNames.map((_, idx) => shiftDay(activeWeek, idx));
}
function createAvailabilityEditor() {
  const container = $('scheduleEditor');
  container.replaceChildren();
  weekDates().forEach((date, idx) => {
    const wrap = document.createElement('div');
    wrap.className = 'availability-item';
    const label = document.createElement('label');
    label.htmlFor = `avail-${idx}`;
    label.textContent = `${weekDayNames[idx]} · ${shortDate(date)}`;
    const select = document.createElement('select');
    select.id = `avail-${idx}`;
    select.name = `day-${idx}`;
    for (const [value, text] of availabilityInputOptions) select.add(new Option(text, value));
    select.value = ''; // 아무 입력도 없는 주간 일정의 기본값은 반드시 미입력
    wrap.append(label, select);
    container.append(wrap);
  });
  const dates = weekDates();
  $('weekLabel').textContent = `${activeWeek} ~ ${dates[6]}`;
}
function getMyRow() {
  return sanctuaryRows.find(row => row.nickname.toLocaleLowerCase('ko-KR') === user.nickname.toLocaleLowerCase('ko-KR'));
}
// 각 요일에 실제로 가능 여부를 선택한 참여자만 비교한다.
// '미입력'은 제외하지만, 명시적으로 선택한 '불가능'은 계산에 포함한다.
// 선택한 사람이 0명이면 해당 요일을 추천하지 않는다.
function calculateCommonAvailability(rows) {
  const available = [];
  for (let day = 0; day < 7; day++) {
    const answered = rows
      .map(row => row.statuses?.[day] ?? '')
      .filter(status => ['yes', 'am', 'pm', 'no'].includes(status));
    if (answered.length === 0) continue;
    const morning = answered.every(status => status === 'yes' || status === 'am');
    const afternoon = answered.every(status => status === 'yes' || status === 'pm');
    const kind = morning && afternoon ? 'yes' : morning ? 'am' : afternoon ? 'pm' : '';
    if (kind) available.push({index:day, kind, responded:answered.length, total:rows.length});
  }
  return available;
}
function renderCommonDays(available, dates) {
  const target = $('allAvailableDays');
  target.replaceChildren();
  if (!available.length) {
    const empty = document.createElement('span');
    empty.className = 'empty-days';
    empty.textContent = '일정을 입력한 참여자 기준으로 가능한 요일이 없습니다.';
    target.append(empty);
    return;
  }
  for (const entry of available) {
    const pill = document.createElement('span');
    pill.className = 'day-pill' + (entry.kind === 'pm' ? ' pm-only' : entry.kind === 'am' ? ' am-only' : '');
    const status = entry.kind === 'yes' ? '가능' : entry.kind === 'am' ? '오전' : '오후';
    const title = document.createElement('strong');
    title.textContent = `${weekDayNames[entry.index]}요일 ${shortDate(dates[entry.index])} (${status})`;
    const count = document.createElement('small');
    count.className = 'respondent-count';
    count.textContent = `${entry.responded}/${entry.total}명 입력 기준`;
    pill.append(title, count);
    target.append(pill);
  }
}

function renderSanctuary() {
  const mine = getMyRow();
  createAvailabilityEditor();
  const syncPanel = $('syncSchedulePanel');
  syncPanel.hidden = activeSection === '2';
  if (activeSection !== '2') {
    $('syncScheduleText').textContent = '4성역과 3성역에 공통으로 등록된 참여자의 가능 여부는 하나의 일정으로 관리됩니다. 어느 한쪽에서 저장하면 다른 탭에 별도 저장 없이 자동 반영됩니다. 일정 비고도 4·3성역에서 자동 동기화됩니다. 캐릭터별 파티 비고는 성역별로 유지됩니다.';
  }
  $('scheduleNickname').textContent = `${user.nickname} 님`;
  const mineStatuses = mine?.statuses || Array(7).fill('');
  mineStatuses.forEach((status, index) => {
    const select = $(`avail-${index}`);
    select.value = status;
  });
  $('scheduleNote').value = mine?.note || '';
  $('saveSchedule').disabled = !sanctuaryIsMember;
  $('clearSchedule').disabled = !sanctuaryIsMember;
  if (!sanctuaryIsMember) {
    $('scheduleMessage').textContent = '현재 성역의 고정 명단에 없습니다. 아래 명단 관리에서 닉네임을 먼저 추가하세요.';
  } else if ($('scheduleMessage').textContent.startsWith('현재 성역의 고정 명단에')) {
    $('scheduleMessage').textContent = '';
  }
  $('scheduleCount').textContent = `고정 참여 ${sanctuaryRows.length}명`;
  $('memberCount').textContent = `${sanctuaryRows.length}명`;
  const chips = $('memberChips');
  chips.replaceChildren();
  for (const person of sanctuaryRows) {
    const chip = document.createElement('span');
    chip.className = 'member-chip';
    chip.append(document.createTextNode(person.nickname));
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = '×';
    button.title = `${person.nickname} 명단에서 제외`;
    button.addEventListener('click', () => removeMember(person.nickname));
    chip.append(button);
    chips.append(chip);
  }
  const summary = $('scheduleSummary');
  summary.replaceChildren();
  weekDates().forEach((date, idx) => {
    const yes = sanctuaryRows.filter(row => row.statuses[idx] === 'yes').length;
    const am = sanctuaryRows.filter(row => row.statuses[idx] === 'am').length;
    const pm = sanctuaryRows.filter(row => row.statuses[idx] === 'pm').length;
    const no = sanctuaryRows.filter(row => row.statuses[idx] === 'no').length;
    const tile = document.createElement('div');
    const day = document.createElement('div');
    day.className = 'sumdate';
    day.textContent = `${weekDayNames[idx]} ${shortDate(date)}`;
    const content = document.createElement('div');
    content.className = 'sumcount';
    const morning = document.createElement('div');
    morning.textContent = `오전: ${yes + am}명`;
    const afternoon = document.createElement('div');
    afternoon.textContent = `오후: ${yes + pm}명`;
    content.append(morning, afternoon);
    if (no) {
      const unavailable = document.createElement('div');
      unavailable.className = 'sum-unavailable';
      unavailable.textContent = `불가능: ${no}명`;
      content.append(unavailable);
    }
    tile.append(day, content);
    summary.append(tile);
  });
  renderCommonDays(calculateCommonAvailability(sanctuaryRows), weekDates());
  const body = $('scheduleRows');
  body.replaceChildren();
  if (!sanctuaryRows.length) {
    const cell = body.insertRow().insertCell();
    cell.colSpan = 10;
    cell.textContent = '고정 참여자가 없습니다. 위 명단 관리에서 참여자를 추가해 주세요.';
  }
  for (const person of sanctuaryRows) {
    const row = body.insertRow();
    if (person.nickname.toLocaleLowerCase('ko-KR') === user.nickname.toLocaleLowerCase('ko-KR')) row.className = 'mine-row';
    addCell(row, person.nickname);
    person.statuses.forEach(status => {
      const cell = addCell(row, availabilityLabels[status] || '미입력');
      cell.className = 'schedule-cell ' + ({yes:'status-yes',am:'status-am',pm:'status-pm',no:'status-no'}[status] || '');
    });
    addCell(row, person.note || '-');
    addCell(row, person.updatedAt ? new Date(person.updatedAt * 1000).toLocaleString('ko-KR', {timeZone:'Asia/Seoul'}) : '-');
  }
}
async function loadSanctuary() {
  if (!user || !['4','3','2'].includes(activeSection)) return;
  syncCurrentWeek();
  const sectionWhenRequested = activeSection;
  const weekWhenRequested = activeWeek;
  const query = new URLSearchParams({ sanctuary: sectionWhenRequested, weekStart: weekWhenRequested });
  const result = await api('/api/sanctuary?' + query.toString());
  if (activeSection !== sectionWhenRequested || activeWeek !== weekWhenRequested) return;
  sanctuaryRows = result.entries;
  sanctuaryIsMember = !!result.isMember;
  renderSanctuary();
}
async function switchSection(section) {
  if (section === 'homework-test' && !homeworkTest.allowed()) return;
  activeSection = section;
  homeworkTest.setActive(section === 'homework-test');
  document.body.classList.toggle('homework-mode', section === 'homework' || section === 'homework-test');
  document.body.classList.toggle('content-schedule-mode', section === 'contents');
  document.querySelectorAll('[data-section]').forEach(button => {
    button.classList.toggle('active', button.dataset.section === section);
    button.setAttribute('aria-selected', button.dataset.section === section ? 'true' : 'false');
  });
  $('characterPanel').hidden = section !== 'characters';
  $('sanctuaryPanel').hidden = !['4','3','2'].includes(section);
  $('homeworkPanel').hidden = section !== 'homework';
  $('homeworkTestPanel').hidden = section !== 'homework-test';
  $('contentSchedulePanel').hidden = section !== 'contents';
  // AION2_INQUIRIES_V1
  $('inquiriesPanel').hidden = section !== 'inquiries';
  if (section === 'homework') {
    try { await loadHomework(); }
    catch(error) { $('hwMessage').textContent = error.message; }
    return;
  }
  if (section === 'contents' || section === 'inquiries' || section === 'homework-test') return;
  if (section !== 'characters') {
    $('sanctuaryTitle').textContent = sanctuaryNames[section];
    $('scheduleMessage').textContent = '';
    updateSanctuaryView();
    try {
      await loadSanctuary();
      if (activeSanctuaryView === 'party') await loadPartyRoster();
    } catch (error) {
      (activeSanctuaryView === 'party' ? $('partyMessage') : $('scheduleMessage')).textContent = error.message;
    }
  }
}

document.querySelectorAll('[data-section]').forEach(button => {
  button.addEventListener('click', () => switchSection(button.dataset.section));
});
// 성역 일정은 매주 월요일 00:00(KST)에 다음 수~화 주차로 전환한다.
function syncCurrentWeek() {
  const current = sanctuaryWednesdayForCurrentCycle();
  if (current === activeWeek) return false;
  activeWeek = current;
  return true;
}
// 월요일 00:00(KST)에 계속 열어 둔 화면도 새 성역 주차로 전환한다.
setInterval(async () => {
  if (!syncCurrentWeek() || !user) return;
  if (['4','3','2'].includes(activeSection)) {
    try { await loadSanctuary(); } catch(e) { $('scheduleMessage').textContent = e.message; }
  }
  if (activeSection === 'homework') {
    try { await loadHomework(); } catch(e) { $('hwMessage').textContent = e.message; }
  }
}, 60000);
$('reloadSchedule').addEventListener('click', async () => {
  try { await loadSanctuary(); $('scheduleMessage').textContent = ''; }
  catch (error) { $('scheduleMessage').textContent = error.message; }
});
$('scheduleForm').addEventListener('submit', async event => {
  event.preventDefault();
  if (!user || activeSection === 'characters') return;
  const button = $('saveSchedule');
  button.disabled = true;
  $('scheduleMessage').textContent = '저장 중...';
  try {
    const result = await api('/api/sanctuary', 'POST', {
      sanctuary: activeSection,
      weekStart: activeWeek,
      statuses: weekDayNames.map((_, idx) => $(`avail-${idx}`).value),
      note: $('scheduleNote').value.trim()
    });
    await loadSanctuary();
    $('scheduleMessage').textContent = result.synced
      ? '참여 일정이 저장되고, 다른 성역의 요일별 일정과 비고도 동기화되었습니다.'
      : '참여 일정이 저장되었습니다.';
  } catch (error) { $('scheduleMessage').textContent = error.message; }
  finally { button.disabled = false; }
});
$('clearSchedule').addEventListener('click', async () => {
  if (!user || activeSection === 'characters') return;
  if (!sanctuaryIsMember) {
    $('scheduleMessage').textContent = '고정 명단에 있는 참여자만 수정할 수 있습니다.';
    return;
  }
  const confirmText = activeSection === '2'
    ? '이번 주 2성역 가능 여부를 초기화할까요? 고정 명단은 유지됩니다.'
    : '이번 주 가능 여부를 초기화할까요? 4성역과 3성역에 함께 반영되며 고정 명단은 유지됩니다.';
  if (!confirm(confirmText)) return;
  const button = $('clearSchedule');
  button.disabled = true;
  try {
    await api('/api/sanctuary', 'POST', {
      sanctuary: activeSection,
      weekStart: activeWeek,
      statuses: Array(7).fill(''),
      note: ''
    });
    await loadSanctuary();
    $('scheduleMessage').textContent = activeSection === '2' ? '이번 주 일정이 초기화되었습니다.' : '이번 주 가능 여부가 초기화되어 4·3성역에 함께 반영되었습니다.';
  } catch (error) { $('scheduleMessage').textContent = error.message; }
  finally { button.disabled = false; }
});

// 고정 참여 인원은 한 번 등록하면 모든 주차의 전체 참여 일정에 표시된다.
$('membersForm').addEventListener('submit', async event => {
  event.preventDefault();
  if (!user || activeSection === 'characters') return;
  const names = $('memberNames').value.split(/[,\n\r]+/).map(x => x.trim()).filter(Boolean);
  if (!names.length) {
    $('membersMessage').textContent = '추가할 참여자 닉네임을 입력해 주세요.';
    return;
  }
  const button = $('addMembers');
  button.disabled = true;
  $('membersMessage').textContent = '명단 등록 중...';
  try {
    await api('/api/sanctuary/members', 'POST', { sanctuary: activeSection, nicknames: names });
    $('memberNames').value = '';
    await loadSanctuary();
    $('membersMessage').textContent = '고정 명단에 등록했습니다. 다른 주차에도 자동으로 표시됩니다.';
  } catch (error) { $('membersMessage').textContent = error.message; }
  finally { button.disabled = false; }
});

async function removeMember(nickname) {
  if (!confirm(`${nickname} 님을 이 성역의 고정 명단에서 제외할까요? 다른 성역의 명단과 일정은 유지됩니다.`)) return;
  $('membersMessage').textContent = '명단 변경 중...';
  try {
    await api('/api/sanctuary/members', 'DELETE', { sanctuary: activeSection, nickname });
    await loadSanctuary();
    $('membersMessage').textContent = `${nickname} 님을 이 성역 명단에서 제외했습니다.`;
  } catch (error) { $('membersMessage').textContent = error.message; }
}

// =====================================================
// 성역별 고정 참여 캐릭터 / 독립 파티 편성
// =====================================================
function updateSanctuaryView() {
  $('sanctuaryScheduleView').hidden = activeSanctuaryView !== 'schedule';
  $('sanctuaryPartyView').hidden = activeSanctuaryView !== 'party';
  document.querySelectorAll('[data-sanctuary-view]').forEach(button => {
    button.classList.toggle('active', button.dataset.sanctuaryView === activeSanctuaryView);
    button.setAttribute('aria-selected', String(button.dataset.sanctuaryView === activeSanctuaryView));
  });
}

document.querySelectorAll('[data-sanctuary-view]').forEach(button => {
  button.addEventListener('click', async () => {
    activeSanctuaryView = button.dataset.sanctuaryView;
    updateSanctuaryView();
    if (activeSanctuaryView === 'party') {
      try { await loadPartyRoster(); }
      catch (error) { $('partyMessage').textContent = error.message; }
    }
  });
});

async function loadPartyRoster() {
  if (!user || !['4','3','2'].includes(activeSection)) return;
  const requestedSection = activeSection;
  const result = await api('/api/sanctuary/roster?sanctuary=' + encodeURIComponent(requestedSection));
  if (activeSection !== requestedSection) return;
  sanctuaryPartyRows = result.members || [];
  if (rosterEditorSanctuary !== requestedSection) {
    rosterEditorSanctuary = requestedSection;
    rosterEditorOwner = '';
    rosterEditorCharacterId = null;
  }
  $('partyMessage').textContent = '';
  renderPartyRoster();
}

function memberInfo(member) {
  if (!member.character_id) return '캐릭터 연결 필요';
  const level = Number(member.item_level || 0).toLocaleString('ko-KR');
  const power = Number(member.naddol_k || 0).toLocaleString('ko-KR', { maximumFractionDigits:1 });
  return `${member.character_name} · ${member.class_name || '-'} · Lv ${level} · ${power}k`;
}

function partyPlace(member) {
  return member.party_number && member.slot_number ? `${member.party_number}:${member.slot_number}` : '';
}
function partyLabel(partyNumber) {
  return `${Math.ceil(partyNumber / PARTIES_PER_FORCE)}포스 · ${((partyNumber - 1) % PARTIES_PER_FORCE) + 1}파티`;
}

let rosterEditorOwner = '';
let rosterEditorCharacterId = null;
let rosterEditorSanctuary = '';

function renderPartyRoster() {
  const rows = sanctuaryPartyRows;
  const characterRows = rows.filter(row => row.character_id != null);
  const assigned = characterRows.filter(row => row.party_number != null);
  $('partyMemberTotal').textContent = `${characterRows.length}명`;
  $('partyAssignedTotal').textContent = `${assigned.length}명`;
  $('partyCountTotal').textContent = `${FORCE_COUNT}포스 · ${TOTAL_PARTIES}파티`;
  const times = characterRows.map(row => Number(row.synced_at) || 0).filter(Boolean);
  $('partyLastSynced').textContent = times.length
    ? `최근 전투력 갱신: ${new Date(Math.max(...times) * 1000).toLocaleString('ko-KR', {timeZone:'Asia/Seoul'})}`
    : '전투력 갱신 정보 없음';

  const dist = new Map();
  characterRows.forEach(row => { if (row.class_name) dist.set(row.class_name, (dist.get(row.class_name) || 0) + 1); });
  const chips = $('rosterClassDistribution');
  chips.replaceChildren();
  [...dist.entries()].sort((a,b)=>a[0].localeCompare(b[0],'ko')).forEach(([name, total]) => {
    const el = document.createElement('span');
    el.className = 'class-chip';
    el.textContent = `${name} ${total}`;
    chips.append(el);
  });
  if (!dist.size) chips.textContent = '등록된 참여 캐릭터가 없습니다.';

  const container = $('rosterMembers');
  container.replaceChildren();
  if (!rows.length) {
    container.textContent = '고정 참여자가 없습니다. 참여 일정 탭에서 먼저 고정 참여자를 등록해 주세요.';
  }
  // 참여자 + 캐릭터 2단 드롭다운: 행이 무한히 길어지는 문제를 방지한다.
  // 선택값을 저장 뒤 새로고침할 때에도 유지하며, DB 저장은 실제 characterId 기준이다.
  const previousOwner = container.querySelector('#rosterOwnerSelect')?.value || rosterEditorOwner;
  const previousCharacter = container.querySelector('#rosterCharacterSelect')?.value || String(rosterEditorCharacterId || '');
  container.replaceChildren();
  const owners = [...new Set(rows.map(row => row.nickname))].sort((a, b) => {
    const aMine = nicknameKey(a) === nicknameKey(user?.nickname);
    const bMine = nicknameKey(b) === nicknameKey(user?.nickname);
    return aMine !== bMine ? (aMine ? -1 : 1) : a.localeCompare(b, 'ko-KR');
  });
  if (!owners.length) {
    container.textContent = '고정 참여자가 없습니다. 참여 일정에서 참여자를 먼저 등록해 주세요.';
  } else {
    const selectors = document.createElement('div');
    selectors.className = 'roster-picker';
    const ownerField = document.createElement('label');
    ownerField.textContent = '참여자 선택';
    const ownerSelect = document.createElement('select');
    ownerSelect.id = 'rosterOwnerSelect';
    ownerSelect.setAttribute('aria-label', '참여자 선택');
    owners.forEach(nick => {
      const count = rows.filter(row => nicknameKey(row.nickname) === nicknameKey(nick) && row.character_id != null).length;
      ownerSelect.add(new Option(`${nick} (${count}캐릭터)`, nick));
    });
    ownerSelect.value = owners.includes(previousOwner) ? previousOwner :
      (owners.find(name => nicknameKey(name) === nicknameKey(user?.nickname)) || owners[0]);
    ownerField.append(ownerSelect);

    const characterField = document.createElement('label');
    characterField.textContent = '캐릭터 선택';
    const characterSelect = document.createElement('select');
    characterSelect.id = 'rosterCharacterSelect';
    characterSelect.setAttribute('aria-label', '수정할 캐릭터 선택');
    characterField.append(characterSelect);
    selectors.append(ownerField, characterField);
    const editor = document.createElement('div');
    editor.id = 'rosterSingleEditor';
    editor.className = 'roster-single-editor';
    container.append(selectors, editor);

    function showChosenCharacter() {
      editor.replaceChildren();
      const member = rows.find(row => String(row.character_id) === characterSelect.value &&
        nicknameKey(row.nickname) === nicknameKey(ownerSelect.value));
      if (!member) {
        editor.textContent = '해당 참여자의 등록 캐릭터가 없습니다. 캐릭터 관리에서 먼저 등록해 주세요.';
        rosterEditorCharacterId = null;
        return;
      }
      rosterEditorCharacterId = member.character_id;
      const taken = new Set(characterRows.map(partyPlace).filter(Boolean));
      const wrap = document.createElement('div');
      wrap.className = 'roster-single-body';
      const info = document.createElement('div');
      info.className = 'roster-single-info';
      const title = document.createElement('strong');
      title.textContent = member.character_name;
      const summary = document.createElement('span');
      const place = partyPlace(member);
      summary.textContent = `${member.class_name || '-'} · Lv ${Number(member.item_level || 0).toLocaleString('ko-KR')} · ${Number(member.naddol_k || 0).toLocaleString('ko-KR', {maximumFractionDigits:1})}k · ${place ? `${partyLabel(member.party_number)} · ${member.slot_number}번` : '미배정'}`;
      info.append(title, summary);
      const fields = document.createElement('div');
      fields.className = 'roster-single-fields';
      const partyField = document.createElement('label');
      partyField.textContent = '파티 위치';
      const partySelect = document.createElement('select');
      partySelect.setAttribute('aria-label', member.character_name + ' 파티 위치');
      partySelect.add(new Option('미배정', ''));
      for (let party = 1; party <= TOTAL_PARTIES; party++) {
        for (let slot = 1; slot <= PARTY_CAPACITY; slot++) {
          const value = `${party}:${slot}`;
          if (taken.has(value) && partyPlace(member) !== value) continue;
          partySelect.add(new Option(`${partyLabel(party)} · ${slot}번`, value));
        }
      }
      partySelect.value = partyPlace(member);
      partyField.append(partySelect);
      const markerField = document.createElement('label');
      markerField.textContent = '징표';
      const markSelect = document.createElement('select');
      markSelect.setAttribute('aria-label', member.character_name + ' 징표');
      appendMarkOptions(markSelect);
      markSelect.value = member.member_marker || '';
      markerField.append(markSelect);
      const noteField = document.createElement('label');
      noteField.textContent = '캐릭터 비고';
      const characterNote = document.createElement('input');
      characterNote.type = 'text';
      characterNote.maxLength = 150;
      characterNote.value = member.character_note || '';
      characterNote.placeholder = '예: 1넴 징표 담당';
      characterNote.setAttribute('aria-label', member.character_name + ' 캐릭터 비고');
      noteField.append(characterNote);
      fields.append(partyField, markerField, noteField);
      const saveAssignment = document.createElement('button');
      saveAssignment.type = 'button';
      saveAssignment.className = 'primary roster-single-save';
      saveAssignment.textContent = '변경사항 저장';
      saveAssignment.setAttribute('aria-label', member.character_name + ' 파티·징표·비고 저장');
      saveAssignment.addEventListener('click', async () => {
        const [p, slot] = partySelect.value ? partySelect.value.split(':').map(Number) : [null, null];
        rosterEditorOwner = ownerSelect.value;
        rosterEditorCharacterId = member.character_id;
        await updatePartySetting('/api/sanctuary/roster/assignment', {
          sanctuary: activeSection,
          nickname: member.nickname,
          characterId: member.character_id,
          partyNumber: p, slotNumber: slot,
          marker: markSelect.value,
          note: characterNote.value
        }, saveAssignment);
      });
      wrap.append(info, fields, saveAssignment);
      editor.append(wrap);
    }
    function populateChosenOwner(preferredCharacter = '') {
      rosterEditorOwner = ownerSelect.value;
      const mine = rows.filter(row => nicknameKey(row.nickname) === nicknameKey(ownerSelect.value) && row.character_id != null);
      characterSelect.replaceChildren();
      for (const member of mine) {
        const server = serverById.get(Number(member.server_id))?.name || '서버 미확인';
        characterSelect.add(new Option(`${member.character_name} · ${server} (${member.class_name || '-'})`, String(member.character_id)));
      }
      characterSelect.disabled = mine.length === 0;
      characterSelect.value = mine.some(row => String(row.character_id) === String(preferredCharacter))
        ? String(preferredCharacter) : (mine[0] ? String(mine[0].character_id) : '');
      showChosenCharacter();
    }
    ownerSelect.addEventListener('change', () => populateChosenOwner());
    characterSelect.addEventListener('change', showChosenCharacter);
    populateChosenOwner(previousCharacter);
  }

  const cards = $('partyCards');
  cards.replaceChildren();
  for (let force = 1; force <= FORCE_COUNT; force++) {
    const forceMembers = rows.filter(row =>
      row.party_number != null && Math.ceil(Number(row.party_number) / PARTIES_PER_FORCE) === force);
    // 빈 포스는 접힌 상태로 보여 주되 클릭하면 항상 펼칠 수 있다.
    const forceCard = document.createElement('details');
    forceCard.className = 'force-card' + (forceMembers.length ? ' has-members' : ' is-empty-force');
    forceCard.open = forceMembers.length > 0;
    const head = document.createElement('summary');
    head.className = 'force-title';
    const forceName = document.createElement('strong');
    forceName.textContent = `${force}포스`;
    const forceMeta = document.createElement('span');
    forceMeta.className = 'force-meta';
    forceMeta.textContent = `${forceMembers.length} / ${PARTIES_PER_FORCE * PARTY_CAPACITY}명`;
    head.append(forceName, forceMeta);
    forceCard.append(head);

    const parties = document.createElement('div');
    parties.className = 'force-parties';
    for (let withinForce = 1; withinForce <= PARTIES_PER_FORCE; withinForce++) {
      const party = (force - 1) * PARTIES_PER_FORCE + withinForce;
      const members = forceMembers
        .filter(row => Number(row.party_number) === party)
        .sort((a, b) => Number(a.slot_number) - Number(b.slot_number));
      const card = document.createElement('section');
      card.className = 'party-card' + (members.length ? ' party-populated' : ' party-empty');
      const heading = document.createElement('div');
      heading.className = 'party-heading';
      const title = document.createElement('h3');
      title.textContent = `${withinForce}파티`;
      const count = document.createElement('span');
      count.className = 'party-member-count';
      count.textContent = `${members.length}/${PARTY_CAPACITY}명`;
      heading.append(title, count);
      card.append(heading);

      if (members.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'party-empty-hint';
        empty.textContent = '배정된 캐릭터 없음';
        card.append(empty);
      }
      for (const member of members) {
        const line = document.createElement('div');
        line.className = 'party-entry';
        const slotNumber = document.createElement('span');
        slotNumber.className = 'party-entry-slot';
        slotNumber.textContent = String(member.slot_number);
        const body = document.createElement('div');
        body.className = 'party-entry-body';
        const top = document.createElement('div');
        top.className = 'party-entry-top';
        const who = document.createElement('div');
        who.className = 'party-entry-who';
        if (markText(member.member_marker)) {
          const marker = document.createElement('span');
          marker.className = 'assigned-marker';
          marker.textContent = markText(member.member_marker);
          marker.setAttribute('aria-label', `징표 ${PARTY_MARKS.find(([value]) => value === member.member_marker)?.[1] || member.member_marker}`);
          who.append(marker);
        }
        // 파티 편성에는 고정 참여자(소유자)의 닉네임이 아닌
        // 실제 연결/선택된 캐릭터명을 보여준다.
        const characterName = document.createElement('strong');
        characterName.textContent = member.character_id && member.character_name
          ? member.character_name : '캐릭터 미연결';
        who.append(characterName);
        const role = document.createElement('span');
        role.className = 'party-entry-role';
        role.textContent = member.class_name || '직업 미확인';
        top.append(who, role);
        body.append(top);
        if (member.character_id) {
          const stats = document.createElement('div');
          stats.className = 'party-entry-stats';
          const level = Number(member.item_level || 0).toLocaleString('ko-KR');
          const power = Number(member.naddol_k || 0).toLocaleString('ko-KR', {maximumFractionDigits:1});
          stats.textContent = `Lv ${level} · ${power}k`;
          body.append(stats);
        } else {
          const missing = document.createElement('div');
          missing.className = 'party-entry-stats';
          missing.textContent = '캐릭터 연결 필요';
          body.append(missing);
        }
        if (member.character_note?.trim()) {
          const note = document.createElement('div');
          note.className = 'party-entry-note';
          note.textContent = member.character_note.trim();
          body.append(note);
        }
        line.append(slotNumber, body);
        card.append(line);
      }
      if (members.length && members.length < PARTY_CAPACITY) {
        const remaining = document.createElement('div');
        remaining.className = 'party-remaining';
        remaining.textContent = `빈자리 ${PARTY_CAPACITY - members.length}명`;
        card.append(remaining);
      }
      parties.append(card);
    }
    forceCard.append(parties);
    cards.append(forceCard);
  }
}

async function updatePartySetting(path, payload, control) {
  control.disabled = true;
  $('partyMessage').textContent = '저장 중...';
  try {
    const section = activeSection;
    await api(path,'POST',payload);
    if (activeSection === section) await loadPartyRoster();
    $('partyMessage').textContent='편성이 저장되었습니다.';
  } catch (error) {
    $('partyMessage').textContent=error.message;
    try { await loadPartyRoster(); }
    catch { /* 최초 오류 메시지는 보존 */ }
    $('partyMessage').textContent=error.message;
  } finally { control.disabled = false; }
}

$('reloadPartyRoster').addEventListener('click', async ()=> {
  try { await loadPartyRoster(); }
  catch(error){ $('partyMessage').textContent=error.message; }
});


// =====================================================
// 닉네임별 숙제: 로그인 세션의 닉네임 기준으로 서버가 필터링
// =====================================================
let homeworkOdLiveUpdaters = [];
let homeworkData = null;
let homeworkOrderSaving = false;
let draggingHomeworkCharacterId = null;

// 사용자가 저장한 순서가 없으면 남툴 내림차순. 직접 정렬한 순서는 새 주에도 유지한다.
function orderHomeworkCharacters(items, savedIds) {
  const ranks = new Map((Array.isArray(savedIds) ? savedIds : []).map((id, index) => [Number(id), index]));
  const collator = new Intl.Collator('ko-KR', {numeric: true, sensitivity: 'base'});
  return [...items].sort((a, b) => {
    const ar = ranks.get(Number(a.id));
    const br = ranks.get(Number(b.id));
    if (ar !== undefined || br !== undefined) {
      if (ar === undefined) return 1;
      if (br === undefined) return -1;
      return ar - br;
    }
    return Number(b.naddolK || 0) - Number(a.naddolK || 0)
      || collator.compare(String(a.name), String(b.name))
      || Number(a.id) - Number(b.id);
  });
}

async function saveHomeworkCharacterOrder(ids) {
  if (!homeworkData || homeworkOrderSaving) return;
  const previous = [...(homeworkData.order || [])];
  const previousCharacters = [...homeworkData.characters];
  homeworkOrderSaving = true;
  homeworkData.order = [...ids];
  homeworkData.characters = orderHomeworkCharacters(homeworkData.characters, ids);
  renderHomework();
  $('hwMessage').textContent = '캐릭터 순서 저장 중...';
  try {
    const result = await api('/api/homework/order', 'POST', {characterIds: ids});
    homeworkData.order = result.characterIds;
    $('hwMessage').textContent = '캐릭터 순서를 저장했습니다. 주간 초기화 후에도 유지됩니다.';
  } catch (error) {
    homeworkData.order = previous;
    homeworkData.characters = previousCharacters;
    renderHomework();
    $('hwMessage').textContent = `순서를 저장하지 못했습니다: ${error.message}`;
  } finally { homeworkOrderSaving = false; }
}


// AION2_HOMEWORK_TASK_COLUMNS_V1: task column order belongs to the login nickname.
let homeworkTaskSaving = false;
let homeworkDraggingTask = null;
function orderedHomeworkTasks(data) {
  const builtins = (data?.tasks || []).map(t => ({...t,
    label:t.key === 'craft' ? '\uC624\uB4DC\uAD6C\uB9E4&\uC81C\uC791' : t.label}));
  const extras = (data?.customTasks || []);
  const merged = [...builtins,...extras];
  const byKey = new Map(merged.map(t => [t.key,t]));
  const order = Array.isArray(data?.taskOrder) ? data.taskOrder : [];
  return [...order.map(key => byKey.get(key)).filter(Boolean),
    ...merged.filter(t => !order.includes(t.key))];
}
async function saveHomeworkTaskOrder(keys) {
  if (!homeworkData || homeworkTaskSaving) return;
  const old = [...(homeworkData.taskOrder || [])];
  homeworkTaskSaving = true;
  homeworkData.taskOrder = [...keys];
  renderHomework();
  $('hwMessage').textContent = '\uC219\uC81C \uC5F4 \uC21C\uC11C \uC800\uC7A5 \uC911...';
  try {
    const result = await api('/api/homework/task-order','POST',{taskKeys:keys});
    homeworkData.taskOrder = result.taskOrder;
    $('hwMessage').textContent = '\uC219\uC81C \uC5F4 \uC21C\uC11C\uB97C \uC800\uC7A5\uD588\uC2B5\uB2C8\uB2E4. \uCD08\uAE30\uD654 \uD6C4\uC5D0\uB3C4 \uC720\uC9C0\uB429\uB2C8\uB2E4.';
  } catch (error) {
    homeworkData.taskOrder = old;
    renderHomework();
    $('hwMessage').textContent = error.message;
  } finally { homeworkTaskSaving = false; }
}
function renderHomeworkTaskHeaders(tasks) {
  const table = document.querySelector('.homework-table');
  const head = table?.querySelector('thead tr');
  if (!head) return;
  const all = [...head.querySelectorAll(':scope > th')];
  if (all.length < 8) return;
  // Keep 7 fixed character/od columns and the last membership column.
  for (const old of all.slice(7,-1)) old.remove();
  const membership = all[all.length-1];
  table.style.minWidth = tasks.length > 8
    ? `${Math.max(1240,1240 + (tasks.length - 8) * 88)}px` : '';
  for (const task of tasks) {
    const th = document.createElement('th');
    th.className = 'hw-task-column' + (task.custom ? ' hw-task-custom' : '') + (task.type === 'count' ? ' hw-task-count' : '');
    th.dataset.taskKey = task.key;
    const handle = document.createElement('span');
    handle.className = 'hw-task-grip';
    handle.textContent = '\u283F';
    handle.draggable = true;
    handle.tabIndex = 0;
    handle.setAttribute('role','button');
    handle.setAttribute('aria-label',`${task.label} \uC219\uC81C \uC5F4 \uC21C\uC11C \uBCC0\uACBD`);
    handle.title = '\uB4DC\uB798\uADF8\uD558\uAC70\uB098 \uC88C/\uC6B0 \uBC29\uD5A5\uD0A4\uB85C \uC774\uB3D9';
    const label = document.createElement('span');
    label.textContent = task.label;
    label.className = 'hw-task-caption';
    th.append(handle,label);
    if (task.custom) {
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'hw-task-delete';
      remove.textContent = '×';
      remove.title = `${task.label} 숙제 삭제`;
      remove.setAttribute('aria-label',`${task.label} 숙제 삭제`);
      remove.addEventListener('click', async event => {
        event.stopPropagation();
        if (!window.confirm(`'${task.label}' 숙제를 삭제할까요?\\n모든 캐릭터의 해당 숙제 기록도 함께 삭제됩니다.`)) return;
        remove.disabled = true;
        try {
          await api('/api/homework/custom-task','DELETE',{taskId:task.id});
          await loadHomework();
          $('hwMessage').textContent = `${task.label} 숙제를 삭제했습니다.`;
        } catch(error) {
          $('hwMessage').textContent = error.message;
          remove.disabled = false;
        }
      });
      th.append(remove);
    }
    head.insertBefore(th,membership);
    handle.addEventListener('dragstart',event => {
      if (homeworkTaskSaving) { event.preventDefault(); return; }
      homeworkDraggingTask = task.key;
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain',task.key);
      th.classList.add('hw-task-dragging');
    });
    handle.addEventListener('dragend',() => {
      homeworkDraggingTask = null;
      head.querySelectorAll('.hw-task-dragging,.hw-task-target').forEach(
        h => h.classList.remove('hw-task-dragging','hw-task-target'));
    });
    th.addEventListener('dragover',event => {
      if (!homeworkDraggingTask || homeworkTaskSaving) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      head.querySelectorAll('.hw-task-target').forEach(h => h.classList.remove('hw-task-target'));
      if (homeworkDraggingTask !== task.key) th.classList.add('hw-task-target');
    });
    th.addEventListener('drop',event => {
      if (!homeworkDraggingTask || homeworkTaskSaving) return;
      event.preventDefault();
      const dragged = homeworkDraggingTask;
      homeworkDraggingTask = null;
      head.querySelectorAll('.hw-task-dragging,.hw-task-target').forEach(
        h => h.classList.remove('hw-task-dragging','hw-task-target'));
      if (dragged === task.key) return;
      const keys = tasks.map(t => t.key).filter(k => k !== dragged);
      const i = keys.indexOf(task.key);
      if (i < 0) return;
      const after = event.clientX > th.getBoundingClientRect().left + th.offsetWidth / 2;
      keys.splice(i + (after ? 1 : 0),0,dragged);
      void saveHomeworkTaskOrder(keys);
    });
    handle.addEventListener('keydown',event => {
      if (!['ArrowLeft','ArrowRight'].includes(event.key) || homeworkTaskSaving) return;
      event.preventDefault();
      const keys = tasks.map(t => t.key);
      const i = keys.indexOf(task.key);
      const target = i + (event.key === 'ArrowLeft' ? -1 : 1);
      if (target < 0 || target >= keys.length) return;
      [keys[i],keys[target]] = [keys[target],keys[i]];
      void saveHomeworkTaskOrder(keys).then(() => {
        const next = [...head.querySelectorAll('.hw-task-grip')].find(
          el => el.getAttribute('aria-label')?.startsWith(`${task.label} `));
        next?.focus();
      });
    });
  }
}

function setupHomeworkTaskCreator() {
  const add = $('hwAddTask');
  const dialog = $('hwAddTaskDialog');
  const form = $('hwAddTaskForm');
  const cancel = $('hwAddTaskCancel');
  const titleInput = $('hwTaskTitle');
  if (!add || !dialog || !form || !cancel || !titleInput) return;

  async function createTask(title, taskType = 'toggle', maxCount = 0) {
    const existing = (homeworkData?.customTasks || []).some(task =>
      String(task.label || '').trim().toLocaleLowerCase() === title.trim().toLocaleLowerCase());
    if (existing) {
      showHomeworkPopup('이미 추가된 숙제', `'${title}' 숙제는 이미 목록에 추가되어 있습니다.`);
      return;
    }
    add.disabled = true;
    form.querySelectorAll('button').forEach(button => button.disabled = true);
    try {
      await api('/api/homework/custom-task','POST',{title,taskType,maxCount});
      dialog.close();
      await loadHomework();
      $('hwMessage').textContent = `${title} 숙제를 추가했습니다.`;
    } catch(error) {
      if (/already exists|이미 추가|중복/i.test(error.message || '')) {
        showHomeworkPopup('이미 추가된 숙제', `'${title}' 숙제는 이미 목록에 추가되어 있습니다.`);
      } else {
        $('hwMessage').textContent = error.message;
      }
    } finally {
      add.disabled = false;
      form.querySelectorAll('button').forEach(button => button.disabled = false);
    }
  }

  add.addEventListener('click', () => {
    titleInput.value = '';
    dialog.showModal();
    titleInput.focus();
  });
  cancel.addEventListener('click', () => dialog.close());

  dialog.querySelectorAll('[data-preset-task]').forEach(button => {
    button.addEventListener('click', () => {
      const title = button.dataset.presetTask;
      const maxCount = Number(button.dataset.maxCount);
      void createTask(title,button.dataset.taskType || 'count',maxCount);
    });
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const title = titleInput.value.trim();
    if (!title || title.length > 24) {
      $('hwMessage').textContent = '숙제 이름은 1~24자로 입력해 주세요.';
      return;
    }
    await createTask(title,'toggle',0);
  });
}
setupHomeworkTaskCreator();

function resetHomeworkView() {
  homeworkOdLiveUpdaters = [];
  homeworkData = null;
  $('hwTableView').hidden = true;
  $('hwRows').replaceChildren();
  $('hwMessage').textContent = '';
}
async function loadHomework() {
  if (!user) return;
  $('hwCurrentNick').textContent = `${user.nickname} 님의 숙제`;
  $('hwTableView').hidden = false;
  const result = await api('/api/homework');
  homeworkData = result;
  homeworkData.characters = orderHomeworkCharacters(result.characters || [], result.order || []);
  renderHomework();
}
async function saveHomeworkRowColor(character, color, row, picker) {
  const old = character.rowColor || '';
  character.rowColor = color;
  row.style.setProperty('--hw-row-color',color || 'transparent');
  row.classList.toggle('hw-colored-row',!!color);
  try {
    await api('/api/homework/row-color','POST',{characterId:Number(character.id),color});
    $('hwMessage').textContent = `${character.name} 행 색상을 저장했습니다.`;
  } catch(error) {
    character.rowColor = old;
    row.style.setProperty('--hw-row-color',old || 'transparent');
    row.classList.toggle('hw-colored-row',!!old);
    picker.value = old || '#263752';
    $('hwMessage').textContent = `색상 저장 실패: ${error.message}`;
  }
}
function renderHomework() {
  const taskColumns = homeworkData ? orderedHomeworkTasks(homeworkData) : [];
  if (homeworkData) renderHomeworkTaskHeaders(taskColumns);
  if (!homeworkData) return;
  const rows = homeworkData.characters || [];
  const tasks = (homeworkData.tasks || []).map(task => ({ ...task, label: task.label === '오드구매' ? '오드구매&제작' : task.label }));
  const completed = rows.reduce((sum, ch) => sum + taskColumns.filter(task => {
    if (task.type === 'count') {
      const count = ch.customCounts?.[task.key];
      return ['악몽','슈고'].includes(task.label) ? Number(count ?? task.maxCount) <= 0 : Number(count || 0) >= Number(task.maxCount || 0);
    }
    return task.custom ? (ch.customCompleted || []).includes(task.key) : (ch.completed || []).includes(task.key);
  }).length, 0);
  const possible = rows.length * taskColumns.length;
  $('hwCharacterCount').textContent = String(rows.length);
  $('hwCompletedCount').textContent = `${completed} / ${possible}`;
  $('hwCompletedPercent').textContent = `${possible ? Math.round(completed / possible * 100) : 0}%`;
  $('hwWeekLabel').textContent = `${homeworkData.weekStart} 시작 주간 · 일반 숙제: 수요일 05:00 · 어비스회랑: 수·토 21:00 초기화`;
  // AION2_OD_COUNTDOWN_SHARED_NOTES_V1: display live countdown beside Abyss schedule.
  const odCountdown = document.createElement('span');
  odCountdown.id = 'od1NextRecoveryCountdown';
  odCountdown.className = 'od1-next-recovery-countdown';
  $('hwWeekLabel').append(' · ', odCountdown);
  updateOd1NextRecoveryCountdown();
  const refillCountdown=document.createElement('span');
  refillCountdown.id='homeworkRefillCountdown';
  refillCountdown.className='od1-next-recovery-countdown';
  $('hwWeekLabel').append(' · ',refillCountdown);
  updateHomeworkRefillCountdown();
  const tbody = $('hwRows');
  homeworkOdLiveUpdaters = [];
  tbody.replaceChildren();
  if (!rows.length) {
    const row = tbody.insertRow();
    const cell = row.insertCell(); cell.colSpan = 8 + taskColumns.length;
    cell.textContent = '내 캐릭터가 등록되어 있지 않습니다. 캐릭터 관리에서 소유자 닉네임으로 캐릭터를 등록해 주세요.';
  }
  for (const character of rows) {
    const row = tbody.insertRow();
    row.dataset.characterId = String(character.id);
    row.style.setProperty('--hw-row-color',character.rowColor || 'transparent');
    row.classList.toggle('hw-colored-row',!!character.rowColor);
    const nameCell = row.insertCell();
    nameCell.className = 'hw-name-cell';
    const handle = document.createElement('span');
    handle.className = 'hw-drag-handle';
    handle.draggable = true;
    handle.tabIndex = 0;
    handle.setAttribute('role', 'button');
    handle.setAttribute('aria-label', `${character.name} 순서 변경: 드래그하거나 방향키 위아래 사용`);
    handle.title = '잡고 다른 캐릭터 위아래로 드래그 · 방향키 위아래로 이동';
    handle.textContent = '⠿';
    const name = document.createElement('span');
    name.className = 'hw-character-name';
    name.textContent = character.name;
    const picker = document.createElement('input');
    picker.type = 'color';
    picker.className = 'hw-row-color-picker';
    picker.value = character.rowColor || '#263752';
    picker.title = `${character.name} 행 색상 선택`;
    picker.setAttribute('aria-label',picker.title);
    picker.addEventListener('change',()=>void saveHomeworkRowColor(character,picker.value,row,picker));
    const clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'hw-row-color-reset';
    clear.textContent = '×';
    clear.title = `${character.name} 행 색상 초기화`;
    clear.setAttribute('aria-label',clear.title);
    clear.addEventListener('click',()=>void saveHomeworkRowColor(character,'',row,picker));
    nameCell.append(handle,name,picker,clear);
    handle.addEventListener('dragstart', event => {
      if (homeworkOrderSaving) { event.preventDefault(); return; }
      draggingHomeworkCharacterId = Number(character.id);
      row.classList.add('hw-dragging');
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', String(character.id));
    });
    handle.addEventListener('dragend', () => {
      draggingHomeworkCharacterId = null;
      tbody.querySelectorAll('.hw-dragging,.hw-drag-target').forEach(el => {
        el.classList.remove('hw-dragging', 'hw-drag-target');
      });
    });
    row.addEventListener('dragover', event => {
      if (draggingHomeworkCharacterId === null || homeworkOrderSaving) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      tbody.querySelectorAll('.hw-drag-target').forEach(el => el.classList.remove('hw-drag-target'));
      if (draggingHomeworkCharacterId !== Number(character.id)) row.classList.add('hw-drag-target');
    });
    row.addEventListener('drop', event => {
      if (draggingHomeworkCharacterId === null || homeworkOrderSaving) return;
      event.preventDefault();
      const dragged = draggingHomeworkCharacterId;
      const target = Number(character.id);
      draggingHomeworkCharacterId = null;
      tbody.querySelectorAll('.hw-dragging,.hw-drag-target').forEach(el => {
        el.classList.remove('hw-dragging', 'hw-drag-target');
      });
      if (dragged === target) return;
      const ids = rows.map(c => Number(c.id)).filter(id => id !== dragged);
      const i = ids.indexOf(target);
      if (i === -1) return;
      const after = event.clientY > row.getBoundingClientRect().top + row.getBoundingClientRect().height / 2;
      ids.splice(i + (after ? 1 : 0), 0, dragged);
      if (ids.every((id, index) => id === Number(rows[index].id))) return;
      void saveHomeworkCharacterOrder(ids);
    });
    // 키보드만으로도 행 순서를 변경할 수 있다.
    handle.addEventListener('keydown', event => {
      if (homeworkOrderSaving || !['ArrowUp','ArrowDown'].includes(event.key)) return;
      event.preventDefault();
      const ids = rows.map(c => Number(c.id));
      const i = ids.indexOf(Number(character.id));
      const other = i + (event.key === 'ArrowUp' ? -1 : 1);
      if (other < 0 || other >= ids.length) return;
      [ids[i], ids[other]] = [ids[other], ids[i]];
      void saveHomeworkCharacterOrder(ids).then(() => {
        const nextHandle = [...$('hwRows').querySelectorAll('.hw-drag-handle')]
          .find(el => el.getAttribute('aria-label')?.startsWith(`${character.name} 순서 변경:`));
        nextHandle?.focus();
      });
    });
    addCell(row, character.className || '-');
    addCell(row, Number(character.itemLevel || 0).toLocaleString('ko-KR'));
    addCell(row, `${Number(character.naddolK || 0).toLocaleString('ko-KR', {maximumFractionDigits:1})}k`);
    // Persistent od balances. Od1 is a client/server estimate from a timestamped manual snapshot.
    const od1Cell = row.insertCell();
    const od2Cell = row.insertCell();
    const sumCell = row.insertCell();
    sumCell.className = 'hw-od-total';
    const odValues = {od1: character.od1, od2: character.od2};
    const currentOd1 = () => estimatedOd1(
      character.od1Base, character.od1UpdatedAt, character.od1Membership
    );
    const displaySum = () => {
      const sum = Number(odValues.od1 || 0) + Number(odValues.od2 || 0);
      sumCell.textContent = sum.toLocaleString('ko-KR');
    };
    const od1Input = document.createElement('input');
    const od2Input = document.createElement('input');
    const odWarnings = {};
    const getOdMaximum = field => field === 'od1' ? OD1_INPUT_MAX : OD2_INPUT_MAX;
    const labelOd = field => field === 'od1' ? '오드1' : '오드2';
    const validateOdInput = (field, input) => {
      const limit = getOdMaximum(field);
      const val = input.value === '' ? null : Number(input.value);
      let message = '';
      if (val != null && (!Number.isSafeInteger(val) || val < 0)) {
        message = '0 이상의 정수를 입력해 주세요.';
      } else if (val !== null && val > limit) {
        message = `${labelOd(field)} 최대 ${limit.toLocaleString('ko-KR')} 초과`;
      }
      const warning = odWarnings[field];
      warning.textContent = message;
      warning.hidden = !message;
      input.classList.toggle('hw-od-invalid', !!message);
      input.setAttribute('aria-invalid', message ? 'true' : 'false');
      if (message) $('hwMessage').textContent = `${character.name} · ${message} (저장되지 않았습니다.)`;
      return !message;
    };
    for (const [field, input, cell] of [
      ['od1',od1Input,od1Cell],['od2',od2Input,od2Cell]
    ]) {
      input.type = 'number';
      input.inputMode = 'numeric';
      input.min = '0';
      input.max = String(getOdMaximum(field));
      input.step = '1';
      input.className = 'hw-od-input';
      input.value = character[field] == null ? '' : String(character[field]);
      input.placeholder = '—';
      input.setAttribute('aria-label', `${character.name} ${labelOd(field)} 입력, 최대 ${getOdMaximum(field)}`);
      const warning = document.createElement('span');
      warning.className = 'hw-od-warning';
      warning.hidden = true;
      warning.setAttribute('role', 'alert');
      odWarnings[field] = warning;
      input.addEventListener('input', () => {
        if (!validateOdInput(field, input)) {
          odValues[field] = field === 'od1' ? currentOd1() : character.od2;
          displaySum();
          return;
        }
        odValues[field] = input.value === '' ? null : Number(input.value);
        displaySum();
      });
      input.addEventListener('keydown', event => { if (event.key === 'Enter') input.blur(); });
      cell.append(input,warning);
    }
    const membershipCheckbox = document.createElement('input');
    membershipCheckbox.type = 'checkbox';
    membershipCheckbox.className = 'hw-membership-checkbox';
    membershipCheckbox.setAttribute('aria-label', `${character.name} 멤버십 사용`);
    membershipCheckbox.title = '체크: 오드1 3시간마다 +15 (회복 상한 840) / 미체크: +10 (회복 상한 560)';
    membershipCheckbox.checked = character.od1Membership === 1;

    const refreshOdLive = () => {
      if (od1Input.isConnected && document.activeElement !== od1Input && !od1Input.disabled && od1Input.getAttribute('aria-invalid') !== 'true') {
        const estimated = currentOd1();
        od1Input.value = estimated == null ? '' : String(estimated);
        odValues.od1 = estimated;
        displaySum();
      }
      od1Input.title = `오드1 자동 회복 예상치 · 다음 회복 ${new Date(nextOdRecoveryAt(Math.floor(Date.now()/1000))*1000).toLocaleString('ko-KR',{timeZone:'Asia/Seoul',hour:'2-digit',minute:'2-digit'})}`;
    };
    homeworkOdLiveUpdaters.push(refreshOdLive);
    function applyOdResult(result) {
      character.od1 = result.od1;
      character.od1Base = result.od1Base;
      character.od1UpdatedAt = result.od1UpdatedAt;
      character.od1Membership = result.od1Membership;
      character.od2 = result.od2;
      odValues.od2 = result.od2;
      membershipCheckbox.checked = result.od1Membership === 1;
      od2Input.value = result.od2 == null ? '' : String(result.od2);
      refreshOdLive();
    }
    for (const [field, input] of [['od1',od1Input],['od2',od2Input]]) {
      input.addEventListener('change', async () => {
        const original = field === 'od1' ? currentOd1() : character.od2;
        const next = input.value === '' ? null : Number(input.value);
        // Invalid values must remain visible for correction, not be saved.
        if (!validateOdInput(field, input)) return;
        if (next === original) return;
        od1Input.disabled = true;
        od2Input.disabled = true;
        membershipCheckbox.disabled = true;
        $('hwMessage').textContent = '오드 수량 저장 중...';
        try {
          const result = await api('/api/homework/od','POST', {
            characterId:character.id,field,value:next
          });
          applyOdResult(result);
          $('hwMessage').textContent = `${character.name} · ${field === 'od1' ? '오드1' : '오드2'} 저장 완료`;
        } catch (error) {
          input.value = original == null ? '' : String(original);
          odValues[field] = original;
          displaySum();
          $('hwMessage').textContent = error.message;
        } finally {
          od1Input.disabled = false;
          od2Input.disabled = false;
          membershipCheckbox.disabled = false;
          refreshOdLive();
        }
      });
    }
    membershipCheckbox.addEventListener('change', async () => {
      const original = character.od1Membership === 1;
      const chosen = membershipCheckbox.checked ? 1 : 0;
      if (original === membershipCheckbox.checked && character.od1Membership != null) return;
      od1Input.disabled = true;
      od2Input.disabled = true;
      membershipCheckbox.disabled = true;
      $('hwMessage').textContent = `${character.name} · 멤버십 설정 저장 중...`;
      try {
        const result = await api('/api/homework/od/membership','POST', {
          characterId:character.id,membership:chosen
        });
        applyOdResult(result);
        $('hwMessage').textContent = `${character.name} · 멤버십 ${chosen === 1 ? '적용' : '해제'} 완료`;
      } catch (error) {
        membershipCheckbox.checked = original;
        $('hwMessage').textContent = error.message;
      } finally {
        od1Input.disabled = false;
        od2Input.disabled = false;
        membershipCheckbox.disabled = false;
        refreshOdLive();
      }
    });
    refreshOdLive();
    displaySum();
    for (const task of taskColumns) {
      const cell = row.insertCell();
      if (task.type === 'count') {
        cell.className = 'hw-count-cell';
        const maxCount = Number(task.maxCount || 0);
        const storedCount = character.customCounts?.[task.key];
        const isRefillTask = ['악몽','슈고'].includes(task.label);
        let currentCount = storedCount == null ? (isRefillTask ? maxCount : 0) : Number(storedCount);
        const controls = document.createElement('div');
        controls.className = 'hw-count-controls';
        const minus = document.createElement('button');
        minus.type = 'button';
        minus.className = 'hw-count-step';
        minus.textContent = '−';
        minus.disabled = currentCount <= 0;
        const value = document.createElement('input');
        value.type = 'number';
        value.min = '0';
        value.max = String(maxCount);
        value.step = '1';
        value.inputMode = 'numeric';
        value.className = 'hw-count-input';
        value.value = String(currentCount);
        value.setAttribute('aria-label', `${character.name} ${task.label} 횟수 (0~${maxCount})`);
        const limit = document.createElement('span');
        limit.className = 'hw-count-limit';
        limit.textContent = `/${maxCount}`;
        const plus = document.createElement('button');
        plus.type = 'button';
        plus.className = 'hw-count-step';
        plus.textContent = '+';
        plus.disabled = currentCount >= maxCount;
        const countError = document.createElement('span');
        countError.className = 'hw-count-error';
        countError.hidden = true;
        countError.setAttribute('role', 'alert');
        const showCountError = () => {
          countError.textContent = '';
          countError.hidden = true;
          value.setAttribute('aria-invalid', 'true');
          const errorDialog = $('hwCountErrorDialog');
          $('hwCountErrorTitle').textContent = '횟수 입력 오류';
          $('hwCountErrorText').textContent = `횟수를 잘못 입력했습니다. ${task.label}은(는) 0~${maxCount}회까지 입력할 수 있습니다.`;
          if (errorDialog && !errorDialog.open) errorDialog.showModal();
        };
        const clearCountError = () => {
          countError.textContent = '';
          countError.hidden = true;
          value.removeAttribute('aria-invalid');
        };
        const setControlsDisabled = disabled => {
          minus.disabled = disabled || currentCount <= 0;
          plus.disabled = disabled || currentCount >= maxCount;
          value.disabled = disabled;
        };
        const saveCount = async next => {
          if (!Number.isInteger(next) || next < 0 || next > maxCount) {
            value.value = String(currentCount);
            showCountError();
            return;
          }
          clearCountError();
          if (next === currentCount) {
            value.value = String(currentCount);
            return;
          }
          setControlsDisabled(true);
          $('hwMessage').textContent = `${character.name} · ${task.label} 저장 중...`;
          try {
            await api('/api/homework/custom-count','POST',{
              characterId:character.id,taskId:task.id,count:next
            });
            currentCount = next;
            if (activeSection === 'homework') await loadHomework();
            $('hwMessage').textContent = `${character.name} · ${task.label} ${next}/${maxCount}회 저장 완료`;
          } catch(error) {
            value.value = String(currentCount);
            $('hwMessage').textContent = error.message;
            setControlsDisabled(false);
          }
        };
        const commitTypedCount = () => {
          if (value.value.trim() === '') {
            value.value = String(currentCount);
            showCountError();
            return;
          }
          const next = Number(value.value);
          if (!Number.isInteger(next) || next < 0 || next > maxCount) {
            value.value = String(currentCount);
            showCountError();
            return;
          }
          clearCountError();
          void saveCount(next);
        };
        value.addEventListener('change', commitTypedCount);
        value.addEventListener('keydown', event => {
          if (event.key === 'Enter') {
            event.preventDefault();
            value.blur();
          }
          if (event.key === 'Escape') {
            value.value = String(currentCount);
            value.blur();
          }
        });
        minus.addEventListener('click',() => { clearCountError(); if (currentCount > 0) void saveCount(currentCount - 1); });
        plus.addEventListener('click',() => { clearCountError(); if (currentCount < maxCount) void saveCount(currentCount + 1); });
        controls.append(minus,value,limit,plus);
        cell.append(controls);
        continue;
      }
      const button = document.createElement('button');
      const done = task.custom
        ? (character.customCompleted || []).includes(task.key)
        : character.completed.includes(task.key);
      button.type = 'button';
      button.className = 'hw-toggle' + (done ? ' done' : '');
      button.textContent = done ? '완료' : '미완료';
      button.setAttribute('aria-label', `${character.name} ${task.label}: ${done ? '완료' : '미완료'}`);
      button.addEventListener('click', async () => {
        button.disabled = true;
        $('hwMessage').textContent = '저장 중...';
        try {
          await api(task.custom ? '/api/homework/custom-progress' : '/api/homework',
            'POST', task.custom
              ? {characterId:character.id,taskId:task.id,completed:!done}
              : {characterId:character.id,taskKey:task.key,completed:!done});
          if (activeSection === 'homework') await loadHomework();
          $('hwMessage').textContent = `${character.name} · ${task.label} 저장 완료`;
        } catch(e) { $('hwMessage').textContent = e.message; }
        finally { button.disabled = false; }
      });
      cell.append(button);
    }
    const membershipCell = row.insertCell();
    membershipCell.className = 'hw-membership-cell';
    membershipCell.append(membershipCheckbox);
  }
}
// AION2_HOMEWORK_MANUAL_RESET_V1: clear ONLY completed tasks for this nickname.
$('hwReset').addEventListener('click', async () => {
  const resetButton = $('hwReset');
  if (!homeworkData || !user) {
    $('hwMessage').textContent = '숙제 현황을 먼저 불러와 주세요.';
    return;
  }
  const list = homeworkData.characters || [];
  const completed = list.reduce((n, ch) => n + (ch.completed?.length || 0) + (ch.customCompleted?.length || 0), 0);
  const customCountProgress = list.reduce((n, ch) => n + Object.values(ch.customCounts || {}).filter(value => Number(value) > 0).length, 0);
  const totalProgress = completed + customCountProgress;
  if (list.length === 0 || totalProgress === 0) {
    $('hwMessage').textContent = '현재 초기화할 완료 기록이나 횟수 기록이 없습니다.';
    return;
  }
  const accepted = window.confirm(
    `${user.nickname} 님의 캐릭터 ${list.length}명에 저장된 숙제 현황을 초기화할까요?\n\n` +
    '기본·직접 추가 숙제의 완료 기록이 초기화됩니다.\n' +
    '악몽·슈고 충전 횟수는 변경하지 않습니다.\n' +
    '직접 추가한 숙제 목록 자체는 삭제되지 않습니다.\n' +
    '오드1·오드2, 멤버십, 캐릭터 정렬 순서는 유지됩니다.\n' +
    '초기화한 기록은 자동 복원되지 않습니다.'
  );
  if (!accepted) return;
  resetButton.disabled = true;
  $('hwReload').disabled = true;
  $('hwMessage').textContent = '숙제 완료 기록을 초기화하는 중...';
  try {
    const result = await api('/api/homework/reset', 'POST', {confirm:true});
    await loadHomework();
    $('hwMessage').textContent = `초기화 완료: 완료 기록을 초기화했습니다. 악몽·슈고 충전 횟수와 숙제 목록, 오드, 멤버십, 정렬 순서는 유지됩니다.`;
  } catch (error) {
    $('hwMessage').textContent = `현황 초기화 실패: ${error.message}`;
  } finally {
    resetButton.disabled = false;
    $('hwReload').disabled = false;
  }
});

$('hwReload').addEventListener('click', async () => {
  try { await loadHomework(); }
  catch(error) { $('hwMessage').textContent = error.message; }
});

// Refresh the estimated number when a server refill boundary passes; no extra API requests.
setInterval(() => {
  if (activeSection !== 'homework' || !homeworkData) return;
  for (const refresh of homeworkOdLiveUpdaters) refresh();
}, 15_000);

// Live countdown uses the same official KST refill boundaries as the Od1 balance calculation.
function updateOd1NextRecoveryCountdown() {
  const target = $('od1NextRecoveryCountdown');
  if (!target || !target.isConnected || activeSection !== 'homework') return;
  const now = Math.floor(Date.now() / 1000);
  const next = nextOdRecoveryAt(now);
  const seconds = Math.max(0, next - now);
  const hh = String(Math.floor(seconds / 3600)).padStart(2, '0');
  const mm = String(Math.floor((seconds % 3600) / 60)).padStart(2, '0');
  const ss = String(seconds % 60).padStart(2, '0');
  const atKst = new Date((next + 9 * 3600) * 1000).toISOString().slice(11, 16);
  target.textContent = `오드1 다음 자연회복까지 ${hh}:${mm}:${ss} (${atKst} 예정)`;
}
function updateHomeworkRefillCountdown(){
  const target=$('homeworkRefillCountdown');
  if(!target||!target.isConnected||activeSection!=='homework')return;
  const kst=new Date(Date.now()+9*3600000),next=new Date(kst);
  next.setUTCHours(kst.getUTCHours()<5?5:kst.getUTCHours()<17?17:29,0,0,0);
  const seconds=Math.max(0,Math.floor((next-kst)/1000));
  const hh=String(Math.floor(seconds/3600)).padStart(2,'0'),mm=String(Math.floor(seconds%3600/60)).padStart(2,'0'),ss=String(seconds%60).padStart(2,'0');
  const at=String(next.getUTCHours()%24).padStart(2,'0')+':00';
  target.textContent=`악몽·슈고 다음 충전까지 ${hh}:${mm}:${ss} (${at} 예정)`;
}
// Server persists refill counts; these timers only update the labels.
setInterval(()=>{updateOd1NextRecoveryCountdown();updateHomeworkRefillCountdown();},1000);
