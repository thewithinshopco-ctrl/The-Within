const $ = (selector) => document.getElementById(selector);
const number = new Intl.NumberFormat();
const percent = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1 });
const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const unknownCountry = "#unselected";
const state = { rows: null, request: null, page: 1, sort: "time", order: "desc", syncing: false };
let nextPoll;
let debounce;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function filters() {
  const country = $("signup-country").value;
  const start = $("signup-from").value;
  const through = $("signup-through").value;
  if (start && through && start > through) throw new Error("Through date must be on or after the start date.");
  const query = new URLSearchParams({
    search: $("signup-search").value.trim(), page: state.page, sort: state.sort, order: state.order,
  });
  if (country) query.set("country", country === unknownCountry ? "" : country);
  if (start) query.set("from", new Date(start + "T00:00:00").toISOString());
  if (through) {
    const dayAfter = new Date(through + "T00:00:00");
    dayAfter.setDate(dayAfter.getDate() + 1);
    query.set("before", dayAfter.toISOString());
  }
  return query;
}

function hasFilters() {
  return ["signup-search", "signup-country", "signup-from", "signup-through"].some((id) => $(id).value);
}

function showError(message) {
  $("signup-filter-error").hidden = !message;
  $("signup-filter-error").textContent = message ?? "";
}

function tableMessage(message) {
  const row = element("tr");
  const cell = element("td", message, "signup-table-empty");
  cell.colSpan = 4;
  row.append(cell);
  $("signup-rows").replaceChildren(row);
}

function renderSync(status) {
  const labels = {
    unconfigured: "Inbox not connected",
    ready: "Waiting to sync",
    syncing: "Syncing notifications",
    connected: "Inbox connected",
    error: "Connection issue",
  };
  $("inbox-phase").textContent = labels[status.phase];
  $("inbox-dot").dataset.state = status.phase;
  $("inbox-last-sync").textContent = status.lastSyncAt
    ? "Last synced " + dateTime.format(status.lastSyncAt)
    : status.phase === "syncing" ? "Sync in progress" : "Waiting for first sync";
  const syncing = state.syncing || status.phase === "syncing";
  $("sync-signups").disabled = !status.configured || syncing;
  $("sync-signups").toggleAttribute("data-syncing", syncing);

  const unparsed = status.unparsed === 1 ? "1 matching notification needs review."
    : number.format(status.unparsed) + " matching notifications need review.";
  const message = status.message ?? (status.unparsed ? unparsed : "");
  $("inbox-message").hidden = !message;
  $("inbox-message-title").textContent = status.message ? labels[status.phase] : "Some notifications could not be read";
  $("inbox-message-icon").textContent = status.phase === "unconfigured" ? "mail" : "info";
  $("inbox-message-text").textContent = message;
}

function renderCountries(data) {
  const select = $("signup-country");
  const selected = select.value;
  const options = data.countries.map(({ key, country }) => new Option(country ?? "Country not selected", key || unknownCountry));
  select.replaceChildren(new Option("All countries", ""), ...options);
  select.value = selected;
  if (select.selectedIndex < 0) select.value = "";

  const rows = data.distribution.map(({ country, count }) => {
    const share = count / data.filteredCount;
    const row = element("li");
    const name = element("span", country ?? "Country not selected", "signup-distribution-name");
    const track = element("div", undefined, "funnel-track");
    track.setAttribute("aria-hidden", "true");
    track.style.setProperty("--share", (share * 100) + "%");
    track.append(element("i"));
    const value = element("span", undefined, "signup-distribution-value");
    value.append(element("strong", number.format(count)), element("span", percent.format(share)));
    row.append(name, track, value);
    return row;
  });
  $("country-distribution").replaceChildren(...rows);
  $("country-distribution").hidden = !rows.length;
  $("distribution-empty").hidden = Boolean(rows.length);
  $("distribution-empty").textContent = data.metrics.total
    ? "No countries match these filters." : "Country totals will appear after signups sync.";
}

function renderTable(data) {
  if (!data.signups.length) {
    tableMessage(data.metrics.total ? "No submissions match these filters."
      : data.status.lastSyncAt ? "No password-page signups found in the connected inbox."
        : "Submissions will appear after the first inbox sync.");
  } else {
    const rows = data.signups.map((signup) => {
      const row = element("tr");
      const stamp = element("time", dateTime.format(signup.submittedAt));
      stamp.dateTime = new Date(signup.submittedAt).toISOString();
      const submitted = element("td");
      submitted.append(stamp);
      row.append(
        element("td", signup.email),
        element("td", signup.country ?? "—"),
        element("td", signup.comments || "—"),
        submitted,
      );
      return row;
    });
    $("signup-rows").replaceChildren(...rows);
  }
  const pages = Math.max(1, Math.ceil(data.filteredCount / data.pageSize));
  const first = (data.page - 1) * data.pageSize + 1;
  $("signup-pagination").hidden = pages <= 1;
  $("signup-prev-page").disabled = data.page <= 1;
  $("signup-next-page").disabled = data.page >= pages;
  $("signup-page-detail").textContent = data.filteredCount
    ? number.format(first) + "–" + number.format(first + data.signups.length - 1) + " of " + number.format(data.filteredCount)
    : "";
}

