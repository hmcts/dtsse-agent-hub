---
name: feedback-scenarios
description: Write the scenarios of a prototype feedback project from user stories (Jira epics, .feature files, Markdown) and push, try and fix them with agent-hub feedback scenarios. A scenario is a story plus a recipe that signs a fresh user in and sets a case up so a reviewer lands on the page the story begins at. Use when a conversation asks you to write, change or repair the scenarios of a feedback project, or to make a story's setup work against its prototype.
---

# Feedback project scenarios

A feedback project shares a prototype with reviewers. Its **scenarios** are the user stories they try. Each one has a
**recipe**: the steps that set the story's case up (create a user, sign in, answer the first pages, start a case) so the
reviewer is dropped on the page the story begins at, signed in, with a case that exists. The hub runs a recipe in a
headless browser on its scenario runner, hands the browser's cookies to the reviewer's session, and sends them to the
recipe's `start` page.

Work through the conversation's project id, which the first message gives. Never ask for a secret's value and never
write one into a recipe.

## The commands

```bash
agent-hub feedback scenarios get  <projectId> > scenarios.json   # the project's scenarios, as the file put takes
agent-hub feedback scenarios put  <projectId> scenarios.json     # write the file's scenarios into the project
agent-hub feedback scenarios test <projectId> [--scenario <id|title|jira key>]   # try them all, or one
agent-hub feedback scenarios demo-image put <projectId> <id|title|jira key> shots/*.png   # a demo's pictures
```

`put` writes what is in the file and deletes nothing: groups and scenarios the file leaves out are kept as they are, so
pushing part of the set is safe. The hub matches a group by its Jira key, else its title, and a scenario by its Jira key,
else its group's key and title; a match is updated in place, keeping its id, threads, recordings and results, and
what is new goes after what is there. Keep keys and titles stable when you amend. A field a scenario in the file leaves
out (`story`, `background`, `acceptanceCriteria`, `recipe`, `linkLabel`, `demo`) keeps the value the project has, so send only
what you mean to change; a new scenario needs its `story`. A refusal
lists every problem, one to a line, with its path (`groups.0.scenarios.2.recipe.steps.1.capture`), and changes nothing.
`test` prints PASS or FAIL for each scenario with the steps it got through and the error, and exits 1 when any failed.
A try takes up to two minutes, so run one scenario at a time while you fix it.

## The file

```json
{
  "groups": [
    {
      "title": "Make a claim",
      "jiraKey": "HDPI-100",
      "scenarios": [
        {
          "title": "A landlord answers the eligibility question",
          "jiraKey": "HDPI-101",
          "linkLabel": "Version 1",
          "story": "As a landlord I want to check I can use this service so that I do not start a claim I cannot make.",
          "background": "Given I am a signed-in landlord",
          "acceptanceCriteria": [{ "title": "Eligible", "gherkin": "Given I am eligible\nWhen I press Start now\nThen a case is created" }],
          "recipe": { "steps": [{ "label": "Open the start page", "browser": [{ "goto": "{{target}}/start" }] }], "start": "/start" }
        }
      ]
    }
  ]
}
```

One group per epic, one scenario per story (each `Rule:` or story). `jiraKey` is optional on both, and a key looks like
`HDPI-123`. `linkLabel` names one of the project's links; without it a new scenario is for the first, and an existing one stays on its link. `story` is required for a scenario the project does not have yet.
`background`, `acceptanceCriteria` (`{title, gherkin}`) and `jiraKey` are optional. The recipe is the part that needs
care.

### Stories that have no recipe yet

The team adds epics and stories on the Scenarios page, or imports an epic's stories from Jira, before anyone writes a
recipe, so `recipe` is optional and a story without one is "not set up yet". `get` prints such a story with no `recipe`
key and `scenarios test` skips it, so a story is without one when its scenario has no `recipe` in the `get` output. When you are asked to write set-ups for an epic's stories, fill them in: `get` the
project, and for each story with no `recipe` push the same group (`title` and `jiraKey`) and the same scenario (`title` and
`jiraKey`) with its new `recipe` and nothing else: leave out `story`, `background` and `acceptanceCriteria`, which the project keeps. You need push only those
stories, because a push never deletes what it leaves out and never removes the recipe a story already has. Do not add
stories of your own or change a story's words to suit a recipe; say in your report which stories you could not script.

### A demo script

A scenario may also carry `demo`: the script someone reads aloud in a sprint demo, beside the live prototype. On the
review page a scenario with a demo has a **Demo** button next to Start, which opens the script in a tab of its own, so
the presenter can share only the prototype's tab, and sets the prototype up as Start does. Write one only when you are
asked to. A scenario's `demo`:

