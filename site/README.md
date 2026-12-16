# Form Lab · Visforms Base

[Visforms Base 6.2.4](https://vi-solutions.de/en/joomla-extension-downloads/joomla-form-extension-visforms/visforms-base-6) runs in Joomla 6 with PHP 8.4. This independent example uses the free form fields and the [native deployment recipe](deploys/visforms.json). The branding comes from [playground.json](playground.json), the Visforms package icon and Joomla’s animated loading image.

## Try the form

1. A fresh session opens the **Visforms dashboard**. Open **Forms** to inspect **Workshop signup** and its fields.
2. Choose **Site**. Enter a fictitious name and an address such as `ada@example.test`. Choose **Register**.
3. Look for **Thank you! Your sample registration is complete.** The form disables email and submission storage.
4. Choose **Admin** to edit the form. To discard local changes, select the reset arrow beside **Admin** and confirm **Reset and launch**.

![Visforms dashboard](screenshots/admin.png)

![Workshop form with fictitious details](screenshots/filled.png)

![Success message after submission](screenshots/success.png)

## How this example works

The recipe installs the official free ZIP and checks its SHA-256. The first record overlay creates the form. The three dependent overlays use its saved ID to attach the name, email and submit fields. The public home menu points to the first form in a fresh installation. The separate `initialPath` opens the Visforms control panel.

To reuse this example, [fork Playground](https://github.com/joomengine/playground/fork) and copy this `site/` folder to the root of `main`. Change the title, footer link, colours and logo. Keep the upstream README and workflow unchanged. [Read the fork guide](https://github.com/joomengine/playground/blob/main/docs/fork-playground.md).

## Publish this fork

1. Keep the changes on `main` inside `site/`. Leave the root README and upstream workflows unchanged.
2. Set **Settings → Pages → Source** to **GitHub Actions**. Set the custom domain and wait for **Enforce HTTPS**. Keep Actions disabled until the domain is ready.
3. Use the organisation variable `PLAYGROUND_FORK_PAGES=true`. Check that the [published engine](https://playground.joomengine.org/src/site-features.mjs) includes the `immediate` and `toolbarReset` settings from [Playground #36](https://github.com/joomengine/playground/pull/36).
4. Enable **Publish fork playground**. Choose **Run workflow** on `main` for the first deployment. Open the URL under **Settings → Pages** after both jobs pass.

The four-hour check picks up a newly published Playground engine. The demo's installer versions stay pinned. To update an extension, verify the latest stable Joomla 6 package, replace the URL and SHA-256 together, and test the administrator and public pages with the compatibility plugin off. Existing local data stays in the browser until you confirm a reset.

[How to customise the site folder](https://github.com/joomengine/playground/blob/main/docs/fork-playground.md)

## Style the registration page

The optional second ZIP is a Joomla file extension. It puts [user.css](installer/user.css) in the fresh site's Cassiopeia CSS folder. The form, fields and confirmation come from the [deployment recipe](deploys/visforms.json). To keep the stock template, omit this second ZIP. No PHP is needed for this example. To change the design, edit the CSS, run `bash site/installer/build.sh` and use the printed checksum in the recipe.
