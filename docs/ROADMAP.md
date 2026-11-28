# Roadmap

The GitHub Issues are the source of truth for implementation work. This roadmap groups them into agent-friendly milestones.

## Milestone 0 — Independent project foundation
- [x] Clone the MIT-licensed upstream project.
- [x] Keep the upstream remote.
- [x] Create an independent repository and local project identity.
- [ ] Complete branding and legal review.
- [ ] Verify baseline tests and package build.
- [ ] Add CI for tests and packaging.

## Milestone 1 — Core technical rendering
- [ ] Mermaid diagram rendering, including live document updates and offline packaging.
- [ ] Inline and display math rendering.
- [ ] Improve mixed RTL/LTR text and punctuation behavior.
- [ ] Improve RTL tables and wide-table handling.

## Milestone 2 — Document navigation and assets
- [ ] Robust local images, relative links, and cross-document anchors.
- [ ] Document outline / table of contents.
- [ ] In-document search.
- [ ] Graceful missing-asset and invalid-markup states.

## Milestone 3 — Appearance and export
- [ ] Light and Dark theme polish.
- [ ] Configurable Persian/Arabic typography.
- [ ] Print and PDF export fidelity for RTL, images, diagrams, and math.
- [ ] Accessibility and large-document performance improvements.

## Milestone 4 — Quality and release
- [ ] Unit, integration, and regression coverage.
- [ ] Cross-platform validation.
- [ ] VSIX packaging and release workflow.
- [ ] Visual Studio Marketplace publishing.
- [ ] Open VSX publishing.
- [ ] Release notes, screenshots, and user documentation.

## Agent workflow

Pick one issue at a time. Read `AGENTS.md`, implement the acceptance criteria, run the relevant tests, and report exact commands/results. Do not close an issue just because code has been written.
