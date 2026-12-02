export const NOTMETER_FIELDS = { od: 1, nightmare: 2, itemLevel: 4, sanctuary: 8 };
export const ALL_NOTMETER_FIELDS = 15;
export const NOTMETER_BATCH_SIZE = 25;

function integer(value, min, max) {
  return Number.isSafeInteger(value) && value >= min && value <= max;
}

export function normalizeObservation(row, week, now = Date.now()) {
  if (!row || typeof row.characterName !== 'string' ||
      row.characterName !== row.characterName.trim() ||
      row.characterName.length < 1 || row.characterName.length > 30 ||
      /[\u0000-\u001f\u007f]/.test(row.characterName) ||
      !integer(row.serverId, 1, 999999) ||
      typeof row.field !== 'string' ||
      !Object.hasOwn(NOTMETER_FIELDS, row.field) ||
      !integer(row.amount, 0, 999999999) ||
      !integer(row.observedAt, 1, now + 300000)) return null;

  const { characterName, serverId, field, amount, observedAt } = row;
  const observation = { characterName, serverId, field, amount, observedAt,
    flag: NOTMETER_FIELDS[field], bonus: null, week: '', ticketId: 0 };

  if (field === 'od' || field === 'nightmare') {
    if (!integer(row.bonus, 0, 999999999)) return null;
    observation.bonus = row.bonus;
  }
  if (field === 'itemLevel' && amount === 0) return null;
  if (field === 'sanctuary') {
    if (row.week !== week || !integer(row.ticketId, 1, 999999999)) return null;
    observation.week = week;
    observation.ticketId = row.ticketId;
  }
  return observation;
}
