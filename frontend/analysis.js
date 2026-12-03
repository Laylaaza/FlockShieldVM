import { getCollection } from './api.js';
import { instant, distinct, actionResult, reactionTimes, outcomes } from './performance.js';

const id = (name) => document.getElementById(name);
const form = id('filters');
const integer = new Intl.NumberFormat('nl-NL');
const decimal = new Intl.NumberFormat('nl-NL', { maximumFractionDigits: 2 });
const percent = new Intl.NumberFormat('nl-NL', { style: 'percent', maximumFractionDigits: 1 });
const dateLabel = new Intl.DateTimeFormat('nl-NL', { dateStyle: 'long', timeZone: 'UTC' });
const shortDay = new Intl.DateTimeFormat('nl-NL', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const dateTime = new Intl.DateTimeFormat('nl-NL', { dateStyle: 'short', timeStyle: 'medium' });
const clock = new Intl.DateTimeFormat('nl-NL', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const DAY = 86400000;
const colors = { blue: '#2465b5', teal: '#588c83', gray: '#8fa2ba', red: '#b76a64' };
const plotOptions = {
  responsive: true, maintainAspectRatio: false,
  plugins: { legend: { position: 'bottom', labels: { usePointStyle: true, boxWidth: 9 } } },
};
const countAxis = { beginAtZero: true, ticks: { precision: 0 } };

let selection = { from: '', to: '' };
let chartType = 'activity';
let activePreset = '';
let chart;
let data = {};
let failures = [];
let loading = false;
let loaded = false;

function node(tag, value) {
  const element = document.createElement(tag);
  if (value !== undefined) element.textContent = value;
  return element;
}

function localDay(time) {
  const date = new Date(time);
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part) => String(part).padStart(2, '0')).join('-');
}

function validDay(value) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return '';
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value ? value : '';
}

function inSelection(time) {
  if (!selection.from && !selection.to) return true;
  if (time === null) return false;
  const day = localDay(time);
  return (!selection.from || day >= selection.from) && (!selection.to || day <= selection.to);
}

function showEntries(target, entries, metric = false) {
  id(target).replaceChildren(...entries.map(([label, value, note]) => {
    const item = node('div');
    if (metric) item.className = 'stats-metric';
    item.append(node('dt', label), node('dd', value));
    if (note) item.append(node('small', note));
    return item;
  }));
}

function drawTable(headers, rows) {
  const table = node('table');
  const thead = node('thead');
  const heading = node('tr');
  for (const header of headers) {
    const cell = node('th', header);
    cell.scope = 'col';
    heading.append(cell);
  }
  thead.append(heading);
  const tbody = node('tbody');
  for (const row of rows) {
    const tr = node('tr');
    tr.append(...row.map((value) => node('td', value)));
    tbody.append(tr);
  }
  table.append(thead, tbody);
  id('chart-table').replaceChildren(table);
}

function drawChart({ title, caption, config, headers, rows, empty }) {
  chart?.destroy();
  chart = undefined;
  id('chart-title').textContent = title;
  id('chart-caption').textContent = caption;
  const frame = id('chart-frame');
  const values = id('chart-values');
  const canDraw = config && globalThis.Chart;
  frame.classList.toggle('is-empty', !canDraw);
  values.hidden = !rows?.length;
  if (rows?.length) drawTable(headers, rows);
  else id('chart-table').replaceChildren();
  if (!canDraw) {
    frame.replaceChildren(node('p', config ? 'Grafiek niet beschikbaar. De exacte waarden staan hieronder.' : empty));
    return;
  }
  const canvas = node('canvas');
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', title);
  frame.replaceChildren(canvas);
  chart = new Chart(canvas, {
    ...config,
    options: { ...config.options, animation: reduceMotion.matches ? false : { duration: 380, easing: 'easeOutCubic' } },
  });
}

