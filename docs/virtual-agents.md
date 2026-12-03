# Running virtual agents

Operator reference for the virtual agents the CFT Workspace runs on: the feature flag and its settings, model routes and
credentials, sizes, plugins and web ports, `kubectl` in a pod, and the orchestrator. The HTTP contract between the hub,
the pod and the orchestrator is the Virtual agents section of [`agent-api.md`](agent-api.md); the product overview is
the [README](../README.md).

## The feature flag

Off unless `VIRTUAL_AGENTS_ENABLED=true`. Off, `/assistant` is not found, the hub's retired virtual agent and
credentials addresses go to `/hub`, `/api/virtual/**` and `/api/orchestrator/**` answer 404, launch tokens are not
recognised and the virtual-agent sweep does not run. The chart turns it on for the persistent AAT release, with `ORCHESTRATOR_OIDS` set to `dtsse-agent-hub-orchestrator-aat-mi`, and off for previews and
the `-staging` release.

| Variable | Default | What it is |
| --- | --- | --- |
| `VIRTUAL_AGENTS_ENABLED` | off | `true` turns the feature on |
| `ORCHESTRATOR_OIDS` | none | Comma-separated object ids of the orchestrator's service principals. With none, every orchestrator request answers 503 |
| `ORCHESTRATOR_ROLE` | none | An app role the orchestrator's token must also carry, as `VirtualAgents.Orchestrate`. Unset, the `oid` alone is checked |
| `VIRTUAL_AGENT_IDLE_MINUTES` | `120` | A running, cloning or failed agent with no activity for this long is stopped. A running or cloning one started on a UK weekday before that day's evening stop uses its owner's choice of 1 to 4 hours, or never (the evening stop then bounds it), instead when they have set one under Settings, Start and stop; one started at the weekend or after the stop uses this whatever they chose, as nothing else bounds it. Auto start also pauses for a person who has not used their Assistant for 14 days, and the times it offers are those whose 30-minute window ends by `VIRTUAL_AGENT_EVENING_STOP` |
| `VIRTUAL_AGENT_AWAITING_OWNER_MINUTES` | `30` | An agent waiting for its owner to finish a sign-in or store a credential for this long is stopped |
| `VIRTUAL_AGENT_EVENING_STOP` | `19:00` | UK time, `HH:MM`, at which every virtual agent started before it is stopped, on weekdays |
| `VIRTUAL_AGENT_DISK_TTL_DAYS` | `14` | Days a stopped agent's disk is kept before the orchestrator deletes it |
| `ORCHESTRATOR_LEASE_SECONDS` | `120` | Seconds after its holder's last claim that the orchestrator lease may pass to another cluster |
| `VIRTUAL_AGENT_PUBLIC_DOMAIN` | `preview.platform.hmcts.net` | The domain a reported port's URL is under, as `https://<statefulset_name>-<port>.<domain>`; the orchestrator reads it too |
| `AGENT_HUB_VIEWER_HOST` | none | The viewer's own host, as `agent-hub-viewer.aat.platform.hmcts.net`, which serves each port to its owner off the VPN. It also needs `SESSION_SECRET` and `ENTRA_REDIRECT_URI`, whose origin is where it sends a person to sign in. With none, owners get the VPN URLs alone |
| `VIRTUAL_AGENT_PLUGINS` | none | The plugins an owner can tick, from the workspace marketplace or carried by the pod client in `packages/agent-hub/plugins/` (`welsh`), comma-separated `name` or `name=description`, as `pcs=PCS team workflows,dtsse=DTSSE docs`. A name is lowercase letters, digits and hyphens; any other makes the pages that read it fail. An always-on plugin (`slides`) is never offered, even when named here, since every pod loads it. With none, the Assistant's settings offer no plugins |
| `AI_GATEWAY_APIM_KEY` | none | The HMCTS AI Gateway's APIM subscription key, from the `dtsse` vault, and the whole of what this hub holds about the gateway: `hai` resolves the host, the Entra scope, the `apiKeyHelper` and the model ids in the pod, and this key is the one value it cannot fetch there. Each claim for a running `gateway` agent carries it to the orchestrator, which puts it in that pod and no other. Without it a claim for such an agent is refused, so a deployment with nobody on the gateway needs none |


## Scheduled prompts

A person can set up to 10 prompts on the Assistant's Scheduled page (`/assistant/scheduled`, also in the sidebar's
plus) for their Assistant to run on the weekdays and at the time they choose. The times are auto start's, half hours from
07:30 whose 30-minute window ends by `VIRTUAL_AGENT_EVENING_STOP`. There are no weekend runs, for the same reason as auto start.
A prompt can be free text or a skill's invocation (`/m365:morning-briefing`); the prompt box offers the pod's skills on `/` as the new-chat screen does. The page has two templates
to start from: a daily digest and GitHub issue movements.

A sweep in the hub runs every minute under its own advisory lock (`src/assistant/scheduled-sweep.ts`). It sends a
prompt whose window is open, once per UK day, in a new chat titled after the prompt and the date, as the person. That
wakes their pod, as any message does. A free-text prompt is followed by a note giving the date and when the
prompt last sent its message (the last 24 hours for its first run), so a prompt can ask for "what has changed since
the last run" in words, and saying nobody is watching: answer without asking, and only read and report. A skill's
invocation is sent as it is. A prompt whose window closes without the sweep reaching it is recorded as missed and
not caught up. A run is skipped for a person who has not used their Assistant for 14 days. A scheduled run's chat is
not use until the person answers in it, so scheduled prompts do not keep auto start going either. A run still
starting after 10 minutes is failed, and runs are kept for 30 days. Run now sends one at once and does not count as
that day's run. The pod needs nothing new: the run is an ordinary chat, using the person's own credentials.

