# The Within Analytics

The dashboard shows sales, orders, visitors, conversion, countries, traffic sources, and customer reports. Open the running dashboard in its browser tab. Available Shopify reports load automatically.

Saved reports display their capture time and offer the date ranges included in the snapshot. When the server has valid credentials for the installed app, the dashboard fetches live reports and also supports custom dates.

## Server operation

Install Node.js 22 or later. On the computer where you want to view the dashboard, open a terminal in the project folder containing `package.json` and run these commands.

```sh
npm ci
npm start
```

The server listens on the loopback interface. The address works in a browser on the same computer as the server. [http://localhost:3000](http://localhost:3000)

If the browser says the connection was refused, check the terminal for a startup error. The server also answers at the direct loopback address. [http://127.0.0.1:3000](http://127.0.0.1:3000)

Run `npm test` to verify reporting, signup ingestion, SQLite storage, and the local APIs with isolated test data.

## Pre-launch Signups

Open **Pre-launch Signups** from the analytics sidebar. The page shows saved submissions, totals, and a country distribution. Search, country, and date filters apply to the table, chart, and CSV export. Total signups and unique countries cover all saved submissions.

Shopify sends contact submissions to the **Sender email** configured in **Settings → Notifications**. Connect the inbox that receives those messages using `npm run setup:signups` on the local dashboard computer. Enter its IMAP hostname, username, app password, and folder. Use the **From** address and a constant portion of the subject from an actual signup notification. The command verifies the read-only connection and saves its masked credential in the private, git-ignored `.data` directory. [Shopify contact notifications](https://help.shopify.com/en/manual/online-store/themes/customizing-themes/common-customizations/add-contact-page#view-contact-form-submissions)

For an OAuth-only inbox, configure the `SIGNUPS_IMAP_*`, `SIGNUPS_MAIL_*`, and `SIGNUPS_OAUTH_*` settings in `.env.example` through your local environment. The app exchanges the authorized refresh token for an IMAP access token over HTTPS and reads the inbox over TLS.

The importer looks for the verified **Signup request** value **Launch newsletter** and reads the form’s **Country** and **Comments** fields. Submission times come from the Shopify notification date, with the inbox receipt date as a fallback. The table uses your browser’s time zone and CSV uses UTC.

Sync runs on startup and every five minutes while the local server is running. **Sync now** starts an immediate check. The first sync imports matching notifications still in the configured folder, and subsequent checks resume using the inbox’s message identifiers. Repeated delivery of the same submission is deduplicated. A separate submission from the same email remains a separate row.

The database is `.data/pre-launch-signups.sqlite`. The server stores parsed submissions and sync cursors there. Saved rows stay available during an inbox interruption.

## Configure live reports on the server

With the dashboard running, open a second terminal in the project folder and run `npm run setup`. Use your permanent `your-store.myshopify.com` domain and one of the following credential types.

- **App created in Shopify admin.** Use its Admin API access token.
- **Dev Dashboard app.** Use its client ID and client secret. Shopify’s client credentials grant requires the installed app and store to belong to the same Shopify organization. The dashboard refreshes the short-lived access token in memory. [Shopify client credentials documentation](https://shopify.dev/docs/apps/build/authentication-authorization/client-credentials-grant)

The setup command masks the secret, tests the connection, and writes `.env.local` with owner-only permissions on Unix-like systems. Git ignores the file. Run setup again to change credentials, then refresh the dashboard. The dashboard also accepts the environment variables listed in `.env.example`. Process environment variables take precedence over `.env.local` and `.env`.

ShopifyQL reports require `read_reports` and Shopify’s required Level 2 protected customer data access. Grant report access to the existing app in Shopify and approve the updated installation if prompted. The dashboard requests aggregate metrics and keeps the credentials on the server. [ShopifyQL Admin API requirements](https://shopify.dev/docs/api/admin-graphql/2026-10/queries/shopifyqlQuery)

## How the reports work

- Dates are inclusive and use the connected store’s time zone. Trend charts use wider time intervals for longer ranges.
- Revenue uses Shopify’s total sales metric in the store currency. Gross sales, net sales, average order value, and net items sold are separate Shopify metrics. [Shopify sales definitions](https://shopify.dev/docs/api/shopifyql/2026-10/schemas/sales_revenue/sales)
- Traffic charts and breakdowns cover human Online Store sessions. Conversion rate is the Shopify share of sessions that resulted in a sale. The country and source tables show the top 10 groups by sessions. [Shopify sessions definitions](https://shopify.dev/docs/api/shopifyql/2026-10/schemas/sessions_and_behavior/sessions)
- Customer totals come from the sales report for the entire selected range. Chart points report the customer counts for each time bucket.
- An em dash marks an unavailable metric. The refresh button fetches the selected date range again. Closing the terminal stops the dashboard.
