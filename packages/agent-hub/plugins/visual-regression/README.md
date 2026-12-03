# The visual-regression plugin

One skill, `visual-regression-setup`, for a conversation the Assistant started to draft a visual regression
verification's set-up. It drives `agent-hub visual-regression setup get | put`, which act on the verification through
the pod's own launch token, as its owner, and only for the verification the conversation was started for (the "Visual
regression set-ups from a pod" section of `docs/agent-api.md`).

The agent hub carries the plugin and puts it on every virtual agent, with nothing to tick, because the conversation that
needs it is started from the verification's Set-up tab and not chosen by the person.
