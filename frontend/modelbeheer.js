import { element, modelApi, localEvaluationDate } from './modelprestaties.js';

const id = name => document.getElementById(name);
const form = id('evaluation-form');
const filters = id('admin-filters');
const editor = id('evaluation-dialog');
const importer = id('import-dialog');
const status = id('admin-status');
const csvFields = [
  'test_sessie', 'testbestand', 'test_tijdstip', 'vogel_aanwezig', 'vogel_gedetecteerd',
  'betrouwbaarheidsscore', 'model_versie', 'confidence_threshold', 'is_simulatie', 'opmerking',
];
const pct = new Intl.NumberFormat('nl-NL', { style: 'percent', maximumFractionDigits: 2 });
const yes = value => Number(value) === 1 ? 'Ja' : 'Nee';
let editing;
let page = 1;
let pages = 1;
let request = 0;
let imported;
let importRevision = 0;

function outcome(row) {
  if (row.vogel_aanwezig === '' || row.vogel_gedetecteerd === '') return '—';
  return Number(row.vogel_aanwezig) === 1
    ? (Number(row.vogel_gedetecteerd) === 1 ? 'TP' : 'FN')
    : (Number(row.vogel_gedetecteerd) === 1 ? 'FP' : 'TN');
}

function table(headers, rows, extra) {
  const result = element('table');
  result.className = 'model-data-table';
  const head = result.createTHead().insertRow();
  for (const label of headers) {
    const cell = element('th', label);
    cell.scope = 'col';
    head.append(cell);
  }
  const body = result.createTBody();
  for (const row of rows) {
    const tr = body.insertRow();
    for (const value of row.values) tr.insertCell().textContent = value ?? '—';
    if (extra) extra(tr.insertCell(), row.data);
  }
  return result;
}

function viewRows(rows, actions = false) {
  const headers = ['Testbestand', 'Testsessie', 'Testdatum', 'Vogel aanwezig', 'AI detecteerde', 'Zekerheid', 'Model', 'Drempel', 'Resultaat', 'Type'];
  if (actions) headers.push('Acties');
  return table(headers, rows.map(row => ({ data: row, values: [
    row.testbestand, row.test_sessie, localEvaluationDate(row.test_tijdstip),
    yes(row.vogel_aanwezig), yes(row.vogel_gedetecteerd),
    row.betrouwbaarheidsscore == null ? '—' : pct.format(Number(row.betrouwbaarheidsscore)),
    row.model_versie, pct.format(Number(row.confidence_threshold)), outcome(row),
    Number(row.is_simulatie) === 1 ? 'Gesimuleerd' : 'Echt',
  ] })), actions ? (cell, row) => {
    for (const [label, action] of [
      ['Bekijken', () => openEditor(row.evaluatie_id, true)],
      ['Bewerken', () => openEditor(row.evaluatie_id, false)],
      ['Verwijderen', () => removeEvaluation(row)],
    ]) {
      const button = element('button', label);
      button.type = 'button';
      button.className = 'model-button';
      button.addEventListener('click', action);
      cell.append(button);
    }
  } : null);
}

async function list(message = '') {
  const current = ++request;
  status.textContent = 'Evaluaties laden…';
  try {
    const query = new URLSearchParams(new FormData(filters));
    query.set('page', page);
    const data = await modelApi('evaluaties?' + query);
    if (current !== request) return;
    pages = Math.max(1, Math.ceil(data.total / 25));
    if (page > pages) { page = pages; return list(message); }
    const items = [
      ['Echte evaluaties', data.summary.echt], ['Gesimuleerde evaluaties', data.summary.simulatie],
      ['Testsessies', data.summary.sessies], ['Modelversies', data.summary.modellen],
      ['Laatste evaluatie', localEvaluationDate(data.summary.last)],
    ];
    id('admin-summary').replaceChildren(...items.map(([label, value]) => {
      const card = element('div');
      card.append(element('dt', label), element('dd', value));
      return card;
    }));
    id('evaluation-table').replaceChildren(data.rows.length ? viewRows(data.rows, true) : element('p', 'Geen evaluaties gevonden.'));
    id('pagination').textContent = 'Pagina ' + page + ' van ' + pages + ' · ' + data.total + ' evaluaties';
    id('prev').disabled = page === 1;
    id('next').disabled = page === pages;
    status.textContent = message;
  } catch (error) {
    if (current === request) status.textContent = error.message;
  }
}

function toLocalInput(value) {
  const date = new Date(String(value).replace(' ', 'T').replace(/(T[\d:.]+)$/, '$1Z'));
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, -1);
}

async function openEditor(key, readonly) {
  editing = key;
  form.reset();
  for (const control of form.elements) control.disabled = true;
  id('save-evaluation').hidden = readonly;
  id('evaluation-title').textContent = readonly ? 'Evaluatie bekijken' : key ? 'Evaluatie bewerken' : 'Evaluatie toevoegen';
  id('evaluation-status').textContent = key ? 'Evaluatie laden…' : '';
  id('evaluatie-uitkomst').textContent = '—';
  editor.showModal();
  try {
    if (key) {
      const row = await modelApi('evaluaties/' + encodeURIComponent(key));
      if (!editor.open || editing !== key) return;
      for (const field of csvFields) {
        const value = row[field];
        form.elements[field].value = field === 'test_tijdstip' ? toLocalInput(value) :
          typeof value === 'boolean' ? Number(value) : value ?? '';
      }
    }
    for (const control of form.elements) control.disabled = readonly;
    updateOutcome();
    id('evaluation-status').textContent = '';
  } catch (error) { id('evaluation-status').textContent = error.message; }
}

