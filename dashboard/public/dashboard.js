const $ = (id) => document.getElementById(id);
const countFormat = new Intl.NumberFormat("en-US");
const percentFormat = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 2 });
const regionNames = new Intl.DisplayNames("en-US", { type: "region", fallback: "none" });
const formatterCache = new Map();

const metrics = {
  revenue: { label: "Total revenue", tab: "Revenue", icon: "payments", report: "sales", type: "money", note: "Shopify total sales" },
  grossSales: { label: "Gross sales", icon: "sell", report: "sales", type: "money", note: "Before discounts and reversals" },
  netSales: { label: "Net sales", icon: "receipt_long", report: "sales", type: "money", note: "After discounts and reversals" },
  orders: { label: "Orders", icon: "shopping_bag", report: "sales", note: "Across all sales channels" },
  units: { label: "Net items sold", icon: "inventory_2", report: "sales", note: "After returned and reversed items" },
  averageOrder: { label: "Average order value", icon: "calculate", report: "sales", type: "money", note: "Before post-order adjustments" },
  visitors: { label: "Visitors", icon: "person", report: "traffic", note: "Unique Online Store visitors" },
  sessions: { label: "Sessions", icon: "language", report: "traffic", note: "Online Store visits" },
  conversion: { label: "Conversion rate", tab: "Conversion", icon: "trending_up", report: "traffic", type: "percent", note: "Sessions that completed checkout" },
  cart: { label: "Added to cart", icon: "shopping_cart", report: "traffic", note: "Sessions with a cart addition" },
  customers: { label: "Customers", icon: "group", report: "customers", note: "Placed an order in this period" },
  newCustomers: { label: "New customers", tab: "New", icon: "person_add", report: "customers", note: "Placed their first order" },
  returningCustomers: { label: "Returning customers", tab: "Returning", icon: "repeat", report: "customers", note: "Had purchased before" },
  returningRate: { label: "Returning customer rate", tab: "Returning rate", icon: "percent", report: "customers", type: "percent", note: "Share of customers who returned" },
  firstTimeSales: { label: "First-time customers", report: "customers", type: "money" },
  returningSales: { label: "Returning customers", report: "customers", type: "money" },
};

const views = {
  overview: {
    section: "Overview",
    title: "Store overview",
    description: "Sales, traffic, and customers for The Within.",
    cards: ["revenue", "orders", "visitors", "conversion"],
    chart: ["revenue", "orders", "visitors", "conversion"],
  },
  sales: {
    section: "Sales",
    title: "Sales performance",
    description: "Shopify sales and orders across all channels.",
    cards: ["revenue", "grossSales", "netSales", "orders", "averageOrder", "units"],
    chart: ["revenue", "netSales", "orders"],
  },
  traffic: {
    section: "Traffic",
    title: "Online Store traffic",
    description: "Human visitors, traffic sources, and checkout activity.",
    cards: ["visitors", "sessions", "conversion", "cart"],
    chart: ["visitors", "sessions", "conversion"],
  },
  customers: {
    section: "Customers",
    title: "Customer insights",
    description: "Track first purchases and repeat customer activity.",
    cards: ["customers", "newCustomers", "returningCustomers", "returningRate"],
    chart: ["customers", "newCustomers", "returningCustomers", "returningRate"],
  },
};

const periodLabels = {
  last_7: "Last 7 days",
  last_30: "Last 30 days",
  last_90: "Last 90 days",
  month_to_date: "Month to date",
  year_to_date: "Year to date",
  custom: "Custom dates",
};
const grainLabels = { day: "Daily", week: "Weekly", month: "Monthly", quarter: "Quarterly", year: "Yearly" };

const state = {
  view: "overview",
  metric: "revenue",
  selection: { period: "last_30" },
  payload: null,
  request: null,
  error: null,
  chart: null,
};

function node(tag, options = {}) {
  const element = document.createElement(tag);
  if (options.text !== undefined) element.textContent = options.text;
  if (options.className) element.className = options.className;
  return element;
}

