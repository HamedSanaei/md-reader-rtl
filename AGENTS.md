# Agent Instructions — Md Reader RTL

## Product context
Md Reader RTL is an independent VS Code Markdown viewer focused on Persian, Arabic, and mixed RTL/LTR technical documents. It is derived from the MIT-licensed `HiTLandco/hit-mdviewer` project.

## Repository remotes
- `origin`: `HamedSanaei/md-reader-rtl` (this project)
- `upstream`: `HiTLandco/hit-mdviewer` (original upstream)

Do not change or remove these remotes unless explicitly requested.

## Legal and branding requirements
- Preserve the original MIT `LICENSE` file and its existing copyright notice.
- The upstream license explicitly excludes the HiT logo from the MIT grant. Never reuse the upstream `media/icon.png`, logo, or branded screenshots.
- Use only Md Reader RTL branding and assets created for this project.
- Keep the Vazirmatn SIL Open Font License notice in `media/fonts/OFL.txt` whenever the font is redistributed.
- Do not imply endorsement by HiT Land or the upstream authors.

## Current architecture
- `src/extension.js`: VS Code extension host, custom editor lifecycle, document updates, workspace state, file/link resolution, print flow, webview CSP.
- `src/render.js`: pure Markdown-to-HTML renderer built on markdown-it; block-level RTL/LTR detection and heading IDs.
- `media/viewer.js`: webview toolbar, content updates, copy and link interactions.
- `media/viewer.css`: document and toolbar styling, fonts, theme integration.
- `scripts/build.js`: esbuild bundle and font copy.
- `test/render.test.js`: renderer regression tests.
- `test/integration/`: VS Code integration test harness.

Keep the extension-host and webview responsibilities separate. Prefer testable pure rendering logic in `src/render.js`.

## Security and privacy
- Preserve a restrictive Webview Content Security Policy.
- Do not load Mermaid, KaTeX, fonts, scripts, or styles from public CDNs. Bundle dependencies locally so the viewer works offline.
- Treat Markdown, diagram source, links, and image paths as untrusted input.
- Do not weaken CSP or enable arbitrary remote scripts to make a feature work.
- Avoid introducing unsafe HTML injection. If rendering HTML/SVG, validate and sanitize it using a well-maintained approach compatible with the extension's CSP.
- Never send document contents to external services.

## Engineering workflow
1. Read the relevant source files and existing tests before editing.
2. Implement one GitHub issue at a time; keep PRs focused.
3. Add regression tests for every renderer or direction-detection change.
4. Run `npm run test:render` and `npm run build` for relevant changes.
5. Run the integration suite when extension-host/webview behavior changes and document any environment limitation.
6. Run `npm run package` before release-related changes.
7. Do not claim a task is complete unless its acceptance criteria are met and tests have been run.
8. Keep TypeScript/JavaScript style consistent with the existing CommonJS codebase unless a deliberate migration is separately approved.
9. Update user-facing documentation and changelog when behavior changes.
10. Do not silently change existing keyboard, editor-tab, diff-view, or Edit Source behavior.

## Product priorities
- Correct RTL/LTR behavior is a core feature, not a cosmetic option.
- Mermaid and math rendering must work offline and in the packaged extension.
- Normal fenced code blocks must remain normal code blocks.
- Print/export must preserve fonts, images, diagrams, math, and text direction.
- Keep the viewer fast on large Markdown documents and avoid blocking the VS Code UI.

## Definition of done
A change is done only when:
- Its acceptance criteria are met.
- Relevant automated tests pass.
- Existing behavior has no known regression.
- Security/CSP implications have been reviewed.
- Documentation is updated where needed.
- The implementation works in a packaged VS Code extension, not only in a development preview.