function updateOutcome() {
  id('evaluatie-uitkomst').textContent = outcome({
    vogel_aanwezig: form.elements.vogel_aanwezig.value,
    vogel_gedetecteerd: form.elements.vogel_gedetecteerd.value,
  });
}

async function removeEvaluation(row) {
  if (!confirm('Evaluatie van ‘' + row.testbestand + '’ definitief verwijderen?')) return;
  try {
    const result = await modelApi('evaluaties/' + encodeURIComponent(row.evaluatie_id), 'DELETE');
    await list(result.message);
  } catch (error) { status.textContent = error.message; }
}

export function parseEvaluationCsv(text) {
  const records = [];
  let row = [], value = '', quoted = false, closed = false;
  const input = text.replace(/^\uFEFF/, '');
  const cell = () => { row.push(value); value = ''; closed = false; };
  const record = () => { cell(); if (row.some(Boolean)) records.push(row); row = []; };
  for (let i = 0; i < input.length; i++) {
    const char = input[i];
    if (quoted) {
      if (char === '"' && input[i + 1] === '"') { value += '"'; i++; }
      else if (char === '"') { quoted = false; closed = true; }
      else value += char;
    } else if (char === ',') cell();
    else if (char === '\r' || char === '\n') { if (char === '\r' && input[i + 1] === '\n') i++; record(); }
    else if (closed) throw new Error('Ongeldige tekst na een gesloten CSV-veld.');
    else if (char === '"' && value === '') quoted = true;
    else if (char === '"') throw new Error('Ongeldige aanhalingstekens in CSV.');
    else value += char;
  }
  if (quoted) throw new Error('CSV bevat een veld met onafgesloten aanhalingstekens.');
  record();
  const header = records.shift();
  if (!header || header.length !== csvFields.length || new Set(header).size !== csvFields.length ||
    csvFields.some(field => !header.includes(field))) throw new Error('Gebruik alle kolomnamen uit het CSV-template.');
  if (!records.length || records.length > 250) throw new Error('Importeer 1 tot 250 evaluaties per bestand.');
  return records.map((values, index) => {
    if (values.length !== header.length) throw new Error('Rij ' + (index + 2) + ' heeft een onjuist aantal velden.');
    return Object.fromEntries(header.map((field, col) => [field, values[col]]));
  });
}

filters.addEventListener('submit', event => { event.preventDefault(); page = 1; list(); });
id('prev').addEventListener('click', () => { if (page > 1) { page--; list(); } });
id('next').addEventListener('click', () => { if (page < pages) { page++; list(); } });
id('add-evaluation').addEventListener('click', () => openEditor(null, false));
form.addEventListener('change', updateOutcome);
form.addEventListener('submit', async event => {
  event.preventDefault();
  const button = id('save-evaluation');
  if (button.disabled) return;
  button.disabled = true;
  try {
    const row = Object.fromEntries(new FormData(form));
    row.test_tijdstip = new Date(row.test_tijdstip).toISOString();
    const result = await modelApi('evaluaties' + (editing ? '/' + encodeURIComponent(editing) : ''), editing ? 'PUT' : 'POST', row);
    editor.close();
    page = 1;
    await list(result.message);
  } catch (error) { id('evaluation-status').textContent = error.message; }
  finally { button.disabled = false; }
});

id('csv-template').href = 'data:text/csv;charset=utf-8,' + encodeURIComponent(csvFields.join(',') + '\r\n');
id('open-import').addEventListener('click', () => {
  importRevision++;
  imported = null;
  id('csv-file').value = '';
  id('import-preview').replaceChildren();
  id('import-status').textContent = '';
  id('confirm-import').disabled = true;
  importer.showModal();
});
id('csv-file').addEventListener('change', async event => {
  const revision = ++importRevision;
  imported = null;
  id('confirm-import').disabled = true;
  id('import-preview').replaceChildren();
  const file = event.target.files[0];
  if (!file) return;
  id('import-status').textContent = 'CSV valideren…';
  try {
    if (file.size > 1048576) throw new Error('Het CSV-bestand mag maximaal 1 MB zijn.');
    const rows = parseEvaluationCsv(await file.text());
    const preview = await modelApi('import', 'POST', { rows });
    if (revision !== importRevision) return;
    id('import-status').textContent = preview.rows.length + ' geldige rijen · ' + preview.errors.length + ' fouten';
    const list = element('ul');
    for (const error of preview.errors) list.append(element('li', 'Rij ' + error.row + ': ' + error.message));
    if (preview.errors.length) id('import-preview').append(list);
    if (preview.rows.length) id('import-preview').append(viewRows(preview.rows));
    if (!preview.errors.length) {
      imported = rows;
      id('confirm-import').disabled = false;
    }
  } catch (error) { if (revision === importRevision) id('import-status').textContent = error.message; }
});
id('confirm-import').addEventListener('click', async () => {
  if (!imported) return;
  const button = id('confirm-import');
  button.disabled = true;
  try {
    const result = await modelApi('import', 'POST', { rows: imported, bevestigen: true });
    imported = null;
    importer.close();
    page = 1;
    await list(result.message);
  } catch (error) {
    id('import-status').textContent = error.message;
    button.disabled = false;
  }
});

try {
  const access = await modelApi('toegang');
  if (access.beheer) {
    id('admin-content').hidden = false;
    await list();
  } else {
    status.textContent = 'Evaluatiebeheer is alleen beschikbaar voor geauthenticeerde beheerders.';
  }
} catch (error) { status.textContent = error.message; }
