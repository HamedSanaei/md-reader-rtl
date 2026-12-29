# Localization

Reader text lives in `src/locales/<locale>.json`. English defines the key set. Add a complete catalog with matching interpolation names such as `{name}`. Use the native writing direction and established technical terms. Have a fluent speaker check terminology, dialogs and natural phrasing. Product names, file extensions and format names may retain their spelling.

1. Add the BCP 47 identifier, native name and direction to `src/i18n.js`. For a script-specific language, use its script subtag so an unsupported script can fall back to English.
2. Add the same identifier and native label to the `mdReaderRtl.language` contribution in `package.json`.
3. Populate `package.nls.<lowercase-locale>.json` with the same keys as `package.nls.json`, using values from the new catalog. VS Code reads these strings for commands and Settings. The build generates extension-host notification bundles from the same catalogs. The shared reader's language override applies immediately. Native labels follow the active VS Code display language.
4. Run `npm test`, `npm run test:webview`, and the two packaged suites. Check the toolbar, sidebar, settings, keyboard focus, and menus at narrow widths. Try an English document with RTL controls and an RTL document with English controls.

On desktop, Automatic uses the first preferred Windows language. VS Code uses its display language. Unrecognized language tags fall back to English. Keep catalogs, metadata and tests in the repository for reproducible offline builds.