## Model routes

Each virtual agent has a model route, set from its owner's sign-in when it is created and passed to its pod as
`AGENT_HUB_MODEL_ROUTE`:

| Route | Who | The model | Credentials it needs |
| --- | --- | --- | --- |
| `gateway` | holders of the `AIGateway.User` app role | Amazon Bedrock through the HMCTS AI Gateway, on the owner's own relayed Azure sign-in | `github`, `azure` |
| `own_licence` | everyone else | the owner's own Claude licence | `github`, `claude` |

There is no third route and no pasted model key anywhere in the hub, on any screen or under any route.

`modelRouteFor` in `src/viewer/identity.ts` is the one place a person's route is decided, so swapping the
`AIGateway.User` app role for a check of the gateway's own Entra group is a change to that function alone.

**The `gateway` route asks the person for no model credential at all.** The gateway authorises them, not a key of
theirs: `hai` writes an `apiKeyHelper` that runs `az account get-access-token` for the gateway's scope as the owner,
and sends that token with the APIM subscription key the hub injects. Its Azure sign-in is therefore `needed` rather
than optional, is what the connections banner asks for, and is the one credential other than GitHub that gates the
Assistant's chat — a pod whose helper has no sign-in to mint from fails every turn.

**`hai` owns this route; the hub passes one value.** The gateway's host, the Entra scope the token is minted for, the
`apiKeyHelper`, the Bedrock switches and the model ids are all resolved by `hai` in the pod, from its own defaults —
the staging gateway and the staging audience, which is what a CFT cluster can reach. The exception is the APIM
subscription key: `hai` reads that from `sps-ai-kv-stg`, a vault with no public endpoint, which a pod can never reach
however well it is authenticated, so `HAI_GATEWAY_APIM_KEY` is how it takes one instead. With the key handed in,
`hai` makes no Key Vault call and no VPN probe and resolves everything else itself. Stage 1 therefore sets
`HAI_ROUTE=ai-gateway` and that one variable, and no `HAI_ENV_READY`: a second copy of the host or the scope here
could only drift from the ones `hai` uses, which is a pod that boots, reports healthy and fails every turn.

**The hub is what is configured with the gateway, not the orchestrator.** It reads `AI_GATEWAY_APIM_KEY` from the
`dtsse` vault and hands it to the orchestrator in each claim for a running agent on that route, the way a launch
token travels into the same pod template. The orchestrator puts it in the pod as `HAI_GATEWAY_APIM_KEY`, and refuses
to build a `gateway` pod it was sent none for; `gatewaySettings` refuses the claim itself when the deployment has no
key, rather than handing out a pod that boots and then fails every turn. Nothing in `cnp-flux-config` has to change
for the route to work; the one step outside this repository is that `apim-subscription-dtsse-ai-gateway-bedrock-swe`
in `sps-ai-kv-stg` has to be copied into the `dtsse` vault as `agent-hub-ai-gateway-apim-key` before the chart ships,
since that vault has no public endpoint and the hub's pods cannot start without a secret the chart names.

The key is one service's rather than one person's, so the orchestrator redacts it by value from every log line and
every apply error it reports for that agent: the API server's refusal of an apply can quote the spec it was given,
and an apply error is stored as the agent's `status_detail` and shown to its owner.

**The gateway's APIM subscription is rate-limited to 30 requests a minute and 1000 a day**, counted across
the key rather than per caller, and every `gateway` pod shares the one key — so the ceiling is the whole route's, not
each person's. Worth sizing a rollout against before adding people to the Entra group.

**Nothing checks the owner's entitlement to the gateway.** The gateway grants its access by assigning an app role
to one Entra group, and a group's assignment only reaches a member's own token, so an owner outside **DTSSE AI
Gateway Bedrock Developer** holds a token the gateway accepts as a token and refuses as an entitlement, with no
credential missing for anything to ask about. Neither stage 1 nor `hai` checks it: the audience the token is minted
for is `hai`'s, and `hai` refuses nobody on an explicit `HAI_ROUTE`. Such an owner gets a pod that boots, reports
healthy, and fails at their first message with whatever `hai` or Claude Code says. **Open:** a check before the pod
starts, either the Graph group check `hai` already makes on its own unset path, or the hub checking the group when it
decides the owner's route.

**The summariser's gateway credential comes from `hai`, as one variable.** The stop-worker's summariser spawns
`claude` itself rather than through `hai` (`packages/agent-hub/src/stop-worker/haiku.ts`), and `claude --settings`
keeps only the last one it is given, so it has to name the `apiKeyHelper` in its own settings. The helper is `hai`'s,
written in `hai`'s own state directory, so `hai` publishes its path into the session as `HAI_API_KEY_HELPER` on that
route and the summariser reads it from there. Nothing here reconstructs the path: a second copy of `hai`'s state-
directory layout is the same drift that naming the gateway host here would be. The variable is set on the
`ai-gateway` route alone and `hai` clears an inherited one on every other, so the `own_licence` route — which has no
helper at all — is unaffected. A pod running a `hai` that does not set the variable loses the summary of a stopping
session, and nothing else.

## Credentials and sign-ins

