# Implementation Tasks

GitHub Issues are the source of truth. Each issue includes scope, acceptance criteria, and validation guidance so a coding agent can implement it independently.

## M0 — Foundation
- [#1 Finalize independent branding and publisher metadata](https://github.com/HamedSanaei/md-reader-rtl/issues/1)

## M1 — Core rendering
- [#2 Render Mermaid diagrams offline](https://github.com/HamedSanaei/md-reader-rtl/issues/2)
- [#3 Add inline and display math with KaTeX](https://github.com/HamedSanaei/md-reader-rtl/issues/3)
- [#4 Improve mixed-direction text and punctuation](https://github.com/HamedSanaei/md-reader-rtl/issues/4)
- [#5 Improve RTL tables and responsive wide-table layout](https://github.com/HamedSanaei/md-reader-rtl/issues/5)

- [#14 Support extended Markdown features and document compatibility](https://github.com/HamedSanaei/md-reader-rtl/issues/14)

## M2 — Document UX
- [#6 Improve local images, relative links, and heading anchors](https://github.com/HamedSanaei/md-reader-rtl/issues/6)
- [#7 Add document outline, table of contents, and in-document search](https://github.com/HamedSanaei/md-reader-rtl/issues/7)

## M3 — Appearance and export
- [#8 Add polished Light/Dark themes and accessibility](https://github.com/HamedSanaei/md-reader-rtl/issues/8)
- [#9 Add configurable Persian/Arabic fonts and layout controls](https://github.com/HamedSanaei/md-reader-rtl/issues/9)
- [#10 Improve print and add a reliable PDF export workflow](https://github.com/HamedSanaei/md-reader-rtl/issues/10)

## M4 — Quality and release
- [#11 Harden raw HTML, SVG, links, and webview content rendering](https://github.com/HamedSanaei/md-reader-rtl/issues/11)
- [#12 Expand integration, regression, and large-document performance tests](https://github.com/HamedSanaei/md-reader-rtl/issues/12)
- [#13 Add CI and publishing workflow for Visual Studio Marketplace and Open VSX](https://github.com/HamedSanaei/md-reader-rtl/issues/13)

## Suggested implementation order

1. Complete #1 and establish a clean, installable independent extension.
2. Implement #11's security review early enough to guide Mermaid and math rendering.
3. Implement #2 and #3 as the main technical-rendering features.
4. Address #4, #5 and #14 before expanding to large documents.
5. Implement #6 and #7 for navigation and assets.
6. Polish #8, #9, and #10.
7. Finish #12 and #13 before public release.

## Agent handoff

For each task:
- Give the agent the issue URL and the repository's `AGENTS.md`.
- Ask it to work only on that issue and create a focused branch/PR.
- Require tests and a concise implementation report.
- Review the diff and test results before merging or closing the issue.
