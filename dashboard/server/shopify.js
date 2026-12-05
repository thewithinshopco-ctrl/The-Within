import { setTimeout as delay } from "node:timers/promises";

export const API_VERSION = "2026-10";

export const SHOP_CONTEXT = [
  "query ShopContext {",
  "  shop { name myshopifyDomain currencyCode ianaTimezone }",
  "}",
].join("\n");

export const ANALYTICS_REPORT = [
  "query AnalyticsReport($query: String!) {",
  "  shopifyqlQuery(query: $query) {",
  "    tableData { columns { name dataType } rows }",
  "    parseErrors",
  "  }",
  "}",
].join("\n");

export const ACCESS_MESSAGE =
  "Check that the installed app has the read_reports scope and Shopify’s required protected customer data access.";

export class ShopifyError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function classifyErrors(errors) {
  const details = errors.map((error) => (error.extensions?.code ?? "") + " " + (error.message ?? "")).join(" ");
  if (/THROTTLED|throttled/i.test(details)) {
    return new ShopifyError("throttled", "Shopify is limiting requests. Try refreshing in a moment.");
  }
  if (/ACCESS_DENIED|FORBIDDEN|denied|permission|protected customer/i.test(details)) {
    return new ShopifyError("access", ACCESS_MESSAGE);
  }
  return new ShopifyError("api", "Shopify could not return this report. Try refreshing.");
}

export class ShopifyClient {
  constructor(credentials, fetcher = fetch) {
    this.credentials = credentials;
    this.fetcher = fetcher;
    this.origin = "https://" + credentials.shop;
  }

  async request(path, headers, body) {
    try {
      return await this.fetcher(this.origin + path, {
        method: "POST",
        headers: { Accept: "application/json", ...headers },
        body,
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new ShopifyError("network", "Could not reach Shopify. Check your internet connection and try again.");
    }
  }

  async exchangeToken() {
    const response = await this.request(
      "/admin/oauth/access_token",
      { "Content-Type": "application/x-www-form-urlencoded" },
      new URLSearchParams({
        grant_type: "client_credentials",
        client_id: this.credentials.clientId,
        client_secret: this.credentials.clientSecret,
      }),
    );
    if (response.status === 429) {
      throw new ShopifyError("throttled", "Shopify is limiting requests. Try refreshing in a moment.");
    }
    if (response.status >= 500) throw new ShopifyError("network", "Shopify is temporarily unavailable.");
    if (!response.ok) {
      throw new ShopifyError(
        "authentication",
        "Shopify declined the app credentials. Check that the app is installed and belongs to the store’s Shopify organization.",
      );
    }
    const data = await this.json(response);
    if (typeof data.access_token !== "string" || !Number.isFinite(data.expires_in)) {
      throw new ShopifyError("api", "Shopify returned an unexpected access token response.");
    }
    this.token = { value: data.access_token, expiresAt: Date.now() + data.expires_in * 1000 };
    return this.token.value;
  }

  async accessToken() {
    if (this.credentials.token) return this.credentials.token;
    if (this.token?.expiresAt > Date.now() + 60_000) return this.token.value;
    this.tokenRequest ??= this.exchangeToken().finally(() => { this.tokenRequest = null; });
    return this.tokenRequest;
  }

  async json(response) {
    try {
      return await response.json();
    } catch {
      throw new ShopifyError("api", "Shopify returned an unexpected response. Try refreshing.");
    }
  }

  async graphql(query, variables = {}) {
    let refreshedToken = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      const token = await this.accessToken();
      const response = await this.request(
        "/admin/api/" + API_VERSION + "/graphql.json",
        { "Content-Type": "application/json", "X-Shopify-Access-Token": token },
        JSON.stringify({ query, variables }),
      );

      if (response.status === 401 && !this.credentials.token && !refreshedToken && attempt < 2) {
        if (this.token?.value === token) this.token = null;
        refreshedToken = true;
        continue;
      }
      if (response.status === 401) {
        throw new ShopifyError("authentication", "Shopify declined the access token. Check the installed app’s credentials.");
      }
      if (response.status === 403) throw new ShopifyError("access", ACCESS_MESSAGE);
      if (response.status === 429 && attempt < 2) {
        const retryAfter = Number(response.headers.get("retry-after")) * 1000;
        await delay(Math.min(4_000, retryAfter || 700 * (attempt + 1)));
        continue;
      }
      if (response.status === 429) {
        throw new ShopifyError("throttled", "Shopify is limiting requests. Try refreshing in a moment.");
      }
      if (!response.ok) throw new ShopifyError("api", "Shopify is temporarily unavailable. Try refreshing.");

      const result = await this.json(response);
      if (result.errors?.length) {
        const error = classifyErrors(result.errors);
        if (error.code === "throttled" && attempt < 2) {
          await delay(700 * (attempt + 1));
          continue;
        }
        throw error;
      }
      if (result.data) return result.data;
      throw new ShopifyError("api", "Shopify returned no report data.");
    }
  }

  async getShop() {
    const { shop } = await this.graphql(SHOP_CONTEXT);
    if (!shop?.name || !shop.currencyCode || !shop.ianaTimezone) {
      throw new ShopifyError("api", "Shopify did not return the store’s reporting settings.");
    }
    return {
      name: shop.name,
      domain: shop.myshopifyDomain || this.credentials.shop,
      currency: shop.currencyCode,
      timezone: shop.ianaTimezone,
    };
  }

  async report(query) {
    const { shopifyqlQuery: report } = await this.graphql(ANALYTICS_REPORT, { query });
    if (report?.parseErrors?.length) {
      const error = classifyErrors(report.parseErrors.map((message) => ({ message })));
      if (error.code === "access") throw error;
      throw new ShopifyError("report", "Shopify could not run this report for the selected dates.");
    }
    let rows = report?.tableData?.rows;
    if (typeof rows === "string") {
      try { rows = JSON.parse(rows); } catch { rows = null; }
    }
    if (!Array.isArray(rows)) {
      throw new ShopifyError("report", "Shopify did not return a table for this report.");
    }
    return rows;
  }
}
