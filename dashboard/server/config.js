import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

export const projectRoot = fileURLToPath(new URL("../", import.meta.url));
export const localEnvFile = new URL("../.env.local", import.meta.url);

const keys = {
  shop: "SHOPIFY_SHOP_DOMAIN",
  token: "SHOPIFY_ADMIN_ACCESS_TOKEN",
  clientId: "SHOPIFY_CLIENT_ID",
  clientSecret: "SHOPIFY_CLIENT_SECRET",
};

export function validateCredentials(values) {
  const shop = (values.shop || "").trim().toLowerCase();
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.myshopify\.com$/.test(shop)) {
    throw new Error("Enter the store’s permanent domain, such as your-store.myshopify.com.");
  }

  const token = (values.token || "").trim();
  const clientId = (values.clientId || "").trim();
  const clientSecret = (values.clientSecret || "").trim();
  const valid = (value) => /^[A-Za-z0-9_-]+$/.test(value);

  if (token) {
    if (!valid(token)) throw new Error("Check the Admin API access token for extra characters.");
    return { shop, token };
  }
  if (!valid(clientId) || !valid(clientSecret)) {
    throw new Error("Enter an Admin API access token or both the client ID and client secret.");
  }
  return { shop, clientId, clientSecret };
}

async function readEnvFile(file) {
  try {
    return parseEnv(await readFile(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw new Error("Check that the local Shopify settings file is readable.");
  }
}

export async function readCredentials() {
  const [base, local] = await Promise.all([
    readEnvFile(new URL("../.env", import.meta.url)),
    readEnvFile(localEnvFile),
  ]);
  const values = Object.fromEntries(
    Object.entries(keys).map(([field, key]) => [field, process.env[key] ?? local[key] ?? base[key] ?? ""]),
  );
  if (!Object.values(values).some((value) => value.trim())) return null;
  return validateCredentials(values);
}

export function credentialsAsEnv(credentials) {
  return Object.entries(keys)
    .map(([field, key]) => key + "=" + (credentials[field] ?? ""))
    .join("\n") + "\n";
}
