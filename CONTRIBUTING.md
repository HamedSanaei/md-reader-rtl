# Contributing

Use Node.js 24 or newer. Read [AGENTS.md](AGENTS.md) and the relevant GitHub issue before making changes.

| Command | Coverage |
| --- | --- |
| `npm ci` | Install locked dependencies |
| `npm test` | Renderer, resource policy, settings, and outline/search unit tests |
| `npm run build` | Build the extension host and local webview assets |
| `npx playwright install chromium` | Install the browser for webview tests |
| `npm run test:webview` | Chromium rendering, SVG export, navigation, print, and axe checks |
| `npm run test:integration` | Desktop VS Code extension test with a temporary profile |
| `npm run package` | Build `release/md-reader-rtl-hs.vsix` |
| `npm run test:vsix` | Verify identity, licenses, and offline assets inside the VSIX |
| `npm run test:integration -- --packaged` | Install and test the VSIX in the temporary profile |
| `node --expose-gc scripts/benchmark.js` | Run the large-document renderer benchmark |

Set `BROWSER_EXECUTABLE` to use a local Chromium or Chrome for webview tests. Set `MD_READER_VSCODE` to use a local VS Code executable. On Linux, run the integration command under `xvfb-run -a` if there is no display. The editor harness can download VS Code when a local path is unavailable. Set `MD_READER_VSCODE_VERSION` to test a particular version. To recapture the README screenshots on an installed extension, set `MD_READER_CAPTURE=1` for the packaged integration run.

Link related issues in pull requests. Include tests for changed behavior, screenshots for visible changes, and an explanation of any changes to CSP or untrusted input handling. Preserve the MIT and SIL OFL notices and the editor's existing tab and diff behavior.