function activityBuckets(detections, actions) {
  const hourly = selection.from && selection.from === selection.to;
  const recorded = [...detections, ...actions].map(({ time }) => time).filter((time) => time !== null);
  if (!recorded.length) return { hourly, buckets: [] };
  if (hourly) {
    const buckets = Array.from({ length: 24 }, (_, hour) => ({
      label: String(hour).padStart(2, '0') + ':00', detections: 0, actions: 0,
    }));
    for (const { time } of detections) if (time !== null) buckets[new Date(time).getHours()].detections++;
    for (const { time } of actions) if (time !== null) buckets[new Date(time).getHours()].actions++;
    return { hourly, buckets };
  }
  const days = recorded.map(localDay).sort();
  const first = Date.parse(selection.from || days[0]);
  const last = Date.parse(selection.to || days.at(-1));
  const span = (last - first) / DAY + 1;
  const step = Math.max(1, Math.ceil(span / 31));
  const buckets = Array.from({ length: Math.ceil(span / step) }, (_, index) => {
    const start = first + index * step * DAY;
    const end = Math.min(last, start + (step - 1) * DAY);
    return { label: start === end ? shortDay.format(start) : shortDay.format(start) + ' – ' + shortDay.format(end), detections: 0, actions: 0 };
  });
  const register = (rows, key) => {
    for (const { time } of rows) {
      if (time === null) continue;
      const index = Math.floor((Date.parse(localDay(time)) - first) / DAY / step);
      if (buckets[index]) buckets[index][key]++;
    }
  };
  register(detections, 'detections');
  register(actions, 'actions');
  return { hourly, grouped: step > 1, buckets };
}

function activityChart(activity) {
  const { hourly, grouped, buckets } = activity;
  const series = [
    [data.detections, 'Detecties', 'detections', colors.blue],
    [data.actions, 'Afschrikopdrachten', 'actions', colors.gray],
  ].filter(([list]) => list !== undefined);
  const labels = buckets.map(({ label }) => label);
  const datasets = series.map(([, label, key, backgroundColor]) => ({
    label, backgroundColor, data: buckets.map((bucket) => bucket[key]), borderRadius: 4, maxBarThickness: 26,
  }));
  drawChart({
    title: hourly ? 'Activiteit per uur' : grouped ? 'Activiteit per tijdvak' : 'Activiteit per dag',
    caption: 'Detecties en geregistreerde opdrachten · lokale tijd',
    config: buckets.length ? { type: 'bar', data: { labels, datasets }, options: {
      ...plotOptions, interaction: { mode: 'index', intersect: false },
      scales: { x: { grid: { display: false }, ticks: { maxTicksLimit: 9 } }, y: countAxis },
    } } : null,
    headers: [hourly ? 'Uur' : 'Datum', ...series.map(([, label]) => label)],
    rows: labels.map((label, index) => [label, ...datasets.map(({ data }) => data[index])]),
    empty: !data.detections && !data.actions ? 'Activiteitsgegevens zijn niet opgehaald.' : 'Geen activiteit in deze periode.',
  });
}

function confidenceChart(scores) {
  const labels = ['0–<50%', '50–<60%', '60–<70%', '70–<80%', '80–<90%', '90–100%'];
  const counts = Array(labels.length).fill(0);
  for (const score of scores) counts[score < .5 ? 0 : Math.min(5, Math.floor(score * 10) - 4)]++;
  drawChart({
    title: 'Verdeling van detectiezekerheid',
    caption: scores.length ? integer.format(scores.length) + ' scores · gemiddelde ' + percent.format(average(scores)) : 'Aantal detecties per scorebereik',
    config: scores.length ? {
      type: 'bar',
      data: { labels, datasets: [{ label: 'Detecties', data: counts, backgroundColor: colors.blue, borderRadius: 5 }] },
      options: { ...plotOptions, scales: { x: { grid: { display: false } }, y: countAxis }, plugins: { legend: { display: false } } },
    } : null,
    headers: ['Zekerheid', 'Detecties'],
    rows: scores.length ? labels.map((label, index) => [label, integer.format(counts[index])]) : [],
    empty: data.detections ? 'Er zijn geen betrouwbaarheidsscores in deze periode.' : 'De detecties zijn niet opgehaald.',
  });
}

