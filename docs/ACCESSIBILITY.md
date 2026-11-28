# Accessibility

Md Reader RTL follows the active VS Code editor theme when Appearance is set to Editor theme. Light and Dark apply the reader's own palettes. VS Code High Contrast and High Contrast Light take precedence so editor accessibility settings apply throughout the reader.

## Keyboard and navigation

- Press Tab and Shift+Tab to move among the toolbar, outline, search controls, links, and scrollable code blocks and tables.
- Open Find while focused in the webview with Ctrl+F or Cmd+F. Press Enter for the next match, Shift+Enter for the previous match, and Escape to return focus to Find.
- Open Outline to jump to headings. Activating a section moves focus to its heading. Escape closes the outline while focus is inside it.
- Search matches text across inline formatting. It ignores letter case, combining marks, and invisible direction controls, and matches Arabic and Persian forms of yeh, kaf, and digits. Search covers Markdown text and code. Diagram labels and typeset equations are visual elements outside the text index.
- Table and code regions can scroll independently. Markdown column alignment and the document's direction remain available at narrow widths.

## Manual verification

1. Open a bilingual document with nested headings, a table wider than the pane, code, and an equation. In VS Code, check Light Modern, Dark Modern, High Contrast, and High Contrast Light.
2. Walk the toolbar and document with Tab and Shift+Tab. Check that every focused control has a visible outline and each named control is announced by a screen reader.
3. Open Outline, jump to a duplicate heading, and scroll through the document. Check that current section tracking follows the visible headings. Shrink the pane and verify the outline closes after selection.
4. Find Persian, Arabic, English, and mixed terms. Check the match counter, highlight, wraparound, no-results state, and return focus after Escape.
5. Increase reading text size and open the widest table and code block. Check that each region scrolls on its own and the toolbar is reachable.
6. Verify that document links use their text or accessible names and that an unavailable image retains its description.

The Chromium webview fixture exercises keyboard navigation, multilingual matching, a narrow pane, configuration precedence for High Contrast, and automated axe checks for WCAG A/AA rules in Light and Dark.
