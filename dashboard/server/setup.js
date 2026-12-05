import { randomUUID } from "node:crypto";
import { link, lstat, rename, unlink, writeFile } from "node:fs/promises";
import { confirm, input, password, select } from "@inquirer/prompts";
import { credentialsAsEnv, localEnvFile, validateCredentials } from "./config.js";
import { ShopifyClient, ShopifyError } from "./shopify.js";

async function fileExists(file) {
  try {
    await lstat(file);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

async function saveSettings(credentials, replace) {
  const temporary = new URL(".env.local." + randomUUID(), localEnvFile);
  await writeFile(temporary, credentialsAsEnv(credentials), { mode: 0o600, flag: "wx" });
  try {
    if (replace) await rename(temporary, localEnvFile);
    else await link(temporary, localEnvFile);
  } finally {
    await unlink(temporary).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
  }
}

async function setup() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error("Run npm run setup in an interactive terminal on the computer that will run the dashboard.");
  }
  const replace = await fileExists(localEnvFile);
  if (replace && !await confirm({ message: "Replace the dashboard’s existing local credentials?", default: false })) {
    return;
  }

  const shop = await input({
    message: "Permanent Shopify domain (your-store.myshopify.com)",
    required: true,
  });
  const method = await select({
    message: "Which credentials does your installed custom app have?",
    choices: [
      { name: "Admin API access token", value: "token" },
      { name: "Dev Dashboard client ID and secret", value: "client" },
    ],
  });
  const values = method === "token"
    ? { shop, token: await password({ message: "Admin API access token", mask: "*" }) }
    : {
      shop,
      clientId: await input({ message: "Client ID", required: true }),
      clientSecret: await password({ message: "Client secret", mask: "*" }),
    };
  const credentials = validateCredentials(values);
  const client = new ShopifyClient(credentials);
  const store = await client.getShop();

  let reportIssue;
  try {
    await client.report("FROM sales SHOW total_sales SINCE -1d");
  } catch (error) {
    reportIssue = error instanceof ShopifyError ? error.message : "The reporting check failed.";
  }
  await saveSettings(credentials, replace);

  console.log("Saved local credentials for " + store.name + " (" + store.domain + ").");
  if (reportIssue) console.log(reportIssue);
  console.log("Open http://localhost:3000 after running npm start, or refresh the open dashboard.");
}

setup().catch((error) => {
  if (error.name === "ExitPromptError") return;
  const message = error.code === "EEXIST"
    ? "The settings file already exists. Run setup again to review it."
    : error.message;
  console.error(message);
  process.exitCode = 1;
});
