# Markdown syntax

The reader supports CommonMark-style headings, emphasis, nested lists, quotes, links, code spans, and fences. It also supports GFM-style autolinks, strikethrough, task lists, tables with alignment markers, footnotes with return links, and GitHub-style alerts (NOTE, TIP, IMPORTANT, WARNING, CAUTION). Task list checkboxes are read-only in the viewer.

A document can start with YAML frontmatter between lines containing `---`. The viewer displays it as collapsed source. Common fenced code languages are highlighted with Highlight.js. Unrecognized languages and very large fences display plain code.

## Mermaid

Use a fence whose language is `mermaid`.

```markdown
~~~mermaid
%%{init: {"theme":"base","flowchart":{"curve":"linear","nodeSpacing":44,"rankSpacing":48}}}%%
flowchart LR
    subgraph API
        A["درخواست"] -->|HTTPS| B["پاسخ"]
    end
~~~
```

The browser suite covers flowchart, sequence, class, state, ER, Gantt, pie, mind map, timeline, and architecture diagrams. The bundled Mermaid engine can render other built-in types.

### Supported Mermaid initialization directives

A single standalone JSON `%%{init: {...}}%%` (or `%%{initialize: {...}}%%`) line is supported with an explicit visual allowlist:

| Option | Allowed values |
| --- | --- |
| `theme` | `default`, `base`, `dark`, `forest`, `neutral`, `neo`, `neo-dark`, `redux`, `redux-dark`, `redux-color`, `redux-dark-color` |
| `flowchart.curve` | `basis`, `bumpX`, `bumpY`, `cardinal`, `catmullRom`, `linear`, `monotoneX`, `monotoneY`, `natural`, `step`, `stepAfter`, `stepBefore`, `rounded` |
| `flowchart.nodeSpacing` | Finite number between `10` and `200` |
| `flowchart.rankSpacing` | Finite number between `10` and `200` |

Unsupported or security-sensitive options (such as `securityLevel`, `secure`, `themeCSS`, `themeVariables`, `htmlLabels`, `fontFamily`, or `maxEdges`) are ignored individually with an accessible note below the diagram while the safe diagram body still renders. Malformed JSON, duplicate directives, oversized directives (> 2,048 characters), YAML frontmatter (`---`), and prototype-pollution keys fail closed and show the escaped Mermaid source. Configuration is constructed fresh for every diagram and never leaks between consecutive diagrams.

Custom icon packs, external image nodes, and interactive `click` actions remain disabled. Include `accTitle:` and `accDescr:` where supported to describe a diagram. Choose **Save SVG** for an offline copy.

## KaTeX

Inline math uses `$...$` or `\(...\)`. A dollar pair needs non-space characters at its inner edges, and a digit immediately after the closing dollar prevents a match. Use `\$` for a literal dollar where needed. Backtick code spans and ordinary fenced blocks always preserve their contents.

Display math uses `$$...$$` or `\[...\]` at the start of a block. Place both delimiters on one line or put each on a line by itself.

```markdown
برای نمونه، $x_1^2 = \frac{a}{b}$ و \(y^2=4\).

$$
\begin{bmatrix} 1 & 2 \\ 3 & 4 \end{bmatrix}
$$
```

## Direction and anchors

Automatic mode chooses the reading direction of each block from its prose. Nested paragraphs and cells can have independent direction. Headers set the table's column order when they contain letters. Technical runs such as code, URLs, file paths, and equations are isolated. Forced direction applies to the prose and table order.

Heading links use lowercase Unicode text with punctuation removed and whitespace replaced by hyphens. Duplicate IDs gain numeric suffixes, such as `#پیکربندی-1`. The outline shows the actual target for each duplicate. Raw HTML is displayed as text.