```json
{
  "goLive": ["Sign in before you share your screen", "Have the start page in front"],
  "opening": "I'm going to show how a landlord builds their own rent statement, rather than uploading one.",
  "sections": [
    {
      "title": "Walkthrough",
      "steps": [
        {
          "say": "The only thing we ask on this page is when the rent first went unpaid. I'll say the 1st of September.",
          "do": "Enter **1 9 2026** and choose Save and continue",
          "images": [{ "name": "s01-start.png", "caption": "The start date filled in" }]
        },
        {
          "say": "And here's the statement it has built. Every month the rent was due is laid out for me.",
          "do": "Point at the period cards, then the total",
          "check": "Check the total says £4,000.00 before moving on"
        }
      ]
    },
    { "title": "Only if asked", "steps": [{ "say": "Weekly rent works the same way, with a row for each week." }] }
  ]
}
```

- `say` is read out word for word, so write it to be spoken: first person, plain words, short sentences, the way the
  presenter talks. No ticket keys, no field names, no jargon the audience would not use. `do` is the short instruction
  to the presenter (markdown, shown in a grey box), and `check` one line on what to see before going on.
- Each step needs `say`, `do` or both. Steps are numbered on through the sections; a section's `title` ("Only if
  asked", "Decisions") is optional. `goLive` (at most 8 short lines) is the checklist before going live, and `opening`
  is said before step 1.
- At most 20 sections, 60 steps in all, 8 pictures a step, and 64 KiB.
- A picture's `name` is its file name: lower-case letters, digits and hyphens, ending `.png`, `.jpg`, `.jpeg` or
  `.webp` (`s01-start.png`). Upload the files with `demo-image put`, named exactly so, PNG, JPEG or WebP of up to 2 MB
  each; one of the same name is replaced. A picture the demo names that was never uploaded shows as missing.
- Leaving `demo` out of a push keeps the one the scenario has; `"demo": null` removes it.

Teams that work in [cft-workspace](https://github.com/hmcts/cft-workspace) write and rehearse their demo scripts with
its `/cft-demo-script` skill, which exports one as a `scenarios.json` holding a single scenario with only `demo`, and a
`pictures/` folder. When you are handed that export, don't rewrite the script: `put` the file as it is, upload the
pictures with `demo-image put` against the scenario's Jira key, and `test` that scenario. If the scenario has no recipe
yet, Demo is greyed out like Start, so write one that builds the starting point the person describes.

## The recipe

```json
{
  "vars": { "email": "claimant-{{uuid}}@example.com" },
  "steps": [ { "label": "…", "http": {…} or "browser": […], "capture": {…} } ],
  "start": "/where/the/reviewer/lands"
}
```

- `vars` are rendered in order, each able to use the ones before. A var is a name that starts with a letter and holds
  letters, digits and `_`.
- `steps` run in order, at most one kind each. A step has a `label` and exactly one of `http` and `browser`, and may
  `capture` values for later steps.
- `start` is the path the reviewer lands on after the last step. It may use `{{names}}`.

**`http`**: `{ "method": "GET|POST|PUT|PATCH|DELETE", "url": "…", "headers": {…}, "json": …, "form": {…} }`. A relative
`url` is the link's origin. Redirects are followed, each hop checked against the origins
the run is allowed.

**`browser`**: a list of actions, each one of
- `{ "goto": "/path" }`: a path on the link's origin, or a full URL on the origin or a sign-in service.
- `{ "fill": "#email", "value": "…" }`: types into the field.
- `{ "check": "#agree" }`: ticks a box or picks a radio.
- `{ "select": "#country", "value": "…" }`: picks an option.
- `{ "click": "#submit" }`: a CSS selector or, when it is not one, the name of a button or link or some text on the page
  (`"click": "Start now"`).
- `{ "waitFor": ".govuk-panel" }`: waits for the element to be there.
- `{ "expect": "h1", "text": "Check your answers" }`: waits for it to be visible and, with `text`, to contain it. Use it
  to fail early with a clear message when a page is not the one you expected.

Each action has 15 seconds; a whole run has 90 (at most 120).

**`capture`**: names a value for later steps, from exactly one source:
- `{ "url": "/case/(\\d+)/" }`: group 1 of a regular expression on the page's (or the response's) address;
- `{ "text": { "selector": "#ref", "regex": "Reference: (\\w+)" } }`: an element's text, optionally through a regex's group 1;
- `{ "json": "data.id" }`: a dotted path into an `http` response.

A captured name cannot be a built-in or repeat a var.

