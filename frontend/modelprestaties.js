export const element = (tag, text) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
};

export async function modelApi(path, method = 'GET', body) {
  const response = await fetch('/api/modelprestaties/' + path, {
    method, cache: 'no-store', credentials: 'same-origin',
    headers: method === 'GET' ? {} : { 'Content-Type': 'application/json', 'X-FlockShield-Admin': '1' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || 'De evaluatiegegevens zijn niet bereikbaar.');
  return result;
}

export function localEvaluationDate(value) {
  if (!value) return '—';
  const date = new Date(String(value).replace(' ', 'T').replace(/(T[\d:.]+)$/, '$1Z'));
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('nl-NL');
}

const fields = ['test_sessie', 'model_versie', 'confidence_threshold'];
const outcomes = [
  ['tp', 'TP · Correct gedetecteerd'], ['fp', 'FP · Vals alarm'],
  ['fn', 'FN · Gemist'], ['tn', 'TN · Correct afwezig'],
];
const scores = [
  ['precision', 'Precision', 'Aandeel vogelmeldingen dat terecht was.'],
  ['recall', 'Recall', 'Aandeel testgevallen met vogels dat correct is herkend.'],
  ['accuracy', 'Accuracy', 'Aandeel van alle testgevallen dat correct is beoordeeld.'],
  ['f1', 'F1 score', 'De balans tussen precision en recall.'],
];
const decimal = new Intl.NumberFormat('nl-NL', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

const dialog = element('dialog');
dialog.className = 'model-dialog';
dialog.setAttribute('aria-labelledby', 'model-dialog-title');
dialog.innerHTML = '<header class="model-top"><h2 id="model-dialog-title">Modelprestaties</h2><form method="dialog"><button autofocus>Sluiten</button></form></header>' +
  '<div class="model-filters">' +
  '<label>Evaluatietype<select name="is_simulatie"><option value="0">Echte evaluaties</option><option value="1">Gesimuleerde evaluaties</option></select></label>' +
  '<label>Testsessie<select name="test_sessie"></select></label><label>Modelversie<select name="model_versie"></select></label>' +
  '<label>Detectiedrempel<select name="confidence_threshold"></select></label></div>' +
  '<p class="model-warning" hidden>Deze resultaten zijn gebaseerd op gesimuleerde testgegevens en vertegenwoordigen geen daadwerkelijk gemeten modelprestaties.</p>' +
  '<p class="model-status" role="status"></p><div class="model-results" hidden></div>';
document.body.append(dialog);

const control = (name) => dialog.querySelector('[name="' + name + '"]');
const status = dialog.querySelector('.model-status');
const content = dialog.querySelector('.model-results');
const simulation = dialog.querySelector('.model-warning');
let groups = [];
let revision = 0;
let chart;

function setOptions(name, values, preferred) {
  const select = control(name);
  select.replaceChildren(...values.map((value) => {
    const option = element('option', name === 'confidence_threshold' ? decimal.format(Number(value) * 100) + '%' : value);
    option.value = value;
    return option;
  }));
  select.disabled = !values.length;
  select.value = values.includes(preferred) ? preferred : values[0] || '';
}

function renderResults(result, selection) {
  const cards = element('div');
  cards.className = 'model-cards';
  for (const [key, title, explanation] of scores) {
    const card = element('article');
    card.append(element('h3', title), element('strong', result[key] === null ? 'Niet meetbaar' : decimal.format(result[key]) + '%'), element('p', explanation));
    cards.append(card);
  }
  const summary = element('p', 'Testgevallen: ' + result.total + ' · Modelsessie: ' + selection.test_sessie + ' · Model: ' + selection.model_versie +
    ' · Drempel: ' + decimal.format(Number(selection.confidence_threshold) * 100) + '% · Laatste evaluatie: ' + localEvaluationDate(result.last));
  const table = element('table');
  table.className = 'model-matrix';
  table.createCaption().textContent = 'Confusion matrix';
  const head = table.createTHead().insertRow();
  for (const label of ['Werkelijkheid / voorspelling', 'Vogel gedetecteerd', 'Geen vogel gedetecteerd']) {
    const cell = element('th', label);
    cell.scope = 'col';
    head.append(cell);
  }
  const body = table.createTBody();
  for (const [label, left, right] of [['Vogel aanwezig', 'tp', 'fn'], ['Geen vogel aanwezig', 'fp', 'tn']]) {
    const row = body.insertRow();
    const cell = element('th', label);
    cell.scope = 'row';
    row.append(cell);
    for (const key of [left, right]) {
      const value = row.insertCell();
      value.className = key === 'tp' || key === 'tn' ? 'model-correct' : 'model-incorrect';
      value.append(element('strong', String(result[key])), element('span', outcomes.find(([code]) => code === key)[1]));
    }
  }
  content.replaceChildren(cards, summary, table);
  content.hidden = false;
  if (globalThis.Chart) {
    const frame = element('div');
    frame.className = 'model-chart';
    const canvas = element('canvas');
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', 'Verdeling van correcte detecties, valse alarmen, gemiste detecties en correcte afwezigheid');
    frame.append(canvas);
    content.append(frame);
    chart = new Chart(canvas, {
      type: 'bar',
      data: { labels: outcomes.map(([, title]) => title), datasets: [{
        data: outcomes.map(([key]) => result[key]), backgroundColor: ['#558b70', '#bf726f', '#bf726f', '#558b70'], borderRadius: 4,
      }] },
      options: { indexAxis: 'y', maintainAspectRatio: false, animation: false, plugins: { legend: { display: false } },
        scales: { x: { beginAtZero: true, ticks: { precision: 0 } } } },
    });
  }
}

async function refreshSelection() {
  const request = ++revision;
  chart?.destroy();
  chart = undefined;
  content.hidden = true;
  const type = control('is_simulatie').value;
  simulation.hidden = type !== '1';
  const selection = { is_simulatie: type };
  let candidates = groups.filter(row => Number(row.is_simulatie) === Number(type));
  for (const field of fields) {
    const values = [...new Set(candidates.map(row => String(row[field])))];
    setOptions(field, values, control(field).value);
    selection[field] = control(field).value;
    candidates = candidates.filter(row => String(row[field]) === selection[field]);
  }
  if (!candidates.length) {
    status.textContent = type === '0' ? 'Er zijn geen echte evaluaties beschikbaar. Kies Gesimuleerde evaluaties om eventuele simulatieresultaten te bekijken.' : 'Er zijn geen gesimuleerde evaluaties beschikbaar.';
    return;
  }
  status.textContent = 'Modelprestaties laden…';
  try {
    const result = await modelApi('resultaten?' + new URLSearchParams(selection));
    if (request !== revision) return;
    status.textContent = result.total ? '' : 'Geen evaluaties in deze selectie.';
    if (result.total) renderResults(result, selection);
  } catch (error) {
    if (request === revision) status.textContent = error.message;
  }
}

for (const select of dialog.querySelectorAll('select')) select.addEventListener('change', refreshSelection);
dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
dialog.addEventListener('close', () => { revision++; chart?.destroy(); chart = undefined; });

export function connectModelDialog(button) {
  button.addEventListener('click', async () => {
    if (dialog.open) return;
    groups = [];
    control('is_simulatie').value = '0';
    for (const field of fields) setOptions(field, [], '');
    simulation.hidden = true;
    content.hidden = true;
    status.textContent = 'Evaluaties laden…';
    dialog.showModal();
    const request = ++revision;
    control('is_simulatie').disabled = true;
    try {
      const result = await modelApi('filters');
      if (request !== revision) return;
      groups = result.groepen;
      control('is_simulatie').disabled = false;
      refreshSelection();
    } catch (error) {
      if (request === revision) status.textContent = error.message;
    }
  });
}

document.querySelectorAll('[data-model-dialog]').forEach(connectModelDialog);