function activationChart(counts) {
  const labels = ['Bevestigd', 'Mislukt', 'Onbevestigd'];
  const total = counts.reduce((sum, count) => sum + count, 0);
  drawChart({
    title: 'Uitkomst van afschrikacties',
    caption: 'Bevestiging geeft aan dat het mechanisme is geactiveerd.',
    config: total ? {
      type: 'doughnut',
      data: { labels, datasets: [{ data: counts, backgroundColor: [colors.teal, colors.red, colors.gray], hoverOffset: 6 }] },
      options: { ...plotOptions, cutout: '67%' },
    } : null,
    headers: ['Uitkomst', 'Aantal', 'Aandeel'],
    rows: total ? labels.map((label, index) => [label, integer.format(counts[index]), percent.format(counts[index] / total)]) : [],
    empty: data.actions ? 'Er zijn geen afschrikacties in deze periode.' : 'De afschrikacties zijn niet opgehaald.',
  });
}

function reactionChart(reactions) {
  const durations = reactions.map(({ y }) => y).sort((a, b) => a - b);
  const middle = Math.floor(durations.length / 2);
  const median = durations.length % 2 ? durations[middle] : (durations[middle - 1] + durations[middle]) / 2;
  const points = reactions.map(({ x, y }, index) => ({ x: index + 1, y, time: x }));
  drawChart({
    title: 'Reactietijd',
    caption: reactions.length ? reactions.length + ' gekoppelde acties · mediaan ' + decimal.format(median) + ' s' : 'Van detectie tot bevestigde activering',
    config: reactions.length ? {
      type: 'scatter',
      data: { datasets: [
        { label: 'Reactietijd', data: points, backgroundColor: colors.blue, pointRadius: 5 },
        { label: 'Mediaan', type: 'line', data: [{ x: 0.5, y: median }, { x: points.length + 0.5, y: median }], borderColor: colors.gray, borderDash: [4, 4], pointRadius: 0 },
      ] },
      options: {
        ...plotOptions, scales: { x: { min: 0.5, max: points.length + 0.5, ticks: { callback: value => Number.isInteger(value) ? value : '' }, title: { display: true, text: 'Acties in tijdsvolgorde' } }, y: { beginAtZero: true, title: { display: true, text: 'Seconden' } } },
        plugins: { ...plotOptions.plugins, tooltip: { filter: item => item.datasetIndex === 0, callbacks: { label: ({ raw }) => dateTime.format(raw.time) + ' · ' + decimal.format(raw.y) + ' s' } } },
      },
    } : null,
    headers: ['Bevestigde activering', 'Reactietijd'],
    rows: reactions.map(({ x, y }) => [dateTime.format(x), decimal.format(y) + ' s']),
    empty: !data.actions || !data.detections ? 'Deze grafiek heeft detecties en afschrikacties nodig.' :
      'Er is in deze periode geen bevestigde actie met een gekoppelde detectie.',
  });
}

const average = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;

function renderModelMetrics() {
  const panel = id('model-metrics');
  const source = id('model-source');
  if (!data.testRounds || !data.evaluations) {
    id('model-source-row').hidden = true;
    id('model-context').textContent = 'AI-testevaluaties konden niet worden opgehaald.';
    panel.replaceChildren();
    return;
  }
  const rounds = data.testRounds.filter((round) => inSelection(instant(round.uitgevoerd_op)));
  const roundsById = new Map(rounds.map((round) => [String(round.testronde_id), round]));
  const evaluations = data.evaluations.filter((row) => roundsById.has(String(row.testronde_id)));
  const sourceOf = (row) => String(roundsById.get(String(row.testronde_id)).gegevensbron ?? '').trim() || 'Onbekende bron';
  const sources = [...new Set(evaluations.map(sourceOf))].sort((a, b) => a.localeCompare(b, 'nl'));
  const selected = sources.includes(source.value) ? source.value : sources[0] || '';
  source.replaceChildren(...sources.map((name) => {
    const option = node('option', name);
    option.value = name;
    return option;
  }));
  source.value = selected;
  id('model-source-row').hidden = sources.length < 2;
  const counts = outcomes(evaluations.filter((row) => sourceOf(row) === selected));
  const tests = counts.tp + counts.fp + counts.fn + counts.tn;
  id('model-context').textContent = selected
    ? selected + ' · ' + integer.format(tests) + ' geldige tests' + (counts.invalid ? ' · ' + counts.invalid + ' ongeldige uitkomsten' : '')
    : 'Geen AI-testevaluaties binnen deze periode.';
  const predicted = counts.tp + counts.fp;
  const present = counts.tp + counts.fn;
  showEntries('model-metrics', [
    ['Precision', predicted ? percent.format(counts.tp / predicted) : '—',
      predicted ? counts.tp + ' van ' + predicted + ' vogelmeldingen correct' : 'Geen geldige positieve voorspellingen'],
    ['Recall', present ? percent.format(counts.tp / present) : '—',
      present ? counts.tp + ' van ' + present + ' tests met vogels herkend' : 'Geen geldige tests met vogels aanwezig'],
  ], true);
}

