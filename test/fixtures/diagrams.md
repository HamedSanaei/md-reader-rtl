# Diagrams | نمودارها

## Flowchart

```mermaid
flowchart LR
  subgraph core["هسته سیستم"]
    reader["خواندن فایل"] -->|اندازه| parser["تحلیل"]
  end
  parser --> report["عرض التقرير"]
```

## Sequence

```mermaid
sequenceDiagram
  participant Reader as خواننده
  participant System as سامانه
  Reader->>System: نمایش سند
  System-->>Reader: Markdown
```

## Class

```mermaid
classDiagram
  class Document {
    +String title
    +render()
  }
  Document <|-- Markdown
```

## State

```mermaid
stateDiagram-v2
  [*] --> Reading
  Reading --> Rendered
  Rendered --> [*]
```

## Entity relationship

```mermaid
erDiagram
  DOCUMENT ||--o{ SECTION : contains
```

## Gantt

```mermaid
gantt
  dateFormat YYYY-MM-DD
  title چرخه انتشار
  section Product
  Design : 2026-01-01, 5d
  Test : 2026-01-08, 3d
```

## Pie

```mermaid
pie title Work
  "Read" : 50
  "Write" : 30
  "Review" : 20
```

## Mind map

```mermaid
mindmap
  root((Markdown))
    Code
    Diagrams
      Mermaid
```

## Timeline

```mermaid
timeline
  title Release
  2026 : Design : Build
  2027 : Maintain
```

## Architecture

```mermaid
architecture-beta
  group api(cloud)[API]
  service db(database)[Database] in api
  service server(server)[Server] in api
  db:R -- L:server
```

## Invalid Mermaid

```mermaid
flowchart TD
  Broken --> [
```
