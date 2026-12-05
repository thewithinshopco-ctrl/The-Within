const headers = {
  "Cache-Control": "private, no-store",
  "Content-Security-Policy": "default-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

const resourceHeaders = { ...headers, "Cross-Origin-Resource-Policy": "same-origin" };

function json(data, status = 200) {
  return Response.json(data, { status, headers: resourceHeaders });
}

function decodeBytes(base64) {
  return Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
}

async function readReports(env) {
  const config = env.SHOPIFY_REPORTS_GZIP;
  if (!config) throw new Error("The Shopify snapshot is unavailable.");

  const compressed = new Response(decodeBytes(config)).body;
  const snapshot = await new Response(compressed.pipeThrough(new DecompressionStream("gzip"))).json();
  if (!snapshot.shop || !snapshot.periods?.last_30 || !Number.isFinite(Date.parse(snapshot.capturedAt))) {
    throw new Error("The Shopify snapshot is incomplete.");
  }
  return snapshot;
}

async function dashboard(request, url, env) {
  if (!request.headers.get("oai-authenticated-user-id")) {
    return json({ error: "Sign in with ChatGPT to view your Shopify reports." }, 401);
  }

  const snapshot = await readReports(env);
  const period = url.searchParams.get("period") ?? "last_30";
  if (url.searchParams.has("from") || url.searchParams.has("to") || !Object.hasOwn(snapshot.periods, period)) {
    return json({ error: "Choose a date range included in the Shopify snapshot." }, 400);
  }

  const { range, reports, issues } = snapshot.periods[period];
  return json({
    connection: {
      state: "snapshot",
      shop: snapshot.shop,
      message: Object.keys(issues).length ? "This snapshot includes the reports Shopify returned." : null,
    },
    range,
    reports,
    issues,
    updatedAt: snapshot.capturedAt,
    availablePeriods: Object.keys(snapshot.periods),
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/signups" || url.pathname.startsWith("/api/signups/")) {
      return hostedSignups(request, url, env);
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      return json({ error: "Method unavailable." }, 405);
    }

    try {
      if (url.pathname === "/api/dashboard") return await dashboard(request, url, env);
      if (url.pathname === "/api/health") {
        await readReports(env);
        return json({ status: "ok" });
      }
    } catch {
      return json({ error: "Saved Shopify reports are temporarily unavailable." }, 503);
    }

    const pathname = url.pathname === "/" ? "/index.html"
      : url.pathname === "/pre-launch-signups" || url.pathname === "/pre-launch-signups/"
        ? "/pre-launch-signups.html" : url.pathname;
    if (!Object.hasOwn(assets, pathname)) return new Response("Page unavailable.", { status: 404, headers });
    const asset = assets[pathname];
    const assetHeaders = asset.type.startsWith("text/html") ? headers : resourceHeaders;
    return new Response(request.method === "HEAD" ? null : decodeBytes(asset.content), {
      headers: { ...assetHeaders, "Content-Type": asset.type },
    });
  },
};