An Azure sign-in (`azure`) is optional on `own_licence` and needed on `gateway`. It lets Claude run `az` as the owner — pipelines,
environments, AKS, Key Vault and the workspace scripts that fetch secrets with `az` — and gives Jenkins the owner's
Entra object id; nothing else needs it. A pod restores a stored one before Claude starts. With none that works, a
`gateway` pod relays a device code in the background at boot, as it does GitHub's, because there Azure is the model
credential. An `own_licence` pod carries on without Azure and relays no code, and the owner connects it when they want
it: **Connect** on the Azure row of the Assistant's settings (Connections) records the request
(`virtual_agent.azure_sign_in_requested_at`) and restarts the agent, and its new pod, finding the request, relays a
device code in the background while Claude runs. Relaying spends the request. Either way a pod relays one Azure code
per boot, so one that runs out unused is not offered again until the agent next starts, which on `own_licence` also
needs the owner to ask again. There the Assistant raises an ask about Azure only while that code is live.

A Jenkins API token (`jenkins`) is optional on either route: pasted under Connections in the Assistant's settings, it enables an agent's Jenkins
tools, and an agent starts without it. Jenkins also needs Azure connected, because the owner's Entra object id, which
Jenkins keys them on, is read with `az`. Like a GitHub token, only the owner's own virtual agent reads it back.

A Figma personal access token (`figma`) is optional on either route and stands alone: pasted under Connections in the Assistant's settings,
it is checked with Figma when it is saved, and the agent writes it to `.claude/.figma.env` as `FIGMA_PAT=<token>`. The pod's environment
names that file in `FIGMA_ENV_FILE`, and the workspace's Figma scripts read it on every run, so a save or a removal is picked up at
the agent's next start. The person gives the token the read-only `file_content:read`, `file_metadata:read`, `file_versions:read` and `current_user:read` scopes.

An Atlassian sign-in (`atlassian`) is optional too: it gives an agent the Atlassian Teamwork Graph CLI, `twg`, for Jira
and Confluence on hmcts.atlassian.net. It is not pasted: the pod relays a device code to its owner, then saves `twg`'s
sign-in file (`auth-profiles.json` from twg 1.3.9, `auth.conf` before it) without its access tokens, and saves it
again whenever `twg` replaces its refresh token. Any Atlassian account is accepted, and labels the credential; the
owner can have the agent sign in again from the Assistant's settings.

One code lasts five minutes, which is the whole life Atlassian gives it, and the pod offers one. Five minutes is
long enough to go and find the Atlassian sign-in page on another screen and type a code, and that is what the pod
has to buy, because `twg login` has a limit of its own under Atlassian's: twg 1.3.3 waits five minutes for a person
at a terminal and two when it reads its environment as an agent's. The pod therefore runs `twg login` with every
agent-mode trigger taken out of the child's environment — twg needs none of them — and gets the full five minutes.

twg's gate is two parts, and the explicit one runs first. `TWG_AGENT_HOST`, a table of agent hosts it knows by name
(`CLAUDECODE`, `CLAUDE_CODE`, `CURSOR_AGENT`, `CODEX_SANDBOX` and the rest), `AGENT`, `AI_AGENT`,
`TWG_METRICS_SOURCE` and `TWG_AGENT_DEFAULTS` each put it in agent mode on their own, short-circuiting before
anything else. Only if none of them is set does twg scan the whole environment for a name with `AGENT` as a word in
it, bar the ssh and gpg agent sockets, the user-agent strings, `AGENT_RUNTIME` and `AGENT_TRANSCRIPTS`, which the
child therefore keeps; `AGENT_HUB_LAUNCH_TOKEN` and every other
`AGENT_HUB_*` and `VIRTUAL_AGENT_*` variable matches that scan, so leaving the environment alone puts every pod
sign-in in agent mode whatever else it does. All of it is droppable, and `twgAgentModeVars` in
`packages/agent-hub/src/virtual/atlassian.ts` is the list, with the reason it exists beside it.

A code that still runs out unused means the owner is not at their screen, and a second relayed to an empty chair
runs out too while holding the agent in `awaiting_login`, so the pod reports the sign-in expired instead: the
owner's screens say so rather than showing a code that no longer works, and the agent stops reading as waiting for
them. Jira and Confluence are then unconfigured until the agent signs in again, which the owner can ask for under
Connections in the Assistant's settings, and which is a fresh five minutes. A sign-in that breaks rather than running out — the owner refusing it, say
— is reported the same way, and at once.

The pod offers one code, not two, because of the five minutes. `agent-hub jira export` drives this sign-in under a
600-second Bash timeout, and a command killed at that reports nothing and leaves the dead code on the owner's
screen; two five-minute codes need 900 seconds of that budget and one needs 570. One code the owner has time to use
is worth more than two two-minute codes they do not.

The drop list and the five minutes (`TWG_DEVICE_CODE_EXPIRES_S`) are measured against twg 1.3.3. twg prints the
figure itself, as "(300s remaining)", only outside agent mode, so the countdown appearing at all is what says the drop
worked and a spinner with no figure means it did not.

**The pod's twg is not chosen in this repo.** `docker/virtual-agent/Dockerfile` builds on the cft-workspace
devcontainer image, which pins twg itself (`twg_ver`, 1.3.9 at the time of writing), so a new devcontainer changes the
pod's twg with nothing changed here. Whoever bumps `twg_ver` owns re-measuring the gate, and the gate has not been
re-measured on 1.3.9. If the drop list is short on a new version, the code dies at two minutes while the owner's
screen counts down from five: `twgLoginExpired` reads twg's own error code, so the expiry is still reported as an
expiry and the owner is still told the code ran out. Only the clock is wrong.

