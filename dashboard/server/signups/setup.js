import { randomUUID } from "node:crypto";
import { link, lstat, rename, rm, writeFile } from "node:fs/promises";
import { confirm, input, password } from "@inquirer/prompts";
import { ensureDataDirectory, inboxSettings, InboxSettingsError, inboxSettingsFile } from "./config.js";
import { checkSignupMailbox, InboxSyncError } from "./mail.js";

async function setup() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new InboxSettingsError("Run npm run setup:signups in an interactive terminal on the dashboard computer.");
  }
  const replace = await lstat(inboxSettingsFile).then(() => true, (error) => {
    if (error.code === "ENOENT") return false;
    throw error;
  });
  if (replace && !await confirm({ message: "Replace the saved signup inbox connection?", default: false })) return;

  const values = {
    host: await input({ message: "IMAP server hostname", required: true }),
    user: await input({ message: "Inbox username or email address", required: true }),
    password: await password({ message: "Inbox app password", mask: "*" }),
    mailbox: await input({ message: "IMAP folder receiving the notifications", default: "INBOX" }),
    from: await input({ message: "From address on a Shopify signup notification", required: true }),
    subject: await input({ message: "Constant subject text in those notifications (omit the changing date)", required: true }),
  };
  const settings = inboxSettings(values);
  await checkSignupMailbox(settings);
  await ensureDataDirectory();
  const temporary = inboxSettingsFile + "." + randomUUID();
  try {
    await writeFile(temporary, JSON.stringify(values, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    if (replace) await rename(temporary, inboxSettingsFile);
    else await link(temporary, inboxSettingsFile);
  } finally {
    await rm(temporary, { force: true });
  }
  console.log("Inbox connected. Pre-launch Signups will sync automatically in the local dashboard.");
}

setup().catch((error) => {
  if (error.name === "ExitPromptError") return;
  console.error(error instanceof InboxSettingsError || error instanceof InboxSyncError
    ? error.message : "The inbox connection could not be saved.");
  process.exitCode = 1;
});
