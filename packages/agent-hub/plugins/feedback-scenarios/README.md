# The feedback-scenarios plugin

One skill, `feedback-scenarios`, for a conversation the Assistant started to write a prototype feedback project's
scenarios, and a scenario's demo script. It drives `agent-hub feedback scenarios put | get | test | demo-image put`, which act on the project through the pod's own
launch token and only for a project one of the pod's conversations was started for (the "Feedback scenarios from a pod"
section of `docs/agent-api.md`).

The agent hub carries the plugin and puts it on every virtual agent, with nothing to tick, because the conversation that
needs it is started from the team's pages and not chosen by the person.
