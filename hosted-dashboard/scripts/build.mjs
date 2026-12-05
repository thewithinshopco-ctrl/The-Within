import { copyFile, cp, mkdir, readFile, writeFile } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const file = (path) => new URL(path, root);
const types = {
  "index.html": "text/html; charset=utf-8",
  "dashboard.css": "text/css; charset=utf-8",
  "dashboard.js": "text/javascript; charset=utf-8",
  "pre-launch-signups.html": "text/html; charset=utf-8",
  "signups.css": "text/css; charset=utf-8",
  "signups.js": "text/javascript; charset=utf-8",
  "assets/chart.js": "text/javascript; charset=utf-8",
  "assets/body.woff2": "font/woff2",
  "assets/display.woff2": "font/woff2",
  "assets/icons.woff2": "font/woff2",
};

const assets = Object.fromEntries(await Promise.all(Object.entries(types).map(async ([name, type]) => [
  "/" + name,
  { type, content: (await readFile(file("public/" + name))).toString("base64") },
])));
const workerFiles = ["signup-notification.js", "read-signup-body.js", "website-signups.js", "signups.js", "index.js"];
const source = await Promise.all(workerFiles.map((name) => readFile(file("worker/" + name), "utf8")));
const countries = JSON.parse(await readFile(file("worker/signup-countries.json"), "utf8"));
const manifest = JSON.parse(await readFile(file(".openai/hosting.json"), "utf8"));
if (!manifest.project_id) throw new Error("The hosting manifest is missing its site ID.");

await Promise.all([
  mkdir(file("dist/server/"), { recursive: true }),
  mkdir(file("dist/.openai/"), { recursive: true }),
]);
await Promise.all([
  writeFile(file("dist/server/index.js"), `const assets = ${JSON.stringify(assets)};\n` +
    `const websiteSignupCountries = new Set(${JSON.stringify(countries)});\n` + source.join("\n")),
  copyFile(file(".openai/hosting.json"), file("dist/.openai/hosting.json")),
  cp(file("drizzle/"), file("dist/.openai/drizzle/"), { recursive: true }),
]);
