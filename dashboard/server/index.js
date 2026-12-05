import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { projectRoot, readCredentials } from "./config.js";
import { dateSelection, reportingRange } from "./dates.js";
import { loadReports } from "./reports.js";
import { ShopifyClient, ShopifyError } from "./shopify.js";
import { registerSignupRoutes } from "./signups/routes.js";
import { createSignupService } from "./signups/service.js";

const publicDir = join(projectRoot, "public");
const dependencyDir = join(projectRoot, "node_modules");
const snapshotFile = new URL("../.shopify-reports.json", import.meta.url);
const CACHE_MS = 60_000;
const FILES = {
  "/assets/chart.js": "chart.js/dist/chart.umd.min.js",
  "/assets/body.woff2": "@fontsource-variable/dm-sans/files/dm-sans-latin-wght-normal.woff2",
  "/assets/display.woff2": "@fontsource/instrument-serif/files/instrument-serif-latin-400-normal.woff2",
  "/assets/icons.woff2": "material-symbols/material-symbols-outlined.woff2",
};

function connectionFailure(state, message, selection) {
  return {
    connection: { state, message },
    range: reportingRange(selection),
    reports: {},
    issues: {},
    updatedAt: null,
  };
}

async function readSnapshot() {
  try {
    return JSON.parse(await readFile(snapshotFile, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw new ShopifyError("snapshot", "The saved Shopify reports are temporarily unavailable.");
  }
}

function savedDashboard(snapshot, selection) {
  const entry = snapshot.periods[selection.period];
  if (!entry) throw new RangeError("This date range is unavailable in the saved Shopify reports.");

  return {
    connection: {
      state: "snapshot",
      shop: snapshot.shop,
      message: Object.keys(entry.issues).length ? "This snapshot includes the reports Shopify returned." : null,
    },
    range: entry.range,
    reports: entry.reports,
    issues: entry.issues,
    updatedAt: snapshot.capturedAt,
    availablePeriods: Object.keys(snapshot.periods),
  };
}

function cachedReports(session, range, refresh) {
  const key = [range.from, range.to, range.grain].join("/");
  const existing = session.cache.get(key);
  if (existing?.pending || (!refresh && existing?.expires > Date.now())) return existing.promise;

  if (session.cache.size >= 16 && !existing) {
    const expired = [...session.cache].find(([, entry]) => !entry.pending);
    if (expired) session.cache.delete(expired[0]);
  }
  const entry = { pending: true, expires: 0 };
  entry.promise = loadReports(session.client, range).then((result) => {
    if (!Object.keys(result.issues).length) entry.expires = Date.now() + CACHE_MS;
    return result;
  }).finally(() => { entry.pending = false; });
  session.cache.set(key, entry);
  return entry.promise;
}

export function createApp({
  getCredentials = readCredentials,
  getSnapshot = readSnapshot,
  createClient = (credentials) => new ShopifyClient(credentials),
  signups = createSignupService(),
} = {}) {
  const app = express();
  let session;
  app.disable("x-powered-by");

  app.use((req, res, next) => {
    const port = req.socket.localPort;
    const host = req.get("host");
    if (!["localhost:" + port, "127.0.0.1:" + port].includes(host)) {
      return res.status(403).send("Open the dashboard from localhost.");
    }
    res.set({
      "Content-Security-Policy": "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    });
    next();
  });

  app.get("/api/health", (_req, res) => {
    res.set("Cache-Control", "no-store").json({ status: "ok" });
  });

  registerSignupRoutes(app, signups);
  app.get("/pre-launch-signups", (_req, res) => {
    res.sendFile(join(publicDir, "pre-launch-signups.html"));
  });

  app.get("/api/dashboard", async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (["cross-site", "same-site"].includes(req.get("sec-fetch-site"))) {
      return res.status(403).json({ error: "Use the dashboard from its own browser tab." });
    }

    const selection = dateSelection(req.query);
    let credentials;
    try {
      credentials = await getCredentials();
    } catch (error) {
      session = null;
      return res.json(connectionFailure("error", error.message, selection));
    }
    if (!credentials) {
      session = null;
      let snapshot;
      try {
        snapshot = await getSnapshot();
      } catch (error) {
        const message = error instanceof ShopifyError ? error.message : "The saved Shopify reports could not be loaded.";
        return res.json(connectionFailure("error", message, selection));
      }
      if (snapshot) return res.json(savedDashboard(snapshot, selection));
      return res.json(connectionFailure("unconfigured", "Reports will appear here when the Shopify connection is available.", selection));
    }

    const fingerprint = createHash("sha256").update(JSON.stringify(credentials)).digest("hex");
    if (session?.fingerprint !== fingerprint) {
      session = { fingerprint, client: createClient(credentials), cache: new Map() };
    }
    const current = session;
    let shop;
    try {
      shop = await current.client.getShop();
    } catch (error) {
      const message = error instanceof ShopifyError ? error.message : "Could not check the Shopify connection.";
      return res.json(connectionFailure("error", message, selection));
    }
    const range = reportingRange(selection, shop.timezone);
    const result = await cachedReports(current, range, req.query.refresh === "1");
    const errors = Object.values(result.issues);
    const message = errors.find((error) => error.code === "access")?.message
      ?? (errors.length ? errors[0].message : null);
    res.json({
      connection: { state: errors.length ? "limited" : "connected", shop, message },
      range,
      ...result,
    });
  });

  for (const [url, file] of Object.entries(FILES)) {
    app.get(url, (_req, res) => res.sendFile(join(dependencyDir, file)));
  }
  app.use(express.static(publicDir));

  app.use((error, _req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof RangeError) return res.status(400).json({ error: error.message });
    const status = error.status === 404 ? 404 : 500;
    res.status(status).json({ error: status === 404 ? "File not found." : "The dashboard could not load. Try refreshing." });
  });

  return app;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error("PORT must be an integer from 1 to 65535.");
    process.exitCode = 1;
  } else {
    const signups = createSignupService();
    const server = createApp({ signups }).listen(port, "127.0.0.1", () => {
      signups.start();
      console.log("The Within analytics · http://localhost:" + port);
    });
    server.on("close", () => { void signups.stop(); });
    server.on("error", (error) => {
      console.error(error.code === "EADDRINUSE" ? "Port " + port + " is already in use." : "Could not start the local dashboard.");
      process.exitCode = 1;
    });
  }
}
