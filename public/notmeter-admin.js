const endpoint = '/api/admin/notmeter-pilot';
const timeInKorea = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', dateStyle: 'short', timeStyle: 'medium'
});
const labels = { od: '오드1·오드2', nightmare: '악몽', itemLevel: '아이템 레벨', sanctuary: '성역 입장권' };

export function setupNotMeterPilot(callApi) {
  const byId = id => document.getElementById(id);
  const panel = byId('notMeterPilot');
  const form = byId('notMeterSettings');
  const checkboxes = [...form.querySelectorAll('input[name="field"]')];
  const controls = byId('notMeterControls');
  const enabled = byId('notMeterEnabled');
  const pair = byId('notMeterPair');
  const revoke = byId('notMeterRevoke');
  const refresh = byId('notMeterRefresh');
  const rows = byId('notMeterRows');
  const message = byId('notMeterMessage');
  const connection = byId('notMeterConnection');
  const keyRow = byId('notMeterKeyRow');
  const keyInput = byId('notMeterKey');
  let state = null;
  let busy = false;
  let generation = 0;

  function clearKey() {
    keyInput.value = '';
    keyRow.hidden = true;
  }

  function buttons() {
    controls.disabled = busy || !state;
    pair.disabled = busy || !state;
    revoke.disabled = busy || !state?.paired;
    refresh.disabled = busy;
  }

  function setAvailable(available) {
    panel.hidden = !available;
    if (available) return;
    generation++;
    busy = false;
    state = null;
    panel.open = false;
    rows.replaceChildren();
    message.textContent = '';
    connection.textContent = '';
    clearKey();
    buttons();
  }

  function draw() {
    enabled.checked = state.enabled;
    for (const checkbox of checkboxes) checkbox.checked = Boolean(state.fields & Number(checkbox.value));
    pair.textContent = state.paired ? 'PC 연결 키 재발급' : 'PC 연결 키 발급';
    const status = state.enabled ? '동기화 켜짐' : '동기화 꺼짐';
    const pairing = state.paired ? 'PC 연결 키 발급됨' : 'PC 연결 키 미발급';
    const received = state.lastReceivedAt ? `마지막 수신 ${timeInKorea.format(state.lastReceivedAt)}` : '전송 대기 중';
    connection.textContent = [status, pairing, received].join(' · ');
    rows.replaceChildren();
    for (const item of state.observations) {
      let label = labels[item.field];
      let amount = item.amount.toLocaleString('ko-KR');
      if (item.field === 'od') amount += ` / ${item.bonus.toLocaleString('ko-KR')}`;
      if (item.field === 'nightmare') amount += ` + ${item.bonus.toLocaleString('ko-KR')} (기본 + 추가)`;
      if (item.field === 'sanctuary') label += ` #${item.ticketId} (${item.week} 주차)`;
      const row = rows.insertRow();
      for (const value of [item.characterName, item.serverId, label, amount, timeInKorea.format(item.observedAt)]) {
        row.insertCell().textContent = value;
      }
    }
    if (!rows.childElementCount) {
      const cell = rows.insertRow().insertCell();
      cell.colSpan = 5;
      cell.textContent = '수신된 테스트 값이 없습니다.';
    }
  }

  async function update(action) {
    if (panel.hidden || busy) return;
    const current = generation;
    busy = true;
    buttons();
    message.textContent = '';
    try {
      const result = await action?.();
      if (generation !== current) return;
      if (result?.token && panel.open) {
        keyInput.value = result.token;
        keyRow.hidden = false;
      }
      const next = await callApi(endpoint);
      if (generation !== current) return;
      state = next;
      draw();
      if (action) message.textContent = '저장했습니다.';
    } catch (error) {
      if (generation !== current) return;
      if ([401, 403, 404].includes(error.status)) {
        setAvailable(false);
        return;
      }
      message.textContent = error.message;
    } finally {
      if (generation === current) {
        busy = false;
        buttons();
      }
    }
  }

  panel.addEventListener('toggle', () => {
    if (panel.open) update();
    else clearKey();
  });
  refresh.addEventListener('click', () => update());
  form.addEventListener('submit', event => {
    event.preventDefault();
    const fields = checkboxes.reduce((sum, box) => sum + (box.checked ? Number(box.value) : 0), 0);
    update(() => callApi(endpoint, 'POST', { enabled: enabled.checked, fields }));
  });
  pair.addEventListener('click', () => update(() => callApi(endpoint + '/pair', 'POST', {})));
  revoke.addEventListener('click', () => {
    clearKey();
    update(() => callApi(endpoint + '/pair', 'DELETE'));
  });

  return setAvailable;
}
