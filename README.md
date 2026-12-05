# The Within Analytics Dashboard

Track Shopify sales, orders, visitors, conversion, traffic sources, countries, customers, and pre-launch signups.

- The private dashboard source lives in `hosted-dashboard/`. It displays saved Shopify reports and synchronized signups in the browser. [Hosted dashboard source](hosted-dashboard/)
- The standalone dashboard lives in `dashboard/`. It includes live Shopify API reporting, authorized inbox synchronization, and SQLite storage. [Project setup and tests](dashboard/README.md)

Shopify credentials, inbox credentials, saved reports, and signup records belong in the dashboard’s runtime environment and storage.

To build and test the hosted source locally, copy `hosted-dashboard/.openai/hosting.example.json` to `hosted-dashboard/.openai/hosting.json`, then run `npm run build` and `npm test` from `hosted-dashboard/`. A hosted deployment uses its own project ID and runtime configuration.

The Shopify password-page theme files are also available in this repository. [Shopify theme setup guide](shopify-signup/README.md)
