let snapshot = null;
let selection = { from: "", to: "" };

const byId = (id) => document.getElementById(id);
const displayDate = new Intl.DateTimeFormat("nl-NL", { dateStyle: "long" });
const decimal = new Intl.NumberFormat("nl-NL", { maximumFractionDigits: 2 });

function matches(time) {
  const day = browserDay(time);
  return (!selection.from || day >= selection.from) && (!selection.to || day <= selection.to);
}

function selectionLabel() {
  const { from, to } = selection;
  if (!from) return "Alle beschikbare datums";
  const format = (day) => displayDate.format(new Date(day + "T12:00:00"));
  return from === to ? format(from) : format(from) + " – " + format(to);
}

function renderStatistics(detections, actions) {
  const scores = detections.map((event) => event.confidence).filter(Number.isFinite);
  const reactionTimes = actions.map((action) => action.reactionTimeMs).filter(Number.isFinite);
  const count = (status) => actions.filter((action) => action.status === status).length;
  const average = (values, divisor, unit) => values.length
    ? decimal.format(values.reduce((sum, value) => sum + value, 0) / values.length / divisor) + unit
    : "Niet beschikbaar";
  const stats = byId("period-metrics");
  stats.replaceChildren();
  for (const [label, value] of [
    ["Detecties", detections.length], ["Afschrikopdrachten", actions.length],
    ["Bevestigd", count("confirmed")], ["Mislukt", count("failed")],
    ["Onbevestigd", count("pending")],
    ["Gem. detectiezekerheid (" + scores.length + " metingen)", average(scores, 1, "%")],
    ["Gem. reactietijd (" + reactionTimes.length + " gekoppelde acties)", average(reactionTimes, 1000, " s")],
  ]) {
    const item = addElement(stats, "div", "period-metric", "");
    addElement(item, "dt", "", label);
    addElement(item, "dd", "", value);
  }

  const singleDay = selection.from && selection.from === selection.to;
  const buckets = new Map();
  for (const detection of detections) {
    const key = singleDay ? String(new Date(detection.time).getHours()).padStart(2, "0") + ":00" : browserDay(detection.time);
    buckets.set(key, (buckets.get(key) || 0) + 1);
  }
  setText("period-chart-title", singleDay ? "Detecties per uur" : "Detecties per dag");
  const list = byId("period-chart");
  list.replaceChildren();
  const max = Math.max(1, ...buckets.values());
  for (const [key, total] of [...buckets].sort(([left], [right]) => left.localeCompare(right))) {
    const row = addElement(list, "li", "period-bar", "");
    addElement(row, "span", "", key);
    const meter = document.createElement("meter");
    meter.max = max;
    meter.value = total;
    meter.setAttribute("aria-label", key + ": " + total + " detecties");
    row.append(meter);
    addElement(row, "strong", "", total);
  }
  if (!buckets.size) addElement(list, "li", "events-empty", "Geen detecties in deze selectie.");
}

function renderPeriod() {
  for (const button of document.querySelectorAll("[data-quick]")) button.setAttribute("aria-pressed", String(button.dataset.quick === activeShortcut));
  const label = selectionLabel();
  setText("date-selection", label);
  setText("stats-selection", label);
  if (!snapshot) return;
  const detections = snapshot.events.filter((event) => event.type === "detection" && matches(event.time));
  const actions = snapshot.actionRecords.filter((action) => matches(action.time));
  const list = byId("events-list");
  list.replaceChildren();
  for (const event of detections) addEventItem(list, event, true);
  setText("events-count", detections.length === 1 ? "1 detectie" : detections.length + " detecties");
  if (!detections.length) addElement(list, "li", "events-empty", "Geen detecties in deze selectie.");
  byId("open-statistics").disabled = false;
  renderStatistics(detections, actions);
}

const form = byId("period-form");
const mode = byId("date-mode");
const fromInput = byId("date-from");
const toInput = byId("date-to");
function syncMode() {
  const range = mode.value === "range";
  byId("date-end").hidden = !range;
  toInput.disabled = !range;
  toInput.required = range;
  toInput.min = fromInput.value;
  toInput.setCustomValidity("");
}
mode.addEventListener("change", syncMode);
fromInput.addEventListener("input", syncMode);
toInput.addEventListener("input", () => toInput.setCustomValidity(""));
form.addEventListener("submit", (event) => {
  event.preventDefault();
  const from = fromInput.value;
  const to = mode.value === "range" ? toInput.value : from;
  if (to < from) {
    toInput.setCustomValidity("Kies een einddatum op of na de begindatum.");
    toInput.reportValidity();
    return;
  }
  activeShortcut = "";
  selection = { from, to };
  byId("date-picker").open = false;
  byId("date-picker").querySelector("summary").focus();
  renderPeriod();
});
byId("reset-filters").addEventListener("click", () => {
  form.reset();
  syncMode();
  activeShortcut = "all";
  selection = { from: "", to: "" };
  byId("date-picker").open = false;
  byId("date-picker").querySelector("summary").focus();
  renderPeriod();
});
byId("open-statistics").addEventListener("click", () => byId("period-statistics").showModal());


function applyQuickDate(from, to) {
  selection = { from, to };
  mode.value = from === to ? "day" : "range";
  fromInput.value = from;
  toInput.value = to;
  syncMode();
  renderPeriod();
}

let activeShortcut = "all";
for (const button of document.querySelectorAll("[data-quick]")) {
  button.addEventListener("click", () => {
    activeShortcut = button.dataset.quick;
    const now = new Date();
    const relative = (days) => browserDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - days));
    if (activeShortcut === "all") applyQuickDate("", "");
    else if (activeShortcut === "yesterday") applyQuickDate(relative(1), relative(1));
    else applyQuickDate(relative(activeShortcut === "7" ? 6 : 0), relative(0));
  });
}

async function loadEvents() {
  try {
    const modules = await getModules();
    snapshot = await getEvents(1000, modules, true);
    updateConnectionStatus(modules);
    renderPeriod();
  } catch (error) {
    if (!snapshot) setText("events-count", "Detecties konden niet worden opgehaald.");
    throw error;
  }
}

const requestedDay = new URLSearchParams(location.search).get("date");
if (requestedDay && /^\d{4}-\d{2}-\d{2}$/.test(requestedDay) && browserDay(requestedDay + "T12:00:00") === requestedDay) {
  activeShortcut = "";
  applyQuickDate(requestedDay, requestedDay);
} else {
  syncMode();
}
startLiveUpdates(loadEvents);
