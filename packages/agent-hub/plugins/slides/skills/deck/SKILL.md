---
name: deck
description: Make an HMCTS-branded PowerPoint deck from an outline — title slide on the HMCTS artwork, navy title bars, section dividers, bullets, two columns, pictures with captions and a closing slide, all as real slide masters that stay editable in PowerPoint. Use when someone asks for "slides", "a deck", "a presentation", "a PowerPoint", "turn this into slides" or "slides for my show and tell".
---

# HMCTS slide decks

Drive `${CLAUDE_PLUGIN_ROOT}/scripts/slides`, written `slides` below. You write an outline as JSON; the script picks
the geometry, fonts and colours and writes the `.pptx`. Results are JSON on stdout; warnings and progress are on
stderr. Full guide: `${CLAUDE_PLUGIN_ROOT}/README.md`.

## The rule that overrides everything else

**You only pick layouts and write their fields.** Never place, size, colour or style anything, never add shapes,
text boxes or fonts, and never edit the `.pptx` afterwards, with pptxgenjs, python-pptx or by hand. Every slide is
one of the layouts `slides layouts` lists, filled through its placeholders, so the deck stays on-brand and editable.
If nothing fits, split the content across slides or say what layout is missing; don't improvise one.

## Before writing anything, ask

Ask the person, in one message:

1. **Who is the audience?** (their team, senior leaders, a service team, the public, …)
2. **What is it for?** (inform, decide, train, show and tell, …) and what should people do or know afterwards.
3. **Roughly how long?** Minutes or number of slides. As a guide, one slide for every one to two minutes.

Also ask for any pictures they want used, as files. Don't start the outline until you have the answers.

## Steps

1. `slides layouts` prints every layout with its fields and limits, as JSON. Read it each time rather than from
   memory: it is the only list of them, and it changes with the plugin.
2. Write the outline to a file beside any pictures it uses, such as `deck/outline.json`. Show the person the slide
   titles in order and agree them before filling in the rest.
3. `slides build deck/outline.json --out deck/<name>.pptx`.
   - Exit 2 with `{errors: [...]}`: fix every error listed (the outline, the arguments, the `--out` path or a
     picture) and build again.
   - Exit 1 with `{error}` is a fault in the script, not the outline: tell the person rather than retrying.
   - `warnings` in the result (also on stderr) are text over a layout's limits. Shorten the text or split the slide,
     rather than leaving it crowded. Only keep it if the person says so.
4. In a CFT Workspace conversation, publish it, so the person sees the slides beside the chat and can download them:
   `agent-hub deck put deck/outline.json --pptx deck/<name>.pptx --summary "<what changed>"`. It uploads the
   pictures the outline names, saves the outline as the deck's next version and then the `.pptx` built from it. It
   also writes the id it gave each slide back into `outline.json`; keep them, since they are how the person points
   you at a slide. Outside a conversation there is nowhere to publish, and the command says so. For an outline
   `agent-hub deck get` wrote (below), `deck put` sends the version `deck get` read as `--base` by itself, so a
   newer version the person wrote meanwhile is refused rather than overwritten; don't pass `--base` yourself.
   - "the deck has changed since version N": someone else wrote a newer version. Run `agent-hub deck get`, make
     your change to the outline it writes, build it, and put again.
   - "the user has changed version N of the deck since you read it": the person edited the slides in the web UI
     after your `deck get`. Run `agent-hub deck get` again, make your change to their version, build it and put it.
   - "a conversation holds at most … bytes of pictures": the latest 3 versions, which the hub never deletes to make
     room, name too many pictures between them. Put versions that name fewer pictures, then try again; if it is still
     refused, tell the person.
   - "a deck uses at most … bytes of pictures": the pictures the latest version names, with any uploaded in the last
     hour, are at the limit. Put a version without the pictures you are replacing first, then put the one with the
     new pictures; if it is still refused, the old ones were uploaded under an hour ago, so tell the person.
   - "blocked before it reached the hub, most likely by the web application firewall": the hub's firewall refused
     some text in the outline. Find the wording likely to have triggered it: SQL-like phrases such as "is null",
     "select … from" or "drop table", angle-bracket tags, shell commands. Reword it, build and put again; if it is
     still blocked, tell the person the hub's firewall refused the deck's text. Never say it is a permission
     someone must grant.
   - "published the slide deck as version N, but its .pptx did not reach the hub": the outline is saved and only
     the file is missing. Do not run `deck put` again, which would publish another version. Run the command the
     message gives, `agent-hub deck pptx deck/<name>.pptx --version N`, which sends the `.pptx` alone.
5. Tell the person how many slides it has and any warnings left. In a conversation they already see it; elsewhere,
   say where the file is.

## Several decks

A conversation can hold any number of decks. `agent-hub deck list` prints each with its id, and `deck get`, `deck put` and
`deck remove` take `--id <id>` to name one; without it they mean the primary deck, the oldest. When the person asks for
another deck, or the conversation already has one that is not what they want changed, start a new one with
`agent-hub deck new deck/outline.json --pptx deck/<name>.pptx` instead of `deck put`, which would write over the primary
deck. It prints the new deck's id: pass it as `--id` to every later `deck get` and `deck put` for that deck. The message's
context names the id of a deck the person has changed.

