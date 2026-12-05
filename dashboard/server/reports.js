import { ShopifyError } from "./shopify.js";

const salesMetrics = {
  revenue: "total_sales",
  grossSales: "gross_sales",
  netSales: "net_sales",
  orders: "orders",
  units: "net_items_sold",
  averageOrder: "average_order_value",
};

const customerMetrics = {
  customers: "customers",
  newCustomers: "new_customers",
  returningCustomers: "returning_customers",
  returningRate: "returning_customer_rate",
  firstTimeSales: "total_sales_first_time",
  returningSales: "total_sales_returning",
};

const trafficMetrics = {
  visitors: "online_store_visitors",
  sessions: "sessions",
  conversion: "conversion_rate",
  cart: "sessions_with_cart_additions",
  checkout: "sessions_that_reached_checkout",
  purchased: "sessions_that_completed_checkout",
};

const humanTraffic = " WHERE human_or_bot_session = 'human'";

function fields(metrics) {
  return Object.values(metrics).join(", ");
}

function number(value, isPercent = false) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || !value.trim()) return null;
  const trimmed = value.trim();
  const explicitPercent = isPercent && trimmed.endsWith("%");
  const digits = explicitPercent ? trimmed.slice(0, -1).trim() : trimmed;
  if (!digits) return null;
  const amount = Number(digits);
  return Number.isFinite(amount) ? amount / (explicitPercent ? 100 : 1) : null;
}

function values(metrics, row) {
  return Object.fromEntries(Object.entries(metrics).map(([key, field]) => [
    key,
    number(row?.[field], field.endsWith("_rate")),
  ]));
}

function series(metrics, grain, rows) {
  return rows.flatMap((row) => {
    const date = String(row[grain] ?? "").slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(date) ? [{ date, ...values(metrics, row) }] : [];
  });
}

function breakdown(dimension, rows) {
  return rows.map((row) => ({
    name: String(row[dimension] || "Unknown"),
    sessions: number(row.sessions),
    visitors: number(row.online_store_visitors),
    conversion: number(row.conversion_rate, true),
  }));
}

export function reportDefinitions(range) {
  const dates = " SINCE " + range.from + " UNTIL " + range.to;
  const timeSeries = " TIMESERIES " + range.grain + dates + " ORDER BY " + range.grain + " ASC";
  const salesTrend = {
    revenue: salesMetrics.revenue,
    netSales: salesMetrics.netSales,
    orders: salesMetrics.orders,
    customers: customerMetrics.customers,
    newCustomers: customerMetrics.newCustomers,
    returningCustomers: customerMetrics.returningCustomers,
    returningRate: customerMetrics.returningRate,
  };
  const trafficTrend = {
    visitors: trafficMetrics.visitors, sessions: trafficMetrics.sessions, conversion: trafficMetrics.conversion,
  };
  const trafficBreakdown = (dimension) => ({
    query: "FROM sessions SHOW sessions, online_store_visitors, conversion_rate" +
      humanTraffic + " GROUP BY " + dimension + dates + " ORDER BY sessions DESC LIMIT 10",
    read: (rows) => breakdown(dimension, rows),
  });
  return {
    sales: {
      query: "FROM sales SHOW " + fields(salesMetrics) + dates,
      read: ([row]) => values(salesMetrics, row),
    },
    customers: {
      query: "FROM sales SHOW " + fields(customerMetrics) + dates,
      read: ([row]) => values(customerMetrics, row),
    },
    traffic: {
      query: "FROM sessions SHOW " + fields(trafficMetrics) + humanTraffic + dates,
      read: ([row]) => values(trafficMetrics, row),
    },
    salesTrend: {
      query: "FROM sales SHOW " + fields(salesTrend) + timeSeries,
      read: (rows) => series(salesTrend, range.grain, rows),
    },
    trafficTrend: {
      query: "FROM sessions SHOW " + fields(trafficTrend) + humanTraffic + timeSeries,
      read: (rows) => series(trafficTrend, range.grain, rows),
    },
    countries: trafficBreakdown("session_country"),
    sources: trafficBreakdown("referrer_source"),
  };
}

export async function loadReports(client, range) {
  const definitions = Object.entries(reportDefinitions(range));
  const reports = {};
  const issues = {};

  // Keep Shopify request bursts small for an installed app with standard API limits.
  for (let index = 0; index < definitions.length; index += 3) {
    await Promise.all(definitions.slice(index, index + 3).map(async ([key, { query, read }]) => {
      try {
        reports[key] = read(await client.report(query));
      } catch (error) {
        issues[key] = error instanceof ShopifyError
          ? { code: error.code, message: error.message }
          : { code: "report", message: "Shopify returned an unexpected report format." };
      }
    }));
  }

  return { reports, issues, updatedAt: Object.keys(reports).length ? new Date().toISOString() : null };
}
