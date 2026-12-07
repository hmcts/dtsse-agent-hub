---
name: visual-regression-setup
description: Draft the set-up of a visual regression verification, which compares a new service with the one it replaces page by page, journey by journey and file by file, and save it with agent-hub visual-regression setup. Use when a conversation asks you to write, change or repair a verification's set-up, its page pairs, journeys, downloadable files or sign-ins.
---

# Visual regression set-ups

A visual regression **verification** checks a new service (the **target**) against the service it replaces (the
**reference**). Its **set-up** says what to compare: pairs of pages, journeys through both services, downloadable
files, and the sign-ins they are viewed as. A **baseline** run captures the reference; a **check** captures the target
and compares it with the baseline: every page's accessibility tree, layout, metadata and axe results, and every PDF and
Excel file's content.

The two services are different applications. A page pair names the reference's path and the target's path, which are
often not the same; each side's sign-in, seeded data and journey steps are written as that service has them.

Work through the verification id the conversation's first message gives. Never ask for a secret's value and never
write one into the set-up.

## The commands

```bash
agent-hub visual-regression setup get <verificationId>               # the verification, its set-up, your draft and its secrets' names
agent-hub visual-regression setup put <verificationId> setup.json    # save the file as the set-up's draft, for the owner to review
```

`get` prints `{verification, version, secret_names, vault_secret_names, setup, draft, draft_saved_at}`: the
verification's two addresses (`reference_url`, `target_url`), what it checks (`scope`, `scope_value`), the identity
providers its sign-ins may pass through (`sign_in_origins`), the current set-up's version and content (`null` before
the first), the names of the secrets it holds, which of those the hub reads from a Key Vault, and the draft you last
saved that the owner has not yet reviewed (`null` when there is none). `setup` and `draft` are both the file `put`
takes; start from `draft` when there is one, since it is your own latest work.

`put` saves the whole file as the set-up's draft, replacing your last draft rather than merging into it: to change
part of it, `get`, edit and `put` the lot. A refusal lists every problem, one to a line, with its path
(`pages.2.target`, `sign_ins.0.reference.1.fill`), and saves nothing. A file is at most 256 KiB. No run uses a draft:
the owner reviews it on the verification's Set-up tab and saves it as the next version, or discards it.

## The file

```json
{
  "vars": { "court": "1" },
  "sign_ins": [ { "name": "…", "reference": [ …actions ], "target": [ …actions ] } ],
  "set_up": { "reference": [ …steps ], "target": [ …steps ] },
  "clean_up": { "reference": [ …steps ], "target": [ …steps ] },
  "pages": [ { "id": "…", "reference": "/path", "target": "/path" } ],
  "journeys": [ { "id": "…", "description": "…", "reference": [ …actions ], "target": [ …actions ] } ],
  "files": [ { "id": "…", "kind": "pdf", "reference": "/path", "target": "/path" } ]
}
```

Every part is optional, but a set-up with no pages, journeys or files checks nothing. An `id` or sign-in `name` is
lower-case letters, digits and hyphens, unique within its part.

- **`vars`**: names for values the rest of the set-up uses, as `{{name}}`. A name starts with a letter and holds
  letters, digits and `_`.
- **`sign_ins`**: each a `name`, an optional `description`, and the browser actions that sign a fresh browser in on
  each side. The cookies they leave on that side's service are what a page, journey or file `view_as` that name is
  captured with.
- **`set_up`**: steps each side plays before anything is captured, to seed what the pages show (a case, a publication).
  What a step captures, the rest of that side can use.
- **`clean_up`**: steps that remove what `set_up` seeded. A run plays them however it ends.
- **`pages`**: each pair has an `id`, an optional `description`, a `reference` and a `target` path (with any query
  string), and optionally:
  - `view_as`: a sign-in's name; signed out without it;
  - `locales`: `["en"]` (the default), `["cy"]` or both. For `cy` the run adds `lng=cy` to the address;
  - `viewports`: `["desktop"]` (the default), `["mobile"]` or both;
  - `tickets` (issue numbers, as strings) and `list_type` (such as `CIVIL_DAILY_CAUSE_LIST`): what a run narrowed to one
    ticket or one list type selects the page by.
- **`journeys`**: each an `id`, a `description`, optional `view_as` and `tickets`, and for each side the actions that walk
  the journey, with `{ "checkpoint": "name", "note": "…" }` wherever the page is worth comparing. The two sides'
  checkpoints are matched by name, so give the same name to the same point in both.
- **`files`**: each an `id`, a `kind` (`pdf` or `excel`), an optional `description`, the path that downloads it on each
  side, and optionally `page`, the id of the page pair that offers it, whose `view_as` the download uses.

**Steps** (`set_up`, `clean_up`) have a `label` and exactly one of `http` and `browser`, and may `capture` values:
- `http`: `{ "method": "GET|POST|PUT|PATCH|DELETE", "url": "…", "headers": {…}, "json": …, "form": {…} }`. A relative
  `url` is on that side's service.
- `browser`: a list of actions, as below.
- `capture`: names a value from exactly one source: `{ "url": "/case/(\\d+)/" }` (group 1 of a regular expression on the
  address), `{ "text": { "selector": "#ref", "regex": "Reference: (\\w+)" } }` or `{ "json": "data.id" }` (a dotted path
  into an `http` response).