Each person also has a CLAUDE.md (`claude_md`), edited under Claude.md in the Assistant's settings, which every one of
their virtual agents writes to `~/.claude/CLAUDE.md` before each start of Claude. It is kept in the credentials store
because it may hold private context, and its owner can read it back. With nothing stored a pod gets the default,
"You are running in a pod in Preview and connected via the agent hub."; "Reset to the default" deletes the stored text.

A virtual agent commits as its owner's GitHub profile name and their HMCTS email when it is on their GitHub account,
otherwise their GitHub noreply address. The owner can override either under Git identity in the Assistant's settings (`git_identity`, JSON `{name, email}`);
a pod reads it but cannot change it, and "Go back to the default" deletes it.

## Sizes, plugins and web ports

**Sizes.** An agent is `small` (from 1 CPU, 4–8Gi), `medium` (from 2 CPU, 8–16Gi) or `large` (from 4 CPU, 16–32Gi),
`small` when the Assistant creates it. No size caps CPU: a pod is guaranteed its request and bursts above it, because a session's
bursts want more CPU than the measurements can justify a quota at, and throttling buys latency rather than safety.
Memory keeps its limit, which is the one the kernel enforces by killing. Its owner can change their assistant's size at any time in the Assistant's
settings, and the change bumps `generation` and `pod_generation`, so a running pod is replaced with one at the new
resources and a stopped agent comes back at them. Replacing the pod ends every session on it, which the settings say
before the change is made; the disk is kept. The size also sets how many CFT Workspace conversations the pod runs at
once (`CONVERSATION_SESSIONS`), and the Assistant's settings show each size's cap and memory beside the figures its pod
reports for itself.

**Plugins.** An owner ticks any of the workspace plugins `VIRTUAL_AGENT_PLUGINS` offers, up to 20, under Plugins in
the Assistant's settings. The orchestrator passes the names to the pod as `AGENT_HUB_PLUGINS`, comma-separated, and
`hai` loads each from the checkout with `--plugin-dir`. A plugin the pod client carries in its own `plugins/` directory (`welsh`, `slides`, `m365`, `m365-files`, `feedback-scenarios`, `visual-regression`) is copied onto the pod's disk instead and loaded into each conversation session; see Plugins in [`agent-api.md`](agent-api.md). `slides` is always on, because the Assistant's slides panel, history, editing and builds depend on it, and so are `m365` and `m365-files`, whose opt-in is pressing Connect for Microsoft 365, and `feedback-scenarios` and `visual-regression`, whose skills serve the conversations a feedback project and a visual regression verification start. For `slides`: the settings do not show it, it is never stored (an agent that still has it keeps it until a save changes its ticked plugins, which stores them without it; a save that changes none writes nothing), and every claim adds it to the plugins the orchestrator puts in `AGENT_HUB_PLUGINS`, so a pod loads it whichever client it runs. Adding it bumps no generation, so no running pod is replaced for it: a pod started before the hub added it, on a client that loads it only when it is named, gets it when its StatefulSet is next applied (a restart, a stop and start, a resize or a change of plugins), and until then the hub answers a deck build on it with `restart_needed`, which the page words as restarting the assistant to load the slide tools. A pod shows it is on a client that loads `slides` by itself by claiming the `slides-always-on` client feature. A change bumps `generation` and `pod_generation`, so a running
pod is replaced and the conversation continues; a stopped agent loads them when it next starts. A ticked plugin the hub
no longer offers stays on the agent until its owner unticks it, and is shown as no longer offered; the pod skips any
name its checkout does not have.

**Web ports.** The pod reports the ports it finds listening (`PUT /api/virtual/{id}/ports`), up to 10, 1024–65535; nobody
chooses them. Each one bound beyond loopback is served at `https://<statefulset_name>-<port>.<VIRTUAL_AGENT_PUBLIC_DOMAIN>`
to anyone on the HMCTS VPN; one bound to loopback only cannot be reached from outside the pod. The Assistant's settings list them under Web servers. A
change never restarts the pod: it bumps `generation` but not the `pod_generation` the pod template is stamped with.