function render() {
  const { from, to } = selection;
  id('stats-period').textContent = from && to
    ? dateLabel.format(Date.parse(from)) + (from === to ? '' : ' – ' + dateLabel.format(Date.parse(to)))
    : from ? 'Vanaf ' + dateLabel.format(Date.parse(from)) : to ? 'Tot en met ' + dateLabel.format(Date.parse(to)) : 'Alle beschikbare datums';
  const query = new URLSearchParams(Object.entries(selection).filter(([, value]) => value));
  id('back-to-events').href = 'gebeurtenissen.html' + (query.size ? '?' + query : '');
  for (const button of document.querySelectorAll('[data-days]')) button.setAttribute('aria-pressed', String(button.dataset.days === activePreset));
  if (!loaded) return;

  const filter = (rows, field) => (rows || []).map((row) => ({ row, time: instant(row[field]) })).filter(({ time }) => inSelection(time));
  const detections = filter(data.detections, 'detectie_tijdstip');
  const actions = filter(data.actions, 'opdracht_tijdstip');
  const scores = detections.flatMap(({ row }) => {
    const input = row.betrouwbaarheidsscore;
    const value = Number(input);
    return input != null && String(input).trim() && Number.isFinite(value) && value >= 0 && value <= 1 ? [value] : [];
  });
  const counts = [0, 0, 0];
  const positions = { success: 0, failed: 1, unknown: 2 };
  for (const { row } of actions) counts[positions[actionResult(row)]]++;
  const reactions = reactionTimes(actions.map(({ row }) => row), data.detections || []);
  const activity = activityBuckets(detections, actions);
  showEntries('metrics', [
    ['Detecties', data.detections ? integer.format(detections.length) : '—'],
    ['Afschrikopdrachten', data.actions ? integer.format(actions.length) : '—'],
    ['Gem. detectiezekerheid', scores.length ? percent.format(average(scores)) : '—', scores.length ? scores.length + ' scores' : 'Geen scores beschikbaar'],
    ['Gem. reactietijd', reactions.length ? decimal.format(average(reactions.map(({ y }) => y))) + ' s' : '—', reactions.length ? reactions.length + ' gekoppelde acties' : 'Geen gekoppelde bevestigingen'],
  ], true);
  const peak = activity.buckets.reduce((best, bucket) => !best || bucket.detections > best.detections ? bucket : best, null);
  const latest = detections.reduce((last, item) => item.time !== null && (last === null || item.time > last) ? item.time : last, null);
  const known = counts[0] + counts[1];
  showEntries('facts', [
    [activity.grouped ? 'Drukste tijdvak' : activity.hourly ? 'Drukste uur' : 'Drukste dag', peak?.detections ? peak.label + ' · ' + integer.format(peak.detections) + ' detecties' : 'Geen detecties'],
    ['Laatste detectie', latest === null ? '—' : dateTime.format(latest)],
    ['Bevestigde activeringen', known ? counts[0] + ' van ' + known + ' bekende uitkomsten' : 'Geen bekende uitkomsten'],
  ]);
  if (chartType === 'activity') activityChart(activity);
  else if (chartType === 'confidence') confidenceChart(scores);
  else if (chartType === 'activation') activationChart(counts);
  else reactionChart(reactions);
  renderModelMetrics();
  const notices = [...failures];
  if (data.detections?.length >= 1000 || data.actions?.length >= 1000) notices.push('De API toont maximaal 1.000 recente detecties en 1.000 recente opdrachten.');
  id('notice').textContent = notices.join(' ');
  id('notice').hidden = !notices.length;
}