**Actions** (sign-ins, journeys and `browser` steps), each one of:
- `{ "goto": "/path" }`: a path on that side's service;
- `{ "fill": "#email", "value": "…" }`, `{ "check": "#agree" }`, `{ "select": "#court", "value": "…" }`;
- `{ "click": "#submit" }`: a CSS selector or, when it is not one, a button's or link's name or text on the page;
- `{ "waitFor": ".govuk-panel" }`, and `{ "expect": "h1", "text": "Your account" }`, which fails with a clear message
  when the page is not the one you expected.

**Templates.** Any string may use `{{name}}`: a var, a value an earlier step on the same side captured, or a built-in:
`{{uuid}}` and `{{now}}`, fresh at each use; `{{target}}`, the address of the service the side runs on (the reference's
on the reference side); and `{{secret:<name>}}`, one of the verification's secrets, which `get` names. A name that is
none of these is refused on `put`.

**Each side reaches its own service and nothing else, but for its sign-ins.** A sign-in may also pass through the
verification's `sign_in_origins`, such as AAT IDAM: start it on the service's own sign-in path (`/cft-login`, say),
fill the identity provider's form, and wait for the service's page it lands back on. Anything else that leaves the
service, and a sign-in through a host `sign_in_origins` does not name, cannot be played: say so in your report, with
the sign-in it affects and the host it needs, rather than working round it.

**A secret in `vault_secret_names` is for sign-ins only.** It is a team's test account the hub reads from a Key Vault,
and a run that uses it anywhere else, in a page path, a journey or a set-up step, is refused.

## How to write one that works

1. **Find both services' code** in the workspace (`apps/`): the reference's and the target's routes, templates and
   forms. A page pair is a page of the reference and the page of the target that does its job, which may have another
   path, other query parameters and other field names. Use the real ones; do not guess.
2. **Cover what the verification checks.** `get` gives its `scope`: everything, one ticket's pages, one list type, one
   page or one journey. For a narrowed scope, cover that part well and tag it (`tickets`, `list_type`), so a narrowed
   run finds it.
3. **Pair like with like.** Each pair is the same content on both sides: the same court, the same list, the same
   publication. Seed it in `set_up` when the pages need data, capture its reference, and use the captured value in both
   sides' paths.
4. **Sign in once per kind of user.** A sign-in per role (a verified media user, an admin), each viewed as by the
   pages that need it. Use `{{secret:<name>}}` for the user name and password; tell the owner which secrets you need
   that `get` does not list.
5. **Prefer stable selectors**: `#id`, `[name=field]`, or a button's own text.
6. **Welsh and mobile** only where the service has them and they matter: each locale and viewport is another capture.
7. **Clean up** whatever `set_up` created, so a run leaves the services as it found them.

## Worked example

A reference service with a court's list page, and a new service that serves the same list at another path. The ids,
paths and fields here only show the shape; take the real ones from the services' code.

```json
{
  "vars": { "court": "1", "publication": "00000000-0000-4000-8000-000000000001" },
  "sign_ins": [
    {
      "name": "admin",
      "description": "A system admin, who sees the upload pages",
      "reference": [
        { "goto": "/admin/sign-in" },
        { "fill": "#email", "value": "vr-admin@example.com" },
        { "fill": "#password", "value": "{{secret:admin_password}}" },
        { "click": "Sign in" },
        { "expect": "h1", "text": "Admin dashboard" }
      ],
      "target": [
        { "goto": "/sign-in" },
        { "fill": "[name=email]", "value": "vr-admin@example.com" },
        { "fill": "[name=password]", "value": "{{secret:admin_password}}" },
        { "click": "Continue" },
        { "expect": "h1", "text": "Admin dashboard" }
      ]
    }
  ],
  "pages": [
    { "id": "home", "description": "The start page", "reference": "/", "target": "/", "locales": ["en", "cy"] },
    {
      "id": "court-lists",
      "description": "The lists published for one court",
      "reference": "/summary-of-publications?locationId={{court}}",
      "target": "/summary-of-publications?locationId={{court}}",
      "list_type": "CIVIL_DAILY_CAUSE_LIST"
    },
    { "id": "admin-dashboard", "reference": "/admin-dashboard", "target": "/admin/dashboard", "view_as": "admin" }
  ],
  "journeys": [
    {
      "id": "find-a-court",
      "description": "Search for a court and open its lists",
      "reference": [
        { "goto": "/search" },
        { "checkpoint": "search" },
        { "fill": "#search-input", "value": "Oxford" },
        { "click": "Continue" },
        { "checkpoint": "results" }
      ],
      "target": [
        { "goto": "/search" },
        { "checkpoint": "search" },
        { "fill": "[name=court]", "value": "Oxford" },
        { "click": "Continue" },
        { "checkpoint": "results" }
      ]
    }
  ],
  "files": [
    { "id": "civil-list-pdf", "kind": "pdf", "page": "court-lists", "reference": "/file-publication?artefactId={{publication}}", "target": "/publications/{{publication}}/pdf" }
  ]
}
```

## Finishing

Save with `put`, and `put` again until it is accepted. Then tell the owner the draft is waiting on the Set-up tab,
and report, in plain language:
- what the set-up covers: how many page pairs, journeys and files, and for which part of the services;
- what you could not cover, and why: a page the new service does not have yet, data you could not seed, a sign-in
  through a host `sign_in_origins` does not name, a secret the verification does not hold;
- anything the owner should check before recording the first baseline, such as a page pair you were unsure of.
