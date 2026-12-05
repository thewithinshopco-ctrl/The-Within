import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { validateCredentials } from "../server/config.js";
import { dateSelection, reportingRange } from "../server/dates.js";
import { createApp } from "../server/index.js";
import { ShopifyClient } from "../server/shopify.js";

const fixtureDomain = "isolated-fixture.myshopify.com";
const fixtureToken = "test-fixture-token";
const queryRange = "from=2025-01-02&to=2025-01-08";

async function runServer(app, callback) {
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    await callback("http://127.0.0.1:" + server.address().port);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function shopifyFixture({ failCountries = false } = {}) {
  const queries = [];
  const credentials = { shop: fixtureDomain, token: fixtureToken };
  const client = new ShopifyClient(credentials, async (url, request) => {
    assert.equal(url, "https://" + fixtureDomain + "/admin/api/2026-10/graphql.json");
    assert.equal(request.headers["X-Shopify-Access-Token"], fixtureToken);
    const { query, variables } = JSON.parse(request.body);
    if (query.includes("ShopContext")) {
      return Response.json({ data: { shop: {
        name: "Isolated test store",
        myshopifyDomain: fixtureDomain,
        currencyCode: "CAD",
        ianaTimezone: "America/Los_Angeles",
      } } });
    }

    const report = variables.query;
    queries.push(report);
    assert.match(report, /SINCE 2025-01-02 UNTIL 2025-01-08/);
    if (report.startsWith("FROM sessions")) assert.match(report, /human_or_bot_session = 'human'/);
    if (failCountries && report.includes("session_country")) {
      return Response.json({ errors: [{ message: "Access denied; " + fixtureToken }] });
    }
    const row = report.startsWith("FROM sales") ? {
      day: "2025-01-02T00:00:00",
      total_sales: "127.04",
      gross_sales: "190",
      net_sales: "-5.00",
      orders: 10,
      average_order_value: 15,
      net_items_sold: 11,
      customers: 7,
      new_customers: 4,
      returning_customers: 3,
      returning_customer_rate: 3 / 7,
      total_sales_first_time: "20.04",
      total_sales_returning: "107.00",
    } : {
      day: "2025-01-02T00:00:00",
      session_country: "CA",
      referrer_source: "search",
      sessions: "20",
      online_store_visitors: "17",
      conversion_rate: "10%",
      sessions_with_cart_additions: "4",
      sessions_that_reached_checkout: "3",
      sessions_that_completed_checkout: "2",
    };

    return Response.json({
      data: { shopifyqlQuery: { tableData: { rows: [row] }, parseErrors: [] } },
    });
  });
  return {
    app: createApp({ getCredentials: async () => credentials, createClient: () => client }),
    queries,
  };
}

test("uses inclusive dates in the Shopify store time zone", () => {
  const midnightUTC = new Date("2026-11-28T00:30:00Z");
  const range = reportingRange(dateSelection({ period: "last_7" }), "America/Los_Angeles", midnightUTC);
  assert.deepEqual(range, {
    from: "2026-11-21", to: "2026-11-27", today: "2026-11-27", grain: "day", period: "last_7",
  });
  assert.throws(() => dateSelection({ from: "2026-02-30", to: "2026-03-01" }), RangeError);
  assert.throws(() => dateSelection({ from: "2025-01-01' ORDER BY orders", to: "2026-01-01" }), RangeError);
  assert.throws(() => dateSelection({ from: "2026-01-03", to: "2026-01-01" }), RangeError);
  const longRange = dateSelection({ from: "2020-01-01", to: "2025-01-01" });
  assert.equal(reportingRange(longRange, "UTC", midnightUTC).grain, "month");
});

test("loads a blank dashboard and restricts cross-origin requests", async () => {
  await runServer(createApp({ getCredentials: async () => null, getSnapshot: async () => null }), async (base) => {
    const response = await fetch(base + "/api/dashboard");
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    const data = await response.json();
    assert.equal(data.connection.state, "unconfigured");
    assert.deepEqual(data.reports, {});
    assert.equal(data.updatedAt, null);
    assert.equal((await fetch(base + "/api/dashboard?period=unknown")).status, 400);
    assert.equal((await fetch(base + "/api/dashboard", { headers: { "Sec-Fetch-Site": "cross-site" } })).status, 403);
    assert.equal((await fetch(base + "/.env.local")).status, 404);
    for (const asset of ["/", "/dashboard.js", "/dashboard.css", "/assets/chart.js", "/assets/body.woff2", "/assets/display.woff2", "/assets/icons.woff2"]) {
      assert.equal((await fetch(base + asset)).status, 200, asset);
    }
  });
});

test("serves saved reports in the dashboard with no app credential setup", async () => {
  const capturedAt = "2025-01-08T21:00:00.000Z";
  const shop = { name: "Isolated test store", domain: fixtureDomain, currency: "CAD", timezone: "America/Los_Angeles" };
  const range = reportingRange(dateSelection({ period: "last_7" }), shop.timezone, new Date(capturedAt));
  const snapshot = {
    capturedAt,
    shop,
    periods: { last_7: { range, reports: { sales: { revenue: 127.04 } }, issues: {} } },
  };
  await runServer(createApp({ getCredentials: async () => null, getSnapshot: async () => snapshot }), async (base) => {
    const response = await fetch(base + "/api/dashboard?period=last_7");
    const data = await response.json();
    assert.equal(data.connection.state, "snapshot");
    assert.equal(data.reports.sales.revenue, 127.04);
    assert.deepEqual(data.range, range);
    assert.equal(data.updatedAt, capturedAt);
    assert.deepEqual(data.availablePeriods, ["last_7"]);
    assert.equal((await fetch(base + "/api/dashboard?" + queryRange)).status, 400);
    assert.equal((await fetch(base + "/.shopify-reports.json")).status, 404);
  });
});

test("returns Shopify aggregates, uses cached reports, and refreshes on demand", async () => {
  const { app, queries } = shopifyFixture();
  await runServer(app, async (base) => {
    const url = base + "/api/dashboard?" + queryRange;
    const response = await fetch(url);
    const data = await response.json();
    assert.equal(data.connection.state, "connected");
    assert.equal(data.connection.shop.currency, "CAD");
    assert.equal(data.reports.sales.revenue, 127.04);
    assert.equal(data.reports.sales.netSales, -5);
    assert.equal(data.reports.traffic.visitors, 17);
    assert.equal(data.reports.traffic.conversion, 0.1);
    assert.equal(data.reports.salesTrend[0].date, "2025-01-02");
    assert.equal(data.reports.countries[0].name, "CA");
    assert.equal(data.reports.sources[0].name, "search");
    assert.equal(data.reports.customers.returningRate, 3 / 7);
    assert.equal(JSON.stringify(data).includes(fixtureToken), false);
    assert.equal(queries.length, 7);
    await (await fetch(url)).json();
    assert.equal(queries.length, 7);
    await (await fetch(url + "&refresh=1")).json();
    assert.equal(queries.length, 14);
  });
});

test("keeps healthy reports visible when Shopify denies a report", async () => {
  const { app } = shopifyFixture({ failCountries: true });
  await runServer(app, async (base) => {
    const response = await fetch(base + "/api/dashboard?" + queryRange);
    const data = await response.json();
    assert.equal(data.connection.state, "limited");
    assert.equal(data.reports.sales.revenue, 127.04);
    assert.equal(data.reports.countries, undefined);
    assert.equal(data.issues.countries.code, "access");
    assert.equal(JSON.stringify(data).includes(fixtureToken), false);
  });
});

test("restricts credential exchange to the configured Shopify domain and reuses its token", async () => {
  assert.throws(() => validateCredentials({ shop: "example.com", token: fixtureToken }));
  const credentials = validateCredentials({
    shop: fixtureDomain, clientId: "fixture-id", clientSecret: "fixture-secret",
  });
  let requests = 0;
  const client = new ShopifyClient(credentials, async (url, request) => {
    requests++;
    assert.equal(url, "https://" + fixtureDomain + "/admin/oauth/access_token");
    assert.equal(request.redirect, "error");
    assert.equal(request.body.get("grant_type"), "client_credentials");
    assert.equal(request.body.get("client_secret"), "fixture-secret");
    return Response.json({ access_token: fixtureToken, expires_in: 86399 });
  });

  assert.deepEqual(await Promise.all([client.accessToken(), client.accessToken()]), [fixtureToken, fixtureToken]);
  assert.equal(await client.accessToken(), fixtureToken);
  assert.equal(requests, 1);
});
