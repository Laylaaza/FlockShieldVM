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

function renderPeriod() {
  for (const button of document.querySelectorAll("[data-quick]")) button.setAttribute("aria-pressed", String(button.dataset.quick === activeShortcut));
  const label = selectionLabel();
  setText("date-selection", label);
  if (!snapshot) return;
  const detections = snapshot.events.filter((event) => event.type === "detection" && matches(event.time));
  const list = byId("events-list");
  list.replaceChildren();
  for (const event of detections) addEventItem(list, event, true);
  setText("events-count", detections.length === 1 ? "1 detectie" : detections.length + " detecties");
  if (!detections.length) addElement(list, "li", "events-empty", "Geen detecties in deze selectie.");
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
byId("open-statistics").addEventListener("click", () => {
  const query = selection.from ? "?" + new URLSearchParams(selection) : "";
  location.assign("inzichten.html" + query);
});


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
startLiveUpdates(loadEvents);