function selectPeriod(from, to, preset = '') {
  selection = { from, to };
  activePreset = preset;
  form.elements.from.value = from;
  form.elements.to.value = to;
  form.elements.to.min = from;
  form.elements.to.setCustomValidity('');
  render();
}

async function refresh() {
  if (loading) return;
  loading = true;
  id('refresh').disabled = true;
  id('sync').textContent = 'Gegevens laden…';
  failures = [];
  data = {};
  const modelRequests = Promise.allSettled([
    getCollection("ai/test-rounds", "test_rounds"),
    getCollection("ai/evaluations", "evaluations"),
  ]);
  try {
    const modules = await getCollection('modules', 'modules');
    const module = modules.length === 1 ? modules[0] : modules.find(({ module_code }) => module_code === 'FS001');
    if (module?.module_id == null) {
      failures.push('Geen module beschikbaar voor statistieken.');
    } else {
      const moduleId = String(module.module_id);
      const query = '?limit=1000&module_id=' + encodeURIComponent(moduleId);
      const entries = [
        ['detections', 'detections', 'detectie_id', 'Detecties konden niet worden opgehaald.'],
        ['actions', 'actions/history', 'afschrikactie_id', 'Afschrikacties konden niet worden opgehaald.'],
      ];
      await Promise.all(entries.map(async ([name, route, key, message]) => {
        try {
          const rows = await getCollection(route + query, name);
          data[name] = distinct(rows.filter((row) => String(row.module_id) === moduleId), key);
        } catch { failures.push(message); }
      }));
    }
  } catch {
    failures.push('De modulegegevens konden niet worden opgehaald.');
  } finally {
    const [rounds, evaluations] = await modelRequests;
    if (rounds.status === "fulfilled") data.testRounds = distinct(rounds.value, "testronde_id");
    if (evaluations.status === "fulfilled") data.evaluations = distinct(evaluations.value, "evaluatie_id");
    loaded = true;
    loading = false;
    id('refresh').disabled = false;
    id('sync').textContent = failures.length ? 'Gegevens onvolledig' : 'Bijgewerkt om ' + clock.format(new Date());
    render();
  }
}

for (const button of document.querySelectorAll('[data-chart]')) {
  button.addEventListener('click', () => {
    if (chartType === button.dataset.chart) return;
    chartType = button.dataset.chart;
    for (const control of document.querySelectorAll('[data-chart]')) control.setAttribute('aria-pressed', String(control === button));
    render();
    const content = id('chart-content');
    content.classList.remove('chart-enter');
    requestAnimationFrame(() => { content.classList.add('chart-enter'); });
  });
}
for (const button of document.querySelectorAll('[data-days]')) {
  button.addEventListener('click', () => {
    const today = new Date();
    const start = new Date(today.getFullYear(), today.getMonth(), today.getDate() - Number(button.dataset.days) + 1);
    selectPeriod(localDay(start), localDay(today), button.dataset.days);
  });
}
form.elements.from.addEventListener('input', () => { form.elements.to.min = form.elements.from.value; });
form.addEventListener('submit', (event) => {
  event.preventDefault();
  selectPeriod(form.elements.from.value, form.elements.to.value);
  form.closest('details').open = false;
  form.closest('details').querySelector('summary').focus();
});
form.addEventListener('reset', (event) => { event.preventDefault(); selectPeriod('', ''); });
id('model-source').addEventListener('change', renderModelMetrics);
id('refresh').addEventListener('click', refresh);
const params = new URLSearchParams(location.search);
const from = validDay(params.get('from'));
const to = validDay(params.get('to'));
selectPeriod(from && to && from > to ? '' : from, from && to && from > to ? '' : to);
refresh();
