let snapshot = null;
let selection = { from: "", to: "" };

const byId = (id) => document.getElementById(id);
const displayDate = new Intl.DateTimeFormat("nl-NL", { dateStyle: "long" });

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


const pageSize = 20;
let page = 1;
let rendered = "";
const groupDate = new Intl.DateTimeFormat("nl-NL", { weekday: "long", day: "numeric", month: "long", year: "numeric" });

function appendDetection(list, event) {
  const row = addElement(list, "li", "detection-row", "");
  const time = addElement(row, "time", "detection-time", formatTime(event.time, true));
  time.dateTime = event.time;
  addElement(row, "span", "detection-name", event.test ? "Testdetectie" : "Vogeldetectie");
  const score = Number.isFinite(event.confidence) && event.confidence >= 0 && event.confidence <= 100
    ? event.confidence : null;
  const certainty = addElement(row, "div", "detection-certainty", "");
  if (score !== null) {
    const meter = document.createElement("meter");
    meter.max = 100;
    meter.value = score;
    meter.setAttribute("aria-label", "Detectiezekerheid " + score + " procent");
    certainty.append(meter);
    addElement(certainty, "span", "", score + "%");
  } else {
    addElement(certainty, "span", "", "Geen score");
  }
  addElement(row, "span", "detection-action" + (event.actionTaken ? " has-action" : ""),
    event.actionTaken ? "Actie geregistreerd" : "Geen actie");
}

function renderTimeline(detections) {
  const pages = Math.max(1, Math.ceil(detections.length / pageSize));
  page = Math.min(page, pages);
  const start = (page - 1) * pageSize;
  const visible = detections.slice(start, start + pageSize);
  const key = JSON.stringify([page, pages, detections.length, visible]);
  if (key === rendered) return;
  rendered = key;
  const list = byId("events-list");
  list.replaceChildren();
  const totals = new Map();
  for (const event of detections) {
    const day = browserDay(event.time);
    totals.set(day, (totals.get(day) || 0) + 1);
  }
  let previousDay;
  let rows;
  for (const event of visible) {
    const day = browserDay(event.time);
    if (day !== previousDay) {
      const group = addElement(list, "section", "detection-group", "");
      const heading = addElement(group, "div", "detection-group-heading", "");
      const title = addElement(heading, "h3", "", groupDate.format(new Date(event.time)));
      title.id = "detecties-" + day;
      group.setAttribute("aria-labelledby", title.id);
      addElement(heading, "span", "", totals.get(day) === 1 ? "1 detectie" : totals.get(day) + " detecties");
      rows = addElement(group, "ol", "detection-rows", "");
      previousDay = day;
    }
    appendDetection(rows, event);
  }
  if (!visible.length) addElement(list, "p", "timeline-empty", "Geen detecties in deze selectie.");
  setText("events-count", detections.length === 1 ? "1 detectie" : detections.length + " detecties");
  setText("page-indicator", "Pagina " + page + " van " + pages);
  byId("timeline-pagination").hidden = pages <= 1;
  byId("page-prev").disabled = page <= 1;
  byId("page-next").disabled = page >= pages;
}

function renderPeriod() {
  for (const button of document.querySelectorAll("[data-quick]")) button.setAttribute("aria-pressed", String(button.dataset.quick === activeShortcut));
  const label = selectionLabel();
  setText("date-selection", label);
  if (!snapshot) return;
  const detections = snapshot.events.filter((event) => event.type === "detection" && matches(event.time));
  renderTimeline(detections);
  byId("open-statistics").disabled = false;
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
  page = 1;
  selection = { from, to };
  byId("date-picker").open = false;
  byId("date-picker").querySelector("summary").focus();
  renderPeriod();
});
byId("reset-filters").addEventListener("click", () => {
  form.reset();
  syncMode();
  activeShortcut = "all";
  page = 1;
  selection = { from: "", to: "" };
  byId("date-picker").open = false;
  byId("date-picker").querySelector("summary").focus();
  renderPeriod();
});
byId("open-statistics").addEventListener("click", () => {
  const query = selection.from ? "?" + new URLSearchParams(selection) : "";
  location.assign("inzichten.html" + query);
});


function applyQuickDate(from, to) {
  page = 1;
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

const requested = new URLSearchParams(location.search);
const validDay = (day) => Boolean(day && /^\d{4}-\d{2}-\d{2}$/.test(day) && browserDay(day + "T12:00:00") === day);
const from = requested.get("from") || requested.get("date");
const to = requested.get("to") || from;
if (validDay(from) && validDay(to) && to >= from) {
  activeShortcut = "";
  applyQuickDate(from, to);
} else {
  syncMode();
}
byId("page-prev").addEventListener("click", () => { if (page > 1) { page--; renderPeriod(); } });
byId("page-next").addEventListener("click", () => { if (!byId("page-next").disabled) { page++; renderPeriod(); } });
startLiveUpdates(loadEvents);