**The viewer.** With `AGENT_HUB_VIEWER_HOST` set, every claim carries it as `viewer_host`, the orchestrator gives it to the pod as `VIRTUAL_AGENT_VIEWER_HOST`, and the pod's start-up note tells its agent to give out the viewer URL below rather than the VPN-only ingress one. Turning the viewer on or off therefore replaces each running agent once. Each port is also served at
`https://<AGENT_HUB_VIEWER_HOST>/<virtual agent id>/<port>/` — the link the Assistant's settings give first — which works off the VPN for its owner alone. The hub
forwards each request to the port's VPN URL. A browser without the port's cookie is sent through the hub's `/assistant/ports/<id>/<port>`, which signs
it in if need be and hands back a ticket lasting a minute, swapped for an 8-hour cookie scoped to that port's path.
It is a host of its own so that nothing an agent serves shares the hub's origin and its `ah_session`; the hub never
serves its own pages there. A server that links to its assets from `/` needs telling its base path, which it is sent
as `X-Forwarded-Prefix`, and WebSockets are not forwarded. [`agent-api.md`](agent-api.md#the-viewer) has the detail. In AAT,
Front Door (`azure-platform-terraform`, `environments/stg/stg.tfvars`) and both DNS zones carry the host, and the
chart adds it to the Ingress as `additionalIngressHosts`.

## Client updates

A pod installs the current published client when it boots and keeps it until it is replaced, and each conversation's
session keeps the bridge it started with, so a fix to the client reaches a running assistant only once it restarts.
The hub reads what each client can do from its `client_features` (see Client features in
[`agent-api.md`](agent-api.md#client-features)). Where a running client's claim leaves out something the person would
otherwise be told is working, the Assistant says the assistant needs a restart and links to it in the settings'
Assistant section: a deck build on a pod without `slides-always-on`, and a chat whose session has not claimed
`plain-prompt`, which wraps the person's messages in an `[agent-hub]` envelope and can take them for someone else's.

## Standing in for the orchestrator locally

A pasted sign-in code is sealed under a key derived from `SESSION_SECRET`, so virtual agents need it set, as the viewer
does. Locally, the orchestrator can be stood in for with `X-Dev-Orchestrator: <name>` under `AGENT_AUTH_DISABLED=true`:

```bash
O='X-Dev-Orchestrator: local'
curl -s -XPOST localhost:3000/api/orchestrator/claim -H "$O" -H 'content-type: application/json' -d '{"cluster":"local"}'
```

## kubectl in a pod

A pod has no cluster credential of its own — the pod template mounts no ServiceAccount token and no CA bundle, so
`kubectl` with no kubeconfig falls back to `localhost:8080` — but the image carries `kubectl`, `kubelogin` and `az`,
and the pod holds its owner's own relayed Azure sign-in. That is the whole of what a CFT kubeconfig needs: every user
entry in one is `kubelogin get-token --login azurecli`, which asks the signed-in `az` for a token on each call, and
there is no secret anywhere in the file. So the pod can make its own.

`virtual/kube.ts` does, from `virtual azure-login` whenever a sign-in works, and on demand as `virtual
kube-contexts`. It runs `az aks get-credentials` for the pod's own cluster and both AAT clusters, converts the file
with `kubelogin convert-kubeconfig -l azurecli` — without which `kubectl` would relay a device code nobody is there
to enter — and selects the pod's own cluster.

Which preview cluster is live changes without notice and only one is, so the context cannot be fixed in advance, and
the pod cannot work out where it is for itself, having no API server to ask. The orchestrator passes it as
`AGENT_HUB_CLUSTER` from its own `ORCHESTRATOR_CLUSTER`, and a switchover recreates the pod on the new cluster with
the new name, so the contexts follow it.

An agent gets exactly its owner's access and no more. An owner with no live AKS access gets a kubeconfig that answers
401, which is the ordinary case rather than a failure: the sign-in's exit code is unchanged by it, a refusal comes
back in seconds, and an agent can run `agent-hub virtual kube-contexts` itself once its owner has elevated. Prod is
deliberately not in the list — an agent acting on an elevation its owner took for something else is the thing not to
build. Both AAT clusters are, because a service runs on both and an agent cannot know in advance which holds the pod
it wants, so an unqualified `kubectl` reads preview and AAT needs `--context cft-aat-00-aks` or `-01-aks`.

`az aks get-credentials` makes each cluster it fetches the current context, so the last one fetched — an AAT
cluster — is current until the pod's own is selected. When it cannot be (a pod started before `AGENT_HUB_CLUSTER`
was in its template, or one whose own cluster did not answer), the current context is unset rather than left on
AAT, so an unqualified `kubectl` fails instead of acting on the wrong cluster. A pod picks the variable up the next
time it is started, which the evening stop makes daily.

Nothing yet tells a session the contexts are there; an agent that tries `kubectl` finds it works.

## Orchestrator

`src/orchestrator/`, run as `node dist/cli/orchestrator.js` from the hub's image. It and its pods run in the preview
cluster in the existing `dtsse` namespace, as workload identity `dtsse-agent-hub-orchestrator-aat-mi`
(`infrastructure/orchestrator.tf`, AAT only; its federated credential, on the preview cluster's issuer, is made in
cnp-flux-config). That identity's object id, the `orchestrator_identity_principal_id` output, goes in the hub's
`ORCHESTRATOR_OIDS`.

It manages one kind of object, a StatefulSet per virtual agent, and reads their pods. Every
`ORCHESTRATOR_INTERVAL_SECONDS` it makes one pass:

- **Claim** (`POST /api/orchestrator/claim`) the agents the hub has work for, if this cluster holds the hub's
  orchestrator lease (below), then for each:
  - `running`: apply the StatefulSet `<statefulset_name>` at one replica, with the claim's launch token, or with the
    token the StatefulSet already holds when the claim returns none; report what it sees at once.
  - `stopped`: scale the StatefulSet to zero, which keeps its disk.
  - `stopped` with `delete_disk`, or `deleted`: delete the StatefulSet, which deletes its disk with it.
- **Observe** (`POST …/observed`) the StatefulSet's ready replicas, the pod's phase and why it is not up
  (`CrashLoopBackOff`, `ImagePullBackOff`, `ErrImagePull`, `CreateContainerConfigError`, `OOMKilled`, or
  `Unschedulable` after five minutes without a node), and `disk_deleted` once the StatefulSet is gone. A stopped or
  deleted agent is reported once its pod (and, if asked, its StatefulSet) has gone, and until then the claim is held
  and the agent looked at each pass; if the orchestrator dies, the claim lapses after two minutes and the agent is
  claimed again. A running agent is reported again whenever what is seen changes, until its pod is ready or failing,
  or for 15 minutes.
- **Sweep orphans** on the first pass and every 30th: any StatefulSet labelled
  `app.kubernetes.io/managed-by=agent-hub-orchestrator` that `GET /api/orchestrator/live` does not name is deleted,
  and its disk with it. Nothing is deleted when the hub cannot answer.

**Visual regression runs.** With `VISUAL_REGRESSION_RUNNER_IMAGE` set, each pass also takes the hub's runs
(`src/orchestrator/runs.ts`), after its agents and only while it holds the lease:

- **Claim** (`POST /api/orchestrator/visual-regression-runs/claim`): the hub first ends as `interrupted` any running run
  whose runner has not reported for 15 minutes, on whichever cluster. Then it marks the oldest queued run of each
  verification with none running as running on this cluster, mints each one's token, and answers with those runs and
  every run running on this cluster.
- **Start** each claimed run: apply the Job `visual-regression-<run id>` and record its name
  (`POST …/visual-regression-runs/{runId}/job`). A Job that cannot be applied ends its run as `interrupted`
  (`POST …/{runId}/end`).
- **Settle** each running run by its Job, listed by `app.kubernetes.io/name=visual-regression-runner`. The runner ends
  its own run. The orchestrator ends one only when the runner could not:

  | The Job | The run ends as |
  | --- | --- |
  | gone, two minutes after the claim | `interrupted`, or `cancelled` if a cancel was asked for |
  | failed with `DeadlineExceeded` | `timed-out` |
  | failed for any other reason | `interrupted`, with the reason |
  | complete, with the run still running | `interrupted` |

  A cancelled run's runner stops at the end of its current phase and plays its clean-up. If it is still running ten
  minutes after the cancel, its Job is deleted in the foreground: the pod gets `SIGTERM` and five minutes to stop, and
  the Job stays until the pod has gone.
- **Delete** any active Job whose run the hub no longer has running here.

A Job has one pod, never restarted (`backoffLimit: 0`), with `activeDeadlineSeconds` set to the run's limit. It is
kept for a day after it finishes for its log. The pod runs as uid 10001, the runner image's own user, with no
ServiceAccount token, every capability dropped, a 1Gi in-memory `/dev/shm` for Chromium and an 8Gi `/work`. The run's
token is a plain `RUN_TOKEN` in its environment, as the launch token is in a StatefulSet's, so the orchestrator needs
no access to Secrets. Only this cluster's orchestrator judges this cluster's Jobs, so a switchover leaves a run to finish
where it started.

**Which orchestrator acts.** Preview has two clusters, `cft-preview-00` and `-01`, and during a switchover Flux runs
an orchestrator in both. The active one is whichever holds the hub's orchestrator lease, which every claim renews; it
needs no setting of its own. Any other is on **standby**: the hub gives it nothing to claim, so it reports nothing, and
its liveness answers `200 {"status":"UP","standby":true,"lease_holder":"<cluster>"}` so it is not restarted for being
idle. It logs when it goes on standby or becomes active, and when the holder changes. Its orphan sweep, on the same
schedule, also deletes its labelled StatefulSets for agents whose `cluster` in `live` is another cluster's. When the
lease comes back to it, it behaves as above.

**A switchover** moves agents once the old cluster's orchestrator stops renewing the lease. After
`ORCHESTRATOR_LEASE_SECONDS` (two minutes by default) the new cluster's next claim takes the lease, and with it every
agent meant to be running: each is started on the new cluster on a fresh disk, with a new launch token that shuts the
old pod out at once. The pod restores the owner's GitHub credential and whatever its route needs, and their Azure sign-in if they connected one, from the hub and re-bootstraps
its repos. Uncommitted work and Claude's own session history on the old disk are lost; the conversation the hub
stored stays in the Assistant. Stopped agents are not moved; one that is started again starts on
the new cluster. If the old cluster stays up, its orchestrator, now on standby, deletes the moved agents'
StatefulSets and disks at its next sweep.

**The namespace is shared** with dtsse's PR previews, so the label is what scopes the sweep: the list asks for
`app.kubernetes.io/managed-by=agent-hub-orchestrator` only, and anything returned without it is skipped. Nothing is
changed or deleted by name alone either: before it applies, scales or deletes a StatefulSet, the orchestrator checks
that one of that name is absent or carries both that label and the agent's `agent-hub.hmcts.net/virtual-agent-id`, and
otherwise leaves it and logs an error.

One agent's failure is logged and the pass goes on. Agents are taken one at a time. Every log line goes through one
logger, as a JSON object per line on stdout with line breaks removed from every string, so text from the hub, the API
server or the environment cannot forge a line. Launch tokens and StatefulSet specs are never logged.

**The pod.** The preview cluster's Gatekeeper refuses bare pods, hence the StatefulSet, labelled
`app.kubernetes.io/name: virtual-agent`, `app.kubernetes.io/managed-by: agent-hub-orchestrator` and
`agent-hub.hmcts.net/virtual-agent-id`. The pod runs `virtual-agent-boot` from `VIRTUAL_AGENT_IMAGE` as uid 1000 under
the namespace's `default` ServiceAccount, with no ServiceAccount token mounted and no workload identity, every
capability dropped, the CPU request and memory of its size — no CPU limit — and 2–10Gi of ephemeral storage.
`VIRTUAL_AGENT_HOST_ALIASES` become
the pod's `hostAliases`.

**The image.** `docker/virtual-agent/Dockerfile` is the image a pod is meant to run:
`hmctsprod.azurecr.io/cft-workspace/devcontainer` with `@hmcts-cft/agent-hub` installed globally and both its bins
linked into `/usr/local/bin`, where the kubelet finds `virtual-agent-boot` having no shell to source nvm with. It
changes nothing else — the user, `HOME`, node, tmux, git, gh and curl are all the devcontainer's, and the pod depends
on them. `.github/workflows/publish-virtual-agent-image.yml` publishes it to `hmctsprod.azurecr.io/dtsse/virtual-agent`
for linux/amd64 after a client release succeeds on master, uncached so that every build reaches the feed, tagged
`latest`, `<sha7>` and `prod-<sha7>-<UTC timestamp>`, the last being the one Flux selects on, by the timestamp the
automation overlay's pattern extracts from it. Every path through that workflow requires
master, because the repository's federated identity is only trusted for master and for pull requests. A change to the
image is built on its pull request without being pushed, and both that build and the pushed image must pass
`.github/scripts/assert-virtual-agent-image.sh`: `virtual-agent-boot` has to run under the kubelet's PATH and fail for
its own missing `AGENT_HUB_URL` rather than for a missing interpreter, and both bins have to link into nvm's tree.
Which client version a build baked in is in its
log, or `npm ls -g --depth=0 @hmcts-cft/agent-hub` inside the image. `VIRTUAL_AGENT_IMAGE` is pinned by digest in
cnp-flux-config and points at it. A pin moving there is not the whole story: the orchestrator reads
`VIRTUAL_AGENT_IMAGE` from its own environment, so a pod created before that deployment has rolled is still given the
previous image, and `kubectl -n <namespace> get deploy dtsse-agent-hub-orchestrator -o jsonpath` on that variable is
what says which image the next pod will get.

**What that image has to provide.** The orchestrator only takes a digest and names no image, so this is the contract
rather than a description of one build of it:

| The image must | Because |
| --- | --- |
| have `virtual-agent-boot` on the image's `PATH`, as a `/usr/local/bin` symlink | it is the container's `command`, and the kubelet resolves that with no shell, against the image's own `PATH`. npm installs it into nvm's version-specific bin directory, which only a shell that has sourced `nvm.sh` can see. `agent-hub` is linked beside it for convenience, not necessity, and does not work from a shell-less `PATH` at all: it needs node and, unlike boot, carries no `load_node` |
| have `node` and `npm`, reachable by sourcing `$NVM_DIR/nvm.sh` | `virtual-agent-boot` sources it to upgrade the client; stage 1 refuses to start without either. The base installs nvm with `PROFILE=/dev/null` and sources it from `.bashrc` and `.zshrc` alone, so a login shell has no node either — which is what makes `kubectl exec` into a pod need `. "$HOME/.nvm/nvm.sh"` first |
| have `jq`, `tmux`, `git`, `gh` and `curl` | boot builds every status body with `jq -cn` under `set -euo pipefail`, so without it a pod aborts at its first report and crash-loops having told the hub nothing; it clones over HTTPS with `gh`'s token and reports with `curl`, and stage 1 runs each session in tmux |
| have the Azure CLI | the client shells out to `az` to restore the owner's stored sign-in, for the device-code sign-in they ask for and the token it caches (`src/virtual/azure-login.ts`), and for the object id Jenkins needs. Azure is optional, so stage 1 starts Claude without it — without `az` an agent runs with Azure and Jenkins unconfigured rather than failing |
| have Claude Code and `hai` | `hai` execs `claude` by bare name, and stage 1 installs `hai` itself only while the image does not carry it. `twg` is the one genuinely optional tool: stage 1 skips the Atlassian sign-in without it |
| use `/home/hmcts` as `$HOME` | the pod's volume mounts are hardcoded to it: `~/.claude`, `~/.azure` and `~/.config/gh`. `~/.claude` is a mount from the PVC, so a session's status and `enabled` files outlive the pod |
| own `$HOME`, `$NVM_DIR` and npm's global prefix as uid and gid 1000 | the pod sets `runAsUser`, `runAsGroup` and `fsGroup` to 1000, which override whatever the image's `USER` says — so an image expecting root still starts, and the failure is `EACCES` when boot's `npm install -g` writes to a prefix it does not own. `runAsUser` is also what makes a named `USER` acceptable: given only a name, the kubelet cannot prove the user is not root and refuses a pod asking for `runAsNonRoot` |

Nothing else is the image's business. The split worth stating, because it is not obvious from either repository: **this
repository owns whatever a pod needs before the workspace is cloned, and the workspace owns whatever can change with
it.** So the image, the container command, the two `HAI_*` markers and stage 1 itself are all here, while populating
the clones — `scripts/bootstrap`, `scripts/sync` and the `apps/`, `libs/` and `platops/` layout — stays
cft-workspace's, reached through the `prepare-workspace.sh` hook stage 1 calls and reported back through
`repos-state`.

**The client the pod boots on.** `virtual-agent-boot` installs `@hmcts-cft/agent-hub@latest` over the one its image
carries before handing over to stage 1, `virtual-agent/entrypoint.sh` in that same package, so a client release
reaches both the client and the pod runtime without an image rebuild and a digest bump. It is never fatal: a pod whose feed is unreachable boots on the image's copy, and logs which version
it ended up on either way. To hold a pod on that copy deliberately, set `VIRTUAL_AGENT_SKIP_CLIENT_UPGRADE=true` on its
StatefulSet with `kubectl set env` — the pod's environment is a fixed list with no pass-through, and the next apply of
the StatefulSet drops it again.

**The launch token** is a plain `AGENT_HUB_LAUNCH_TOKEN` value in the pod template, so the orchestrator needs no
access to Secrets. Anyone who can read StatefulSets in the namespace can read it: the same people who can exec into
the pod, and it works only for that one agent, and only while the agent is meant to be running. The template carries
the claim's generation, so a newly minted token rolls the pod.

**The disk** is the claim template `work`, so its PVC is `work-<statefulset_name>-0` (the hub's `pvc_name`), mounted at
`/workspace` and `/home/hmcts/.claude`; `~/.azure` and `~/.config/gh` are 64Mi in-memory volumes. The StatefulSet's
`persistentVolumeClaimRetentionPolicy` is `whenDeleted: Delete, whenScaled: Retain`: stopping keeps the disk, deleting
the StatefulSet deletes it, and starting an agent whose disk was deleted makes a new StatefulSet and a fresh disk. The
orchestrator never reads or deletes a PVC itself; it reports the disk deleted once the StatefulSet is gone, trusting
the policy. A claim template cannot change once made, so an existing agent keeps the disk size and class it was
created with.

**Liveness.** An HTTP server on `ORCHESTRATOR_PORT` answers `/health`, `/health/liveness` and `/health/readiness`
with `200 {"status":"UP"}` while a pass has claimed successfully within the last three intervals, and `503` otherwise,
so an orchestrator that cannot reach the hub or the API server is restarted. A claim that puts it on standby counts as
successful.

**Stopping.** `SIGTERM` finishes the current pass and exits 0.

| Variable | Default | What it is |
| --- | --- | --- |
| `VIRTUAL_AGENT_IMAGE` | required | The virtual-agent image, pinned by digest (`<registry>/<repository>@sha256:<digest>`) |
| `ORCHESTRATOR_CLUSTER` | required | The cluster's name, sent with each claim and passed on to the pods as `AGENT_HUB_CLUSTER`, as `cft-preview-00` |
| `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_FEDERATED_TOKEN_FILE` | set by workload identity | The orchestrator's identity; `AZURE_TENANT_ID` is passed on to the pods |
| `AGENT_HUB_URL` | `https://agent-hub.aat.platform.hmcts.net` | The hub the orchestrator calls |
| `AGENT_HUB_AUDIENCE` | `api://dtsse-agent-hub` | The hub's Application ID URI; the token is asked for `<it>/.default` |
| `VIRTUAL_AGENT_HUB_URL` | `AGENT_HUB_URL` | The hub the pods call |
| `VIRTUAL_AGENT_SERVICE_ACCOUNT` | `default` | The pods' ServiceAccount; its token is never mounted |
| `VIRTUAL_AGENT_DISK_SIZE` | `32Gi` | Each new agent's disk |
| `VIRTUAL_AGENT_STORAGE_CLASS` | the cluster's default | Each new agent's disk's storage class |
| `VIRTUAL_AGENT_HOST_ALIASES` | none | Comma-separated `host=ip` pairs added to every pod's `/etc/hosts`, as `build.hmcts.net=10.10.73.250`: preview DNS resolves `build.hmcts.net` to its Entra application proxy, which needs an interactive sign-in, while its private address answers from preview. Set in Flux |
| `VIRTUAL_AGENT_PUBLIC_DOMAIN` | `preview.platform.hmcts.net` | The domain of each reported port's Ingress host, also given to the pod; preview's external-dns makes the records |
| `ORCHESTRATOR_INTERVAL_SECONDS` | `10` | Seconds between passes |
| `ORCHESTRATOR_PORT` | `8080` | The health server's port |
| `VISUAL_REGRESSION_RUNNER_IMAGE` | none | The visual regression runner's image, pinned by digest. Unset, the orchestrator claims no runs |
| `VISUAL_REGRESSION_HUB_URL` | `VIRTUAL_AGENT_HUB_URL` | The hub the runners call |
| `VISUAL_REGRESSION_ALLOW_PRIVATE_TARGETS` | `false` | `true` lets runners reach services on private addresses, which HMCTS test environments have from inside the cluster |

The namespace is the ServiceAccount's own, from `/var/run/secrets/kubernetes.io/serviceaccount/namespace`; nothing
assumes it is `dtsse` or that it is the orchestrator's alone. A missing or invalid variable stops it at startup with
every problem in one line.

**RBAC**, a Role in `dtsse` (a Role, not a ClusterRole: it reaches nothing outside the namespace), and nothing else:

| API group | Resource | Verbs |
| --- | --- | --- |
| `apps` | `statefulsets` | `get`, `list`, `create`, `patch`, `delete` |
| `""` | `pods` | `get`, `list` |
| `""` | `services` | `get`, `list`, `create`, `patch`, `delete` |
| `networking.k8s.io` | `ingresses` | `get`, `list`, `create`, `patch`, `delete` |
| `batch` | `jobs` | `get`, `list`, `create`, `patch`, `delete` |

Applies are server-side (`fieldManager=agent-hub-orchestrator`, `force=true`), so `create` is needed alongside
`patch`; scaling is a merge patch of the StatefulSet itself, not its `scale` subresource. The StatefulSet controller,
not the orchestrator, creates and deletes the PVCs.

**Web ports.** While an agent's pod reports ports and it is not deleted, the orchestrator applies a ClusterIP Service named
as its StatefulSet, selecting its pod by `agent-hub.hmcts.net/virtual-agent-id`, with one port per reported port, and an
Ingress of the same name (`ingressClassName: traefik`, `traefik.ingress.kubernetes.io/router.tls: "true"`) with one
rule per port, host `<statefulset_name>-<port>.<VIRTUAL_AGENT_PUBLIC_DOMAIN>`, path `/` to the Service on that port.
Both are labelled as the StatefulSet and checked the same way before any write, and deleted, Ingress first, once it
reports none (stopping clears its ports) or is deleted. The orphan sweep covers labelled Services and Ingresses as it
does StatefulSets. A claim that mints no launch token for a running agent whose StatefulSet already has one replica
stamped with the claim's `pod_generation` leaves the StatefulSet alone, so a change of ports never rolls the pod.

