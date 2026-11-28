# Pulpo Search browser extension

Pulpo Search adds a toolbar search box and, on supported browsers, a `p` address-bar shortcut. Type `p`, press Space or Tab, then enter a query such as `!w octopus`. The popup and address-bar shortcut also accept ordinary search terms.

The extension bundles the Search app’s bang parser and built-in shortcuts. A named bang targets its destination with zero Pulpo Search round trips. For regular address-bar searches, a browser rule routes bang queries from the configured instance through the packaged resolver. Unknown and standalone bangs continue to Pulpo Search. Native search suggestions, where available, use the instance’s OpenSearch endpoint.

## Build and install

From the Pulpo repository root, run `npm ci`. Then run these commands from `apps/search-extension`:

```sh
npm --prefix tooling test
npm --prefix tooling run typecheck
npm --prefix tooling run build
```

The npm package lives in `tooling/` so the extension can be packaged separately from the monorepo workspace lockfile. The build embeds the parser, validation, and icon from the Pulpo repository. Each output directory is a standalone extension.

- **Chrome, Edge, or Brave**. Open the browser’s extensions page, enable Developer mode, and choose **Load unpacked** for `dist/chrome`. If the browser asks, approve Pulpo Search as your default search engine.
- **Firefox 140 or later**. Open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on**, and select `dist/firefox/manifest.json`. Approve the search engine prompt if you want Pulpo Search as your default. This temporary install lasts until Firefox restarts.
- **Safari 26 or later**. Run `xcrun safari-web-extension-packager dist/safari` from this directory. On Xcode versions that use the earlier command name, run `xcrun safari-web-extension-converter dist/safari`. Build and run the generated project in Xcode, enable the extension in Safari Settings, and grant access to the Search site. Safari users can search from the toolbar popup and follow bang search URLs on the configured instance. [Apple’s Safari packaging guide](https://developer.apple.com/documentation/safariservices/packaging-a-web-extension-for-safari)

## Search instance and account preferences

Open **Search instance** in the popup or extension options to enter a self-hosted HTTPS origin. Local development also supports `http://localhost:5175`, `http://127.0.0.1:5175`, and IPv6 loopback. Approve access to the selected host. The extension watches only top-level GET navigations to `/search?q=…` on that exact origin. The redirect page is web-accessible so links from other sites can reach it. It handles only the configured instance and ignores requests inside frames.

The browser’s manifest-defined search engine always points to `https://search.pulpo.baby`. To use a custom instance for regular address-bar searches, copy the URL shown under **Search instance** into the browser’s custom search engine settings. The popup and `p` keyword use the selected origin immediately.

Sign in on the configured Search instance and open the popup or select **Sync now** to refresh account bangs and the light, dark, or system appearance. The extension keeps a local copy for offline use and mirrors preferences into browser sync storage when available. Search queries and result data are excluded from sync storage. Safari stores the preferences on the current device.
