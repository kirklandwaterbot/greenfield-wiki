---
title: Help:Editing
categories: [Help]
---

Every page on Greenfield Wiki is a text file in the wiki's GitHub repository. Click **Edit** at the top of any page, change the text, and press **Commit changes**. The site rebuilds itself within about a minute.

## Writing

Pages use Markdown with a few wiki shortcuts:

| You type | You get |
|---|---|
| `[[Central station]]` | a link to another page (red if it doesn't exist yet) |
| `[[Central station\|Central]]` | a link with different text |
| `'''bold'''` or `**bold**` | **bold** |
| `''italic''` or `*italic*` | *italic* |
| `## Heading` | a section heading (3+ headings make a table of contents) |
| `[[Category:Buildings]]` | puts the page in a category |
| `![caption](/images/photo.png)` | an image from `pages/images/` |

## Infoboxes

Put an infobox in the header block at the top of a page:

```
---
title: Greenfield Tower
infobox:
  image: tower.png
  caption: Greenfield Tower at night
  Type: Skyscraper
  Height: 220 blocks
  Nearest station: "[[Central station]]"
categories: [Buildings]
---
```

## Station and line pages

Station and line pages are generated from the in-game railway map (infobox, services table, route diagram). Clicking **Edit** on one of them opens an extra text file (`pages/stations/…` or `pages/lines/…`) where you can add history and photos; that text appears under the automatic parts.

## New pages

Use **Create a page** in the sidebar, or search for a page that doesn't exist and click the red link. Put the page title in the header block.

## Screenshots

Upload images into `pages/images/` on GitHub (**Add file → Upload files**), then use them as `![caption](/images/name.png)` or `image: name.png` in an infobox.