**Templates.** Any string may use `{{name}}`: a declared var, a value captured by an earlier step, or a built-in:
- `{{uuid}}` and `{{now}}`: fresh at each use, so put one in a `var` to use it twice;
- `{{target}}`: the link's origin;
- `{{signIn:<host[:port]>}}`: the origin of a sign-in service the hub allows, by its host and its port if it has one, such as an IDAM simulator. The
  first message lists the allowed ones. A service that is not listed cannot be called: if the recipe needs one, ask the
  project's owner to add its URL under the project's Settings, Allowed sign-in URLs, and do not try to work round it;
- `{{secret:<name>}}`: a named secret of the project (a password, an API key). The first message lists the names. The
  value is only ever sent to the runner, never shown, and is replaced by `***` in any error.

A name that is none of these is refused on `put`.

## How to write one that works

1. **Start from the Background.** The Background is the state the story assumes (signed in, a case at a given stage).
   The recipe builds that and stops on the page where the story's first step is, so `start` is that page, never one the
   story itself reaches.
2. **Use a fresh user for each run.** Put `{{uuid}}` in the email of the account you create, so two reviewers, or two
   runs, never share a user or a case.
3. **Read the prototype's code** if it is in the workspace (`apps/`): its routes, forms, field `name`s and `id`s, and
   how it signs in. Use the real ones. If it is not there, open the page with an `http` GET or a `goto` and `expect`
   its heading, and read what the failure says.
4. **Use the prototype's own forms.** Drive the browser through the pages a user would, rather than posting to an
   endpoint the prototype did not mean to expose, unless the setup has no page (creating a test user does not).
5. **Prefer stable selectors**: `#id`, `[name=field]`, or a button's own text. Avoid positions (`:nth-child`) and
   generated classes.
6. **Capture the case reference from the URL** when the prototype puts it there, and use it in later steps and in
   `start`.
7. **Fail with a reason.** An `expect` on the heading after each navigation means a failed try says which page it was
   on, not that a selector timed out two steps later.
8. **Keep it short.** A recipe is at most 200 steps of at most 100 browser actions each, and 64 KiB; a story that needs
   anything like that has a Background doing too much.
9. Never write a password, token or key into the file. Use `{{secret:<name>}}`. A throwaway password for a user you
   create in the same recipe is fine to compute from `{{uuid}}`.

## Worked example: a citizen makes a claim

The Background is "Given I am a signed-in citizen who has answered the eligibility question"; the story begins at
the first page of a case. The IDAM simulator is on `idam-sim.example.com`, and the prototype signs in through it.

```json
{
  "vars": {
    "email": "citizen-{{uuid}}@example.com",
    "password": "Pa55word-{{uuid}}"
  },
  "steps": [
    {
      "label": "Create a citizen in the IDAM simulator",
      "http": {
        "method": "POST",
        "url": "{{signIn:idam-sim.example.com}}/testing-support/accounts",
        "json": { "email": "{{email}}", "forename": "Casey", "surname": "Citizen", "password": "{{password}}", "roles": [{ "code": "citizen" }] }
      }
    },
    {
      "label": "Sign in through the prototype's login",
      "browser": [
        { "goto": "{{target}}/login" },
        { "fill": "#username", "value": "{{email}}" },
        { "fill": "#password", "value": "{{password}}" },
        { "click": "Sign in" },
        { "expect": "h1", "text": "Check you can use this service" }
      ]
    },
    {
      "label": "Answer the eligibility question and start",
      "browser": [
        { "check": "#eligible-yes" },
        { "click": "Continue" },
        { "click": "Start now" },
        { "expect": "h1", "text": "Your claim" }
      ],
      "capture": { "caseRef": { "url": "/case/(\\d+)/" } }
    }
  ],
  "start": "/case/{{caseRef}}/property-address"
}
```

The first step has no browser: it is a call to the sign-in service the hub allows. The IDAM simulator's
`POST /testing-support/accounts` takes `{ email, forename, surname, password, roles: [{ code: "citizen" }] }`, its
roles as objects with a `code`. The second step uses the prototype's real login page, so its cookies are the ones the
reviewer needs. The third answers the first pages as the user would, and the capture reads the case reference the
prototype put in the address, which `start` then uses to land the reviewer part-way into the case.

## Finishing

After `put`, `test` every scenario. A failure message names the step and the action: fix the recipe, `put` again and
`test` that scenario until it passes or you can say why it cannot. Then report, in plain language:
- the stories you could not script, and why (a sign-in service the hub does not allow, which the owner can add under Settings, Allowed sign-in URLs, data the recipe cannot create, a
  page the prototype does not have, a step that needs a person such as a one-time code);
- the scenarios that still fail, with the failing step.

Do not leave a scenario in the project that you know does not pass without saying so.