function format(value, type, compact = false) {
  if (!Number.isFinite(value)) return "—";
  const currency = state.payload?.connection.shop?.currency;
  if (type === "percent") return percentFormat.format(value);

  const money = type === "money" && currency;
  if (!money && !compact) return countFormat.format(value);
  const key = (money ? currency : "count") + "/" + compact;
  if (!formatterCache.has(key)) {
    const options = money ? { style: "currency", currency } : {};
    if (compact) Object.assign(options, { notation: "compact", maximumFractionDigits: 1 });
    formatterCache.set(key, new Intl.NumberFormat("en-US", options));
  }
  return formatterCache.get(key).format(value);
}

function dateObject(date) {
  return new Date(date + "T12:00:00Z");
}

function displayRange(range) {
  const options = { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" };
  const formatter = new Intl.DateTimeFormat("en-US", options);
  return formatter.formatRange(dateObject(range.from), dateObject(range.to));
}

function chartDate(date, grain, short = false) {
  if (grain === "year") return date.slice(0, 4);
  if (grain === "quarter") return "Q" + Math.ceil(Number(date.slice(5, 7)) / 3) + " " + date.slice(0, 4);
  const options = { month: "short", timeZone: "UTC" };
  if (grain !== "month") options.day = "numeric";
  if (!short || grain === "month") options.year = "numeric";
  const label = new Intl.DateTimeFormat("en-US", options).format(dateObject(date));
  return grain === "week" && !short ? "Week of " + label : label;
}

function metricValue(key) {
  return state.payload?.reports[metrics[key].report]?.[key];
}

function metricCard(key) {
  const metric = metrics[key];
  const card = node("article", { className: "metric-card" });
  const heading = node("div", { className: "metric-title" });
  const tone = metric.report === "traffic" ? "" : metric.report === "sales" ? " sand" : " stone";
  const icon = node("span", { className: "metric-icon icon" + tone, text: metric.icon });
  icon.setAttribute("aria-hidden", "true");
  heading.append(icon, node("h2", { text: metric.label }));

  const value = metricValue(key);
  const display = node("p", { className: "metric-value", text: format(value, metric.type) });
  if (!Number.isFinite(value)) {
    display.dataset.empty = "";
    display.setAttribute("aria-label", metric.label + " unavailable");
  }
  card.append(heading, display, node("p", { className: "metric-note", text: metric.note }));
  return card;
}

function renderMetrics() {
  const keys = views[state.view].cards;
  $("metric-grid").dataset.columns = keys.length === 6 ? "3" : "4";
  $("metric-grid").replaceChildren(...keys.map(metricCard));
}

function renderDetails(container, keys) {
  const items = keys.map((key) => {
    const item = node("div");
    item.append(
      node("dt", { text: metrics[key].label }),
      node("dd", { text: format(metricValue(key), metrics[key].type) }),
    );
    return item;
  });
  $(container).replaceChildren(...items);
}

function renderFunnel() {
  const traffic = state.payload?.reports.traffic;
  const steps = [
    ["sessions", "Online Store sessions"],
    ["cart", "Added to cart"],
    ["checkout", "Reached checkout"],
    ["purchased", "Completed checkout"],
  ];
  const items = steps.map(([key, label]) => {
    const value = traffic?.[key];
    const share = traffic?.sessions > 0 && Number.isFinite(value) ? value / traffic.sessions : null;
    const item = node("li");
    const headline = node("div", { className: "funnel-header" });
    const figure = node("div", { className: "funnel-value" });
    figure.append(node("strong", { text: format(value) }));
    if (Number.isFinite(share)) figure.append(node("span", { text: format(share, "percent") }));
    headline.append(node("span", { className: "funnel-label", text: label }), figure);
    const track = node("div", { className: "funnel-track" });
    track.setAttribute("aria-hidden", "true");
    track.append(node("i"));
    if (share !== null) track.style.setProperty("--share", Math.min(100, share * 100) + "%");
    item.append(headline, track);
    return item;
  });
  $("funnel").replaceChildren(...items);
}

function emptyReport(key) {
  if (state.error) return "The dashboard couldn’t load this report.";
  if (!state.payload) return "Loading Shopify reports";
  if (state.payload.issues[key]) return "Shopify couldn’t load this report.";
  if (state.payload.connection.state === "unconfigured" || state.payload.connection.state === "error") {
    return "Awaiting Shopify data";
  }
  return "No activity in this date range";
}

function renderBreakdown(key, dimension) {
  const rows = state.payload?.reports[key] ?? [];
  const sessions = state.payload?.reports.traffic?.sessions;
  const table = node("table");
  table.setAttribute("aria-label", key === "countries" ? "Top countries by sessions" : "Top traffic sources by sessions");
  const header = table.createTHead().insertRow();
  for (const label of [dimension, "Sessions", "Visitors", "Conversion"]) {
    const th = node("th", { text: label });
    th.scope = "col";
    header.append(th);
  }
  const body = table.createTBody();

  if (!rows.length) {
    const row = body.insertRow();
    row.className = "table-empty";
    const cell = row.insertCell();
    cell.colSpan = 4;
    cell.textContent = emptyReport(key);
  }
  for (const entry of rows) {
    const row = body.insertRow();
    const name = row.insertCell();
    name.textContent = key === "countries" && /^[A-Z]{2}$/.test(entry.name)
      ? regionNames.of(entry.name) ?? entry.name : entry.name;
    if (sessions > 0 && entry.sessions > 0) {
      const share = node("span", { className: "table-share" });
      share.style.setProperty("--share", Math.min(100, 100 * entry.sessions / sessions) + "%");
      share.setAttribute("aria-hidden", "true");
      name.append(share);
    }
    row.insertCell().textContent = format(entry.sessions);
    row.insertCell().textContent = format(entry.visitors);
    row.insertCell().textContent = format(entry.conversion, "percent");
  }
  $(key).replaceChildren(table);
}

function renderMetricSwitch() {
  const buttons = views[state.view].chart.map((key) => {
    const metric = metrics[key];
    const button = node("button", { text: metric.tab ?? metric.label });
    button.type = "button";
    button.dataset.metric = key;
    return button;
  });
  $("metric-switch").replaceChildren(...buttons);
}

function renderTrend() {
  const metric = metrics[state.metric];
  const key = metric.report === "traffic" ? "trafficTrend" : "salesTrend";
  const grain = state.payload?.range.grain ?? "day";
  const rows = state.payload?.reports[key] ?? [];
  const hasValues = rows.some((row) => Number.isFinite(row[state.metric]));
  const canvas = $("trend-chart");
  const placeholder = $("chart-placeholder");

  for (const button of $("metric-switch").children) {
    button.setAttribute("aria-pressed", String(button.dataset.metric === state.metric));
  }
  $("trend-context").textContent = grainLabels[grain] + " · " + metric.label;
  $("chart-data").hidden = !hasValues;
  canvas.hidden = !hasValues || !window.Chart;
  placeholder.hidden = hasValues && Boolean(window.Chart);
  state.chart?.destroy();
  state.chart = null;

  if (!hasValues) {
    $("chart-empty-title").textContent = emptyReport(key);
    $("chart-empty-context").textContent = "";
    return;
  }

  const chartKey = state.metric;
  $("chart-table-metric").textContent = metric.label;
  $("chart-table-body").replaceChildren(...rows.map((entry) => {
    const row = node("tr");
    row.append(
      node("td", { text: chartDate(entry.date, grain) }),
      node("td", { text: format(entry[chartKey], metric.type) }),
    );
    return row;
  }));
  if (!window.Chart) {
    $("chart-empty-title").textContent = "The chart couldn’t load";
    $("chart-empty-context").textContent = "Open the data table to view the report.";
    return;
  }

  canvas.setAttribute("aria-label", metric.label + " over time. A data table follows the chart.");
  const context = canvas.getContext("2d");
  const areaFill = context.createLinearGradient(0, 0, 0, canvas.parentElement.clientHeight);
  areaFill.addColorStop(0, "#85977740");
  areaFill.addColorStop(1, "#85977703");
  state.chart = new window.Chart(context, {
    type: "line",
    data: {
      labels: rows.map((row) => chartDate(row.date, grain, true)),
      datasets: [{
        label: metric.label,
        data: rows.map((row) => row[chartKey]),
        backgroundColor: areaFill,
        borderColor: "#596e50",
        borderWidth: 2,
        pointRadius: rows.length <= 2 ? 3 : 0,
        pointHoverRadius: 4,
        pointBackgroundColor: "#596e50",
        pointBorderColor: "#fffefa",
        pointHoverBorderWidth: 2,
        fill: "origin",
        tension: .23,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: matchMedia("(prefers-reduced-motion: reduce)").matches ? false : { duration: 230 },
      interaction: { mode: "index", intersect: false },
      scales: {
        x: {
          grid: { display: false },
          border: { color: "#e5dfd4" },
          ticks: { color: "#68665b", maxRotation: 0, maxTicksLimit: 8 },
        },
        y: {
          beginAtZero: true,
          grid: { color: "#eee9e0" },
          border: { display: false },
          ticks: {
            color: "#68665b",
            maxTicksLimit: 5,
            callback: (value) => format(value, metric.type, true),
          },
        },
      },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: "#383f32",
          padding: 10,
          displayColors: false,
          callbacks: {
            title: ([point]) => chartDate(rows[point.dataIndex].date, grain),
            label: (point) => metric.label + "  " + format(point.parsed.y, metric.type),
          },
        },
      },
    },
  });
}

function renderConnection() {
  const connection = state.payload?.connection;
  const shop = connection?.shop;
  const status = state.error ? "error" : connection?.state ?? "loading";
  const isSnapshot = status === "snapshot";
  const partialSnapshot = isSnapshot && Object.keys(state.payload.issues).length > 0;
  const labels = {
    unconfigured: "Waiting for Shopify",
    error: "Connection issue",
    limited: "Some reports unavailable",
    connected: shop?.name,
    snapshot: "Saved Shopify reports",
    loading: "Checking connection",
  };
  $("status-dot").dataset.state = status;
  $("store-status").textContent = labels[status];
  $("store-control").title = shop?.domain ?? labels[status];

  const banner = $("connection-banner");
  banner.hidden = status === "connected" || (isSnapshot && !partialSnapshot) || status === "loading";
  const titles = {
    unconfigured: "Waiting for Shopify reports",
    limited: "Some Shopify reports are unavailable",
    snapshot: "Some Shopify reports are unavailable",
    error: "Shopify reports are unavailable",
  };
  $("connection-title").textContent = titles[status] ?? "";
  $("connection-icon").textContent = status === "unconfigured" ? "link" : "info";
  $("connection-message").textContent = state.error ?? connection?.message ?? "";

  const updatedAt = state.payload?.updatedAt;
  if (updatedAt) {
    const time = new Date(updatedAt);
    const options = isSnapshot
      ? { dateStyle: "medium", timeStyle: "short", timeZone: shop.timezone }
      : { timeStyle: "short" };
    $("sync-time").textContent = (isSnapshot ? "Captured " : "Updated ") + new Intl.DateTimeFormat("en-US", options).format(time);
    $("sync-time").title = time.toLocaleString();
  } else {
    $("sync-time").textContent = "Waiting for Shopify";
    $("sync-time").removeAttribute("title");
  }
  $("report-source").textContent = isSnapshot ? "Shopify Analytics snapshot" : "Shopify Analytics";
  $("refresh-button").hidden = isSnapshot;
  $("report-timezone").textContent = shop
    ? shop.currency + " · " + shop.timezone.replaceAll("_", " ")
    : "Dates follow the store’s time zone when connected.";

  const description = state.view === "overview" && shop
    ? "Sales, traffic, and customers for " + shop.name + "."
    : views[state.view].description;
  $("page-description").textContent = description;
}

function renderDashboard() {
  const range = state.payload?.range;
  if (range) {
    $("period-label").textContent = periodLabels[range.period];
    $("range-label").textContent = displayRange(range);
  }
  renderConnection();
  renderMetrics();
  renderFunnel();
  renderTrend();
  renderBreakdown("countries", "Country");
  renderBreakdown("sources", "Source");
  renderDetails("overview-customers", views.customers.cards);
  renderDetails("customer-sales", ["firstTimeSales", "returningSales"]);
}

function setBusy(busy) {
  $("report-content").setAttribute("aria-busy", String(busy));
  $("refresh-button").disabled = busy;
  $("refresh-button").toggleAttribute("data-loading", busy);
  for (const button of $("date-form").querySelectorAll('[type="submit"]')) button.disabled = busy;
  if (busy) $("report-announcement").textContent = "Loading Shopify reports.";
}

async function loadDashboard({ selection = state.selection, refresh = false, fromDialog = false } = {}) {
  state.request?.abort();
  const controller = new AbortController();
  state.request = controller;
  setBusy(true);

  const search = new URLSearchParams(selection);
  if (refresh) search.set("refresh", "1");

  try {
    const response = await fetch("/api/dashboard?" + search, {
      signal: controller.signal,
      cache: "no-store",
    });
    const payload = await response.json();
    if (state.request !== controller) return;
    if (response.status === 400 && fromDialog) {
      $("date-error").textContent = payload.error;
      $("date-error").hidden = false;
      return;
    }
    if (!response.ok) throw new Error("Couldn’t load the local dashboard. Try refreshing.");
    state.payload = payload;
    state.selection = selection;
    state.error = null;
    renderDashboard();
    if (fromDialog) $("date-dialog").close();
    $("report-announcement").textContent = {
      connected: "Shopify reports updated.",
      snapshot: "Saved Shopify reports loaded.",
    }[payload.connection.state] ?? payload.connection.message;
  } catch (error) {
    if (state.request !== controller || error.name === "AbortError") return;
    state.payload = null;
    state.error = "The local dashboard couldn’t load reports. Try refreshing.";
    renderDashboard();
    $("report-announcement").textContent = state.error;
    if (fromDialog) $("date-dialog").close();
  } finally {
    if (state.request === controller) {
      setBusy(false);
      state.request = null;
    }
  }
}

function showView(scroll = false) {
  const view = location.hash.slice(1) || "overview";
  if (Object.hasOwn(views, view)) state.view = view;
  const selected = views[state.view];
  state.metric = selected.chart[0];
  $("section-label").textContent = selected.section;
  $("page-title").textContent = selected.title;
  for (const link of document.querySelectorAll("[data-nav]")) {
    if (link.dataset.nav === state.view) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  for (const section of document.querySelectorAll("[data-views]")) {
    section.hidden = !section.dataset.views.split(" ").includes(state.view);
  }
  $("report-grid").classList.toggle("wide", !["overview", "traffic"].includes(state.view));
  renderMetricSwitch();
  renderDashboard();
  if (scroll && Object.hasOwn(views, view)) window.scrollTo(0, 0);
}

function openDates() {
  const range = state.payload?.range;
  const availablePeriods = state.payload?.availablePeriods;
  $("date-form").hidden = Boolean(availablePeriods);
  $("date-dialog-context").textContent = availablePeriods
    ? "Choose a date range included in the Shopify snapshot."
    : "Choose a preset or enter specific dates.";
  for (const button of $("presets").children) {
    button.hidden = availablePeriods ? !availablePeriods.includes(button.dataset.period) : false;
    button.setAttribute("aria-pressed", String(button.dataset.period === state.selection.period));
  }
  $("date-error").hidden = true;
  $("start-date").value = range?.from ?? "";
  $("end-date").value = range?.to ?? "";
  $("start-date").max = range?.today ?? "";
  $("end-date").max = range?.today ?? "";
  $("date-dialog").showModal();
}

$("metric-switch").addEventListener("click", (event) => {
  const key = event.target.closest("button")?.dataset.metric;
  if (!key || key === state.metric) return;
  state.metric = key;
  renderTrend();
});

$("date-button").addEventListener("click", openDates);
$("refresh-button").addEventListener("click", () => loadDashboard({ refresh: true }));

$("presets").addEventListener("click", (event) => {
  const period = event.target.closest("button")?.dataset.period;
  if (!period) return;
  $("date-error").hidden = true;
  for (const button of $("presets").children) {
    button.setAttribute("aria-pressed", String(button.dataset.period === period));
  }
  loadDashboard({ selection: { period }, fromDialog: true });
});

$("date-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const from = $("start-date").value;
  const to = $("end-date").value;
  if (from > to) {
    $("date-error").textContent = "The end date must be on or after the start date.";
    $("date-error").hidden = false;
    return;
  }
  $("date-error").hidden = true;
  loadDashboard({ selection: { period: "custom", from, to }, fromDialog: true });
});

for (const button of document.querySelectorAll("[data-close]")) {
  button.addEventListener("click", () => $(button.dataset.close).close());
}
window.addEventListener("hashchange", () => showView(true));
window.Chart && (window.Chart.defaults.font.family = '"DM Sans", system-ui, sans-serif');
showView();
loadDashboard();
