---
categories: [Help]
---

To change a page, click **Edit** at the top (or **[edit]** next to a section heading), make your changes, write a short **Summary**, and press **Save changes**. Your edit is live the moment you save. Every edit is kept in **View history**, where you can compare versions (**cur** / **prev**) or view an old one.

You need to **Log in** (top right) before editing.

## Writing

| You type | You get |
|---|---|
| `[[Central station]]` | a link to another page (red if it doesn't exist yet) |
| `[[Central station\|Central]]` | a link with different text |
| `'''bold'''` or `**bold**` | **bold** |
| `''italic''` or `*italic*` | *italic* |
| `## Heading` / `### Subheading` | section headings (3+ make a table of contents) |
| `- item` / `1. item` | bulleted / numbered lists |
| `[[Category:Buildings]]` | puts the page in a category |
| `![caption](/images/photo.png)` | an image (upload it first with **Upload file**) |
| `[text](https://example.com)` | an external link |

The toolbar above the edit box inserts all of these for you. **Show preview** shows the page without saving; **Show changes** shows exactly what you changed. Ctrl+S saves.

## Infoboxes

Put an infobox in a header block at the very top of a page:

```
---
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

Station and line pages are made automatically from the railway map: the infobox, the services table or route diagram, and the opening sentence. Clicking **Edit** on one lets you add your own text (history, photos, trivia), which appears below the automatic parts.

## New pages

Click a red link, use **Create a page** in the sidebar, or search for a name that doesn't exist and click **Create the page**.

## Images

Use **Upload file** in the sidebar (PNG/JPG/GIF/WebP, up to 3 MB), then put `![caption](/images/name.png)` in a page, or `image: name.png` in an infobox.
