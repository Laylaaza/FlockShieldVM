export function instant(value) {
  if (!value || typeof value !== 'string') return null;
  const date = value.replace(' ', 'T');
  const time = Date.parse(/T[\d:.]+$/.test(date) ? date + 'Z' : date);
  return Number.isFinite(time) ? time : null;
}

export function dayKey(time) {
  return time === null ? '' : new Date(time).toISOString().slice(0, 10);
}

export function inPeriod(time, { from, to }) {
  if (!from && !to) return true;
  const day = dayKey(time);
  return Boolean(day && (!from || day >= from) && (!to || day <= to));
}

export function distinct(rows, key) {
  const seen = new Set();
  return rows.filter((row) => {
    const id = row[key] == null ? '' : String(row[key]).trim().toLowerCase();
    if (!id) return true;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

function binary(value) {
  if ([true, 1, '1', 'true'].includes(value)) return true;
  if ([false, 0, '0', 'false'].includes(value)) return false;
  return null;
}

export function outcomes(evaluations) {
  const totals = { tp: 0, fp: 0, fn: 0, tn: 0, invalid: 0 };
  for (const row of evaluations) {
    const actual = binary(row.vogels_werkelijk_aanwezig);
    const predicted = binary(row.vogels_gedetecteerd);
    if (actual === null || predicted === null) totals.invalid++;
    else if (actual) totals[predicted ? 'tp' : 'fn']++;
    else totals[predicted ? 'fp' : 'tn']++;
  }
  return totals;
}

export function actionResult(row) {
  const status = String(row.status ?? '').trim().toLowerCase();
  const failed = Boolean(String(row.foutmelding ?? '').trim()) ||
    ['failed', 'failure', 'error', 'mislukt', 'fout'].includes(status);
  const ordered = instant(row.opdracht_tijdstip);
  const confirmed = instant(row.activering_bevestigd_op);
  if (failed && confirmed !== null) return 'unknown';
  if (failed) return 'failed';
  if (ordered !== null && confirmed !== null && confirmed >= ordered) return 'success';
  return 'unknown';
}

export function reactionMeasurements(actions, detections, excludedActionIds = null) {
  const linked = new Map(detections.filter((row) => row.detectie_id)
    .map((row) => [String(row.detectie_id).toLowerCase(), row]));
  const reasons = { test: 0, unconfirmed: 0, unlinked: 0, invalidTime: 0, manual: 0 };
  const points = [];
  for (const action of actions) {
    if (excludedActionIds?.has(String(action.afschrikactie_id).toLowerCase())) {
      reasons.manual++;
      continue;
    }
    const detection = linked.get(String(action.detectie_id).toLowerCase());
    const source = String(detection?.invoerbron ?? '').trim().toLowerCase();
    const model = String(detection?.model_versie ?? '').trim().toLowerCase();
    if (['test', 'simulatie', 'simulation', 'demo', 'mock'].includes(source) || /^dashboard-demo(?:-|$)/.test(model)) {
      reasons.test++;
      continue;
    }
    const end = instant(action.activering_bevestigd_op);
    if (end === null || String(action.foutmelding ?? '').trim() ||
      ['failed', 'failure', 'error', 'mislukt', 'fout'].includes(String(action.status ?? '').trim().toLowerCase())) {
      reasons.unconfirmed++;
      continue;
    }
    if (!detection) {
      reasons.unlinked++;
      continue;
    }
    const start = instant(detection.detectie_tijdstip);
    const order = instant(action.opdracht_tijdstip);
    // Oudere opdrachten zijn op hele seconden opgeslagen.
    const roundedOrder = start !== null && order !== null && order % 1000 === 0 &&
      Math.floor(start / 1000) * 1000 === order;
    if (start === null || order === null || end < start || end < order || (order < start && !roundedOrder)) {
      reasons.invalidTime++;
      continue;
    }
    points.push({ x: end, y: (end - start) / 1000 });
  }
  return { points: points.sort((left, right) => left.x - right.x), reasons };
}

export function reactionTimes(actions, detections) {
  return reactionMeasurements(actions, detections).points;
}

export function complete(row, kind) {
  const present = (value) => value != null && String(value).trim() !== '';
  const core = kind === 'detection'
    ? present(row.detectie_id) && present(row.invoerbron) && instant(row.detectie_tijdstip) !== null
    : present(row.afschrikactie_id) && present(row.mechanisme_type) && present(row.status) && instant(row.opdracht_tijdstip) !== null;
  return core && /^\d+$/.test(String(row.module_id)) && Number(row.module_id) > 0;
}
