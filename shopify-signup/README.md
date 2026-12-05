# Shopify theme setup

This repository contains the Shopify password-page signup form. Visitors enter an email address, select a country, and can leave comments blank.

To apply the form to an existing Shopify theme, copy `snippets/password-feedback.liquid` and `assets/password-feedback.css` into the theme’s `snippets/` and `assets/` directories. Merge the `password_feedback` labels from `password-feedback.en.json` into `locales/en.default.json`.

Load the stylesheet and render the snippet in the password page section. Remove the legacy email-only block and its entry in the password template’s block order so visitors use a single signup form.

<!-- {% raw %} -->

```liquid
{{ 'password-feedback.css' | asset_url | stylesheet_tag }}
{% render 'password-feedback' %}
```

<!-- {% endraw %} -->