function render(data) {
  state.rows = data;
  state.page = data.page;
  $("total-signups").textContent = number.format(data.metrics.total);
  $("total-countries").textContent = number.format(data.metrics.uniqueCountries);
  $("signup-result-count").textContent = number.format(data.filteredCount) +
    (hasFilters() ? " matching" : "") + (data.filteredCount === 1 ? " submission" : " submissions");
  $("clear-signup-filters").disabled = !hasFilters();
  $("export-signups").disabled = data.filteredCount === 0;
  renderSync(data.status);
  renderCountries(data);
  renderTable(data);
}

function schedulePoll() {
  if (!document.hidden) nextPoll = setTimeout(load, state.rows?.status.phase === "syncing" ? 2000 : 20_000);
}

async function load() {
  clearTimeout(nextPoll);
  clearTimeout(debounce);
  state.request?.abort();
  state.request = null;
  $("clear-signup-filters").disabled = !hasFilters();
  $("export-signups").disabled = true;
  let query;
  try {
    query = filters();
  } catch (error) {
    showError(error.message);
    $("signup-table-scroll").setAttribute("aria-busy", "false");
    return;
  }
  showError(null);
  const controller = new AbortController();
  state.request = controller;
  $("signup-table-scroll").setAttribute("aria-busy", "true");
  try {
    const response = await fetch("/api/signups?" + query, { signal: controller.signal, cache: "no-store" });
    const data = await response.json();
    if (state.request !== controller) return;
    if (!response.ok) throw new Error(data.error || "Could not load signups.");
    render(data);
  } catch (error) {
    if (state.request !== controller) return;
    const message = error.message === "Failed to fetch" ? "Could not reach the local signup server." : error.message;
    showError(message);
    if (!state.rows) {
      tableMessage("Signup reports are temporarily unavailable.");
      $("distribution-empty").textContent = "Country totals are temporarily unavailable.";
      $("signup-result-count").textContent = "Reports unavailable";
    }
  } finally {
    if (state.request === controller) {
      state.request = null;
      $("signup-table-scroll").setAttribute("aria-busy", "false");
      schedulePoll();
    }
  }
}

function changeFilters() {
  state.page = 1;
  void load();
}

$("signup-filters").addEventListener("submit", (event) => {
  event.preventDefault();
  changeFilters();
});
$("signup-search").addEventListener("input", () => {
  clearTimeout(debounce);
  clearTimeout(nextPoll);
  state.request?.abort();
  state.request = null;
  $("export-signups").disabled = true;
  $("clear-signup-filters").disabled = !hasFilters();
  debounce = setTimeout(changeFilters, 220);
});
for (const id of ["signup-country", "signup-from", "signup-through"]) $(id).addEventListener("change", changeFilters);
$("clear-signup-filters").addEventListener("click", () => {
  $("signup-filters").reset();
  changeFilters();
});

const sortButtons = [...document.querySelectorAll("[data-sort]")];
for (const button of sortButtons) button.addEventListener("click", () => {
  const sort = button.dataset.sort;
  state.order = state.sort === sort ? (state.order === "asc" ? "desc" : "asc") : (sort === "time" ? "desc" : "asc");
  state.sort = sort;
  for (const other of sortButtons) {
    const selected = other === button;
    if (selected) other.parentElement.setAttribute("aria-sort", state.order === "asc" ? "ascending" : "descending");
    else other.parentElement.removeAttribute("aria-sort");
    other.querySelector(".icon").textContent = selected ? (state.order === "asc" ? "north" : "south") : "unfold_more";
  }
  changeFilters();
});

$("signup-prev-page").addEventListener("click", () => { state.page--; void load(); });
$("signup-next-page").addEventListener("click", () => { state.page++; void load(); });
$("export-signups").addEventListener("click", () => { location.href = "/api/signups/export.csv?" + filters(); });

$("sync-signups").addEventListener("click", async () => {
  state.syncing = true;
  $("sync-signups").disabled = true;
  try {
    const response = await fetch("/api/signups/sync", { method: "POST" });
    if (!response.ok) throw new Error((await response.json()).error || "Could not start inbox sync.");
    await load();
  } catch (error) {
    showError(error.message);
  } finally {
    state.syncing = false;
    if (state.rows) renderSync(state.rows.status);
  }
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) clearTimeout(nextPoll);
  else void load();
});

$("signups-timezone").textContent = "Times shown in " + dateTime.resolvedOptions().timeZone.replaceAll("_", " ");
void load();