## Changing a deck that is already there

In a CFT Workspace conversation, always start from the published deck rather than an outline you remember:
`agent-hub deck get` writes it to `~/.agent-hub/decks/<conversation>/outline.json` with its pictures beside it,
ready for `slides build`, records the version and revision it read in `version` and `revision` beside them, and prints the `deck put` to run
when you have changed it. Change that `outline.json` in place: `deck put` reads its base from there. `--json` says where it is and
which version, and whether the person can download its `.pptx` yet.

## When the person has edited the slides

The person can edit the deck themselves in the web UI: change the words, add, delete, duplicate and reorder slides,
and change a slide's layout. Their message then says the user has changed the slide deck, and gives the command to
run: `agent-hub deck get --diff-from N`, `N` being the last version you wrote. Before you change anything:

1. Run that command. It writes their latest version to `outline.json`, ready to change, and prints what they changed
   since your version, slide by slide: the title slide first, then each slide added, removed, moved or changed, with
   the words they took out marked `[-like this-]` and the words they put in `{+like this+}`.
2. Treat their version as the one to build on. Keep every change they made, their wording, order and layouts
   included, unless they ask you to undo one. Don't put back a slide they deleted or reword a line they rewrote.
3. Make the change they asked for in that `outline.json`, build it and put it as above.

If they ask what they changed, or why the deck differs from what you wrote, answer from that diff. The message names
a revision too: edits in quick succession amend their version rather than making a new one, so the same version can
carry newer edits. When the revision has moved on since you last read the deck, run the command again.

A message that starts with a slide reference, such as `[Slide 4 of "Ways of working" v7, id s_ab12: "Releases take
three weeks"]`, is the person asking about that slide. Read it with `agent-hub deck get --slide s_ab12`, which
prints the slide as it is now (`number` is its place in the deck, the title slide being 1), and answer about it. If
they ask for a change, change that slide in the outline `deck get` wrote, build and put the deck as above. Slide 1, the
title slide, has no id: it is the outline's own `title`, `subtitle` and `notes`.

The hub keeps the deck's last 100 versions, and the person can look back through them and restore one in the web
UI. When they ask about an older version, or to bring one back in part, `agent-hub deck get --version N` writes that
version to `outline-vN.json` beside `outline.json`, leaving your working copy alone, and says the version the deck is
at now, which is the `--base` to put a change with.

## The outline

```json
{
  "title": "Ways of working",
  "subtitle": "A developer's guide to the software development life cycle",
  "notes": "Speaker notes for the title slide",
  "slides": [
    { "id": "why", "layout": "HMCTS_SECTION", "title": "Why it matters" },
    {
      "layout": "HMCTS_CONTENT",
      "title": "What's to do with me?",
      "bullets": ["The team decides the process", { "text": "There are templates", "bullets": ["Scrum", "Kanban"] }],
      "notes": "What to say on this slide"
    },
    { "layout": "HMCTS_TWO_COLUMN", "title": "Ready and done", "left": ["…"], "right": ["…"] },
    { "layout": "HMCTS_IMAGE", "title": "Our pipeline", "image": { "path": "pipeline.png", "alt": "…" }, "caption": "…" },
    { "layout": "HMCTS_CLOSING", "title": "Questions?", "subtitle": "#our-team-channel on Slack" }
  ]
}
```

- The title slide (`HMCTS_TITLE`) is made from the outline's own `title`, `subtitle` and `notes`. Don't list it in
  `slides`.
- Every slide takes `layout`, its layout's fields, and optionally `notes` (speaker notes) and `id`, a name of your own
  that stays with the slide if slides are reordered. `id` is never shown.
- Bullets are strings, or `{text, bullets: [strings]}` for one nested level. Nothing nests deeper.
- Image paths are relative to the outline file. PNG, JPEG or GIF.

## Writing good slides

- **One idea per slide.** If a slide needs a second heading, it is two slides.
- Slide titles say the point ("Releases take three weeks"), not the topic ("Releases").
- Put the detail in `notes`, not on the slide. Bullets are prompts, not sentences to read out.
- Use `HMCTS_SECTION` to mark each part of a talk longer than about eight slides.

## Accessibility

- **Every picture has alt text** saying what it shows and why it is there, such as "Bar chart: releases fell from 12 to
  4 a month after the freeze". The build refuses a picture with neither `alt` nor `decorative: true`. Use
  `decorative: true` only for a picture that adds nothing, and then give no alt.
- **No text in pictures.** Screen readers can't read it, it doesn't scale, and it can't be translated. Put the words
  in a bullet or the caption, and use the picture for what only a picture can show. A screenshot is fine when the
  screen itself is the point; describe what matters in the alt text.
- **Contrast is handled by the layouts** (white on navy, black or dark grey on white). Don't ask for other colours, and
  don't use a picture whose own text or detail is low-contrast.
- **Give every slide its own meaningful title**: titles are how a screen reader user moves through the deck. The build warns about two slides with the same title.
- Don't rely on colour alone to make a point in a picture.

When this skill hits a gap or a wrong statement in the docs, tell the user and offer to update the plugin's
`README.md` in hmcts/dtsse-agent-hub.
