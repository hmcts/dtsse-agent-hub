"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { DANGER, FIELD, PRIMARY, plural, SECONDARY, when } from "@/components/feedback/dev/look";
import { call, SaveMessage } from "@/components/feedback/dev/parts";
import type { SecretView, SetupDraftView, SetupView } from "@/visual-regression/setup-store";
import type { VaultChoice } from "@/visual-regression/vault-secrets";
import type { ActionResult } from "@/web/action";
import { STARTER_SETUP } from "./look";

export interface SetupActions {
  saveSetup: (input: { verificationId: unknown; setup: unknown; fromDraft?: unknown }) => Promise<ActionResult<{ setup: SetupView }>>;
  discardDraft: (input: { verificationId: unknown; savedAt: unknown }) => Promise<ActionResult<object>>;
  setSecret: (input: { verificationId: unknown; name: unknown; value: unknown }) => Promise<ActionResult<{ secrets: SecretView[] }>>;
  setVaultSecret: (input: { verificationId: unknown; name: unknown; vault: unknown; secret: unknown }) => Promise<ActionResult<{ secrets: SecretView[] }>>;
  clearSecret: (input: { verificationId: unknown; name: unknown }) => Promise<ActionResult<{ secrets: SecretView[] }>>;
  draftSetup: (input: { verificationId: unknown; notes: unknown }) => Promise<ActionResult<{ id: string }>>;
}

function counts(setup: SetupView["setup"]): string {
  const pages = setup.pages?.length ?? 0;
  const journeys = setup.journeys?.length ?? 0;
  const files = setup.files?.length ?? 0;
  const signIns = setup.sign_ins?.length ?? 0;
  return [plural(pages, "page pair"), plural(journeys, "journey"), plural(files, "file"), plural(signIns, "sign-in")].join(", ");
}

/**
 * What a run plays and captures, saved as numbered versions so each run records the one it used. The owner edits it
 * as JSON, reviews what the Assistant drafts before any run uses it, and sets its secrets, whose values are never shown
 * again; the team reads it.
 */
export function SetupTab({
  verificationId,
  setup,
  draft,
  secrets,
  vault,
  owner,
  actions
}: Readonly<{
  verificationId: string;
  setup: SetupView | null;
  draft: SetupDraftView | null;
  secrets: SecretView[];
  vault: VaultChoice;
  owner: boolean;
  actions: SetupActions;
}>) {
  return (
    <div className="flex flex-col gap-8">
      <section aria-labelledby="setup-heading" className="flex flex-col gap-3">
        <h2 id="setup-heading" className="text-[15px] font-semibold">
          Set-up
        </h2>
        {setup === null ? (
          <p className="text-[13px] text-asst-muted">
            {owner ? "There is no set-up yet. Save one before the first run." : "There is no set-up yet. The owner saves one before the first run."}
          </p>
        ) : (
          <p className="text-[13px] text-asst-body">
            Version {setup.version}, saved by {setup.savedBy.name} <time dateTime={setup.savedAt}>{when(setup.savedAt)}</time>: {counts(setup.setup)}.
          </p>
        )}
        {owner ? <Draft verificationId={verificationId} hasSetup={setup !== null} actions={actions} /> : null}
        {owner ? (
          // Keyed by version, so a version saved elsewhere replaces the text being edited.
          <SetupEditor key={setup?.version ?? 0} verificationId={verificationId} setup={setup} draft={draft} actions={actions} />
        ) : (
          <SetupText setup={setup} />
        )}
      </section>
      <Secrets verificationId={verificationId} secrets={secrets} vault={vault} owner={owner} actions={actions} />
    </div>
  );
}

/** Starts a conversation in which the owner's Assistant drafts the set-up, for the owner to review and save. */
function Draft({ verificationId, hasSetup, actions }: Readonly<{ verificationId: string; hasSetup: boolean; actions: SetupActions }>) {
  const router = useRouter();
  const id = useId();
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function draft(): Promise<void> {
    setBusy(true);
    setError(null);
    const result = await call(() => actions.draftSetup({ verificationId, notes }));
    if (result.ok) {
      router.push(`/assistant/${result.id}`);
      return;
    }
    setBusy(false);
    setError(result.error);
  }

  return (
    <details className="rounded-xl border border-asst-line px-4 py-3">
      <summary className="cursor-pointer text-[13px] font-semibold">{hasSetup ? "Ask the Assistant to improve it" : "Ask the Assistant to draft it"}</summary>
      <form
        method="post"
        noValidate
        className="mt-3 flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void draft();
        }}
      >
        <p className="text-[13px] text-asst-muted">
          Your Assistant reads both services' code and writes the set-up. It saves it here as a draft, which no run uses until you review it and save it.
        </p>
        <label htmlFor={`${id}-notes`} className="text-[13px]">
          Notes for the Assistant (optional)
        </label>
        <p id={`${id}-notes-hint`} className="text-[13px] text-asst-muted">
          Which pages, journeys or files matter most, and which test accounts to sign in as.
        </p>
        <textarea
          id={`${id}-notes`}
          aria-describedby={`${id}-notes-hint`}
          value={notes}
          rows={4}
          onChange={(event) => setNotes(event.target.value)}
          className={FIELD}
        />
        <div>
          <button type="submit" className={SECONDARY} disabled={busy} aria-busy={busy}>
            Start the conversation
          </button>
        </div>
        {error === null ? null : (
          <p role="alert" className="text-[13px] text-asst-error">
            {error}
          </p>
        )}
      </form>
    </details>
  );
}

/**
 * The owner's editor. The Assistant's draft is offered above it: reviewing it puts it in the editor, and saving from
 * there settles that draft. A draft the Assistant saves meanwhile is offered in its place, and is kept.
 */
function SetupEditor({
  verificationId,
  setup,
  draft,
  actions
}: Readonly<{ verificationId: string; setup: SetupView | null; draft: SetupDraftView | null; actions: SetupActions }>) {
  const router = useRouter();
  const id = useId();
  const [text, setText] = useState(JSON.stringify(setup?.setup ?? STARTER_SETUP, null, 2));
  const [fromDraft, setFromDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  function review(shown: SetupDraftView): void {
    setText(JSON.stringify(shown.setup, null, 2));
    setFromDraft(shown.savedAt);
    setMessage(null);
  }

  async function discard(shown: SetupDraftView): Promise<void> {
    setBusy(true);
    setMessage(null);
    const result = await call(() => actions.discardDraft({ verificationId, savedAt: shown.savedAt }));
    setBusy(false);
    if (result.ok) {
      setFromDraft(null);
      router.refresh();
    } else {
      setMessage({ ok: false, text: result.error });
    }
  }

  async function save(): Promise<void> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      setMessage({ ok: false, text: `The set-up is not JSON: ${error instanceof Error ? error.message : String(error)}` });
      return;
    }
    setBusy(true);
    setMessage(null);
    const result = await call(() => actions.saveSetup({ verificationId, setup: parsed, fromDraft }));
    setBusy(false);
    setMessage(result.ok ? { ok: true, text: `Saved as version ${result.setup.version}.` } : { ok: false, text: result.error });
    if (result.ok) {
      router.refresh();
    }
  }

  return (
    <form
      method="post"
      noValidate
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      {draft === null ? null : (
        <DraftReview draft={draft} reviewing={fromDraft === draft.savedAt} busy={busy} onReview={() => review(draft)} onDiscard={() => void discard(draft)} />
      )}
      <label htmlFor={`${id}-setup`} className="text-[13px]">
        Set-up, as JSON
      </label>
      <p id={`${id}-hint`} className="text-[13px] text-asst-muted">
        Sign-ins, set-up and clean-up steps for each service, the pages that pair up, journeys and files. Write a secret as <code>{"{{secret:name}}"}</code>.
        Saving makes a new version; runs already queued keep the one they started with.
      </p>
      <textarea
        id={`${id}-setup`}
        aria-describedby={`${id}-hint`}
        value={text}
        spellCheck={false}
        rows={24}
        onChange={(event) => setText(event.target.value)}
        className={`${FIELD} font-mono text-[12px]`}
      />
      <div>
        <button type="submit" className={PRIMARY} disabled={busy}>
          Save set-up
        </button>
      </div>
      {message?.ok === false ? (
        <p role="alert" className="whitespace-pre-line text-[13px] text-asst-error">
          {message.text}
        </p>
      ) : (
        <SaveMessage message={message} />
      )}
    </form>
  );
}

/** The Assistant's draft, which no run uses until the owner reviews it in the editor and saves it, or discards it. */
function DraftReview({
  draft,
  reviewing,
  busy,
  onReview,
  onDiscard
}: Readonly<{ draft: SetupDraftView; reviewing: boolean; busy: boolean; onReview: () => void; onDiscard: () => void }>) {
  const id = useId();
  return (
    <section aria-labelledby={`${id}-heading`} className="flex flex-col gap-2 rounded-xl border border-asst-accent-line px-4 py-3 text-[13px]">
      <h3 id={`${id}-heading`} className="font-semibold">
        The Assistant's draft
      </h3>
      <p className="text-pretty text-asst-body">
        Saved <time dateTime={draft.savedAt}>{when(draft.savedAt)}</time>: {counts(draft.setup)}. No run uses it until you save it.
        {draft.conversationId === null ? null : (
          <>
            {" "}
            <Link href={`/assistant/${draft.conversationId}`} className="underline">
              Open its conversation
            </Link>
          </>
        )}
      </p>
      {reviewing ? (
        <p className="text-asst-muted">It is in the editor below. Check it, change anything that is wrong, then save it as the next version.</p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={SECONDARY} disabled={busy} onClick={onReview}>
          {reviewing ? "Put the draft back in the editor" : "Review the draft"}
        </button>
        <button type="button" className={DANGER} disabled={busy} onClick={onDiscard}>
          Discard the draft
        </button>
      </div>
    </section>
  );
}

/** The set-up as its team reads it, or nothing before the first is saved. */
function SetupText({ setup }: Readonly<{ setup: SetupView | null }>) {
  if (setup === null) {
    return null;
  }
  return (
    <pre className="max-h-[480px] overflow-auto rounded-lg border border-asst-line bg-asst-field p-3 text-[12px]">{JSON.stringify(setup.setup, null, 2)}</pre>
  );
}

function sourceText(source: SecretView["source"]): string | null {
  return source === null ? null : `from Key Vault ${source.vault}/${source.secret}`;
}

type Kind = "value" | "vault";

/**
 * The secrets the set-up names as `{{secret:<name>}}`. Each holds a value the owner enters, which is never shown again,
 * or reads one of the Key Vault secrets the hub offers, such as a team's AAT test account, when a run starts: only a
 * sign-in may use one of those, on the hosts the hub allows it.
 */
function Secrets({
  verificationId,
  secrets,
  vault,
  owner,
  actions
}: Readonly<{ verificationId: string; secrets: SecretView[]; vault: VaultChoice; owner: boolean; actions: SetupActions }>) {
  const router = useRouter();
  const id = useId();
  const offered = vault.ok ? vault.offered : [];
  const [kind, setKind] = useState<Kind>("value");
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [chosen, setChosen] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  // The action's answer until the refreshed page's arrives, which is a new array.
  const [answered, setAnswered] = useState<{ secrets: SecretView[]; over: SecretView[] } | null>(null);
  const shown = answered !== null && answered.over === secrets ? answered.secrets : secrets;

  function done(result: ActionResult<{ secrets: SecretView[] }>, text: string): void {
    setBusy(false);
    setMessage(result.ok ? { ok: true, text } : { ok: false, text: result.error });
    if (result.ok) {
      setAnswered({ secrets: result.secrets, over: secrets });
      router.refresh();
    }
  }

  async function add(): Promise<void> {
    setBusy(true);
    const ref = offered[Number(chosen)];
    if (kind === "vault" && ref === undefined) {
      setBusy(false);
      setMessage({ ok: false, text: "Choose the Key Vault secret it reads." });
      return;
    }
    const result =
      kind === "vault" && ref !== undefined
        ? await call(() => actions.setVaultSecret({ verificationId, name: name.trim(), vault: ref.vault, secret: ref.secret }))
        : await call(() => actions.setSecret({ verificationId, name: name.trim(), value }));
    if (result.ok) {
      setName("");
      setValue("");
      setChosen("");
    }
    done(result, `Secret ${name.trim()} saved.`);
  }

  return (
    <section aria-labelledby={`${id}-heading`} className="flex flex-col gap-3">
      <h2 id={`${id}-heading`} className="text-[15px] font-semibold">
        Secrets
      </h2>
      {shown.length === 0 ? (
        <p className="text-[13px] text-asst-muted">No secrets.</p>
      ) : (
        <ul className="flex flex-col gap-1 text-[13px]">
          {shown.map((secret) => (
            <li key={secret.name} className="flex flex-wrap items-center gap-3">
              <code>{secret.name}</code>
              {secret.source === null ? null : <span className="text-asst-muted">{sourceText(secret.source)}</span>}
              {owner ? (
                <button
                  type="button"
                  className={DANGER}
                  disabled={busy}
                  aria-label={`Remove ${secret.name}`}
                  onClick={() => {
                    setBusy(true);
                    void call(() => actions.clearSecret({ verificationId, name: secret.name })).then((result) =>
                      done(result, `Secret ${secret.name} removed.`)
                    );
                  }}
                >
                  Remove
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {owner ? (
        <form
          method="post"
          noValidate
          className="flex max-w-md flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void add();
          }}
        >
          <div className="flex flex-col gap-1 text-[13px]">
            <label htmlFor={`${id}-name`}>Name</label>
            <input id={`${id}-name`} value={name} autoComplete="off" onChange={(event) => setName(event.target.value)} className={FIELD} />
          </div>
          {offered.length > 0 ? (
            <fieldset className="flex flex-col gap-1 text-[13px]">
              <legend className="mb-1">Where its value comes from</legend>
              <div className="flex items-center gap-2">
                <input id={`${id}-kind-value`} type="radio" name={`${id}-kind`} checked={kind === "value"} onChange={() => setKind("value")} />
                <label htmlFor={`${id}-kind-value`}>A value you enter</label>
              </div>
              <div className="flex items-center gap-2">
                <input id={`${id}-kind-vault`} type="radio" name={`${id}-kind`} checked={kind === "vault"} onChange={() => setKind("vault")} />
                <label htmlFor={`${id}-kind-vault`}>A Key Vault secret this hub reads when a run starts</label>
              </div>
            </fieldset>
          ) : null}
          {kind === "vault" && offered.length > 0 ? (
            <div className="flex flex-col gap-1 text-[13px]">
              <label htmlFor={`${id}-vault`}>Key Vault secret</label>
              <p id={`${id}-vault-hint`} className="text-xs text-asst-faint">
                Only a sign-in may use it, and only when the service it signs in to and the sign-in services are hosts the hub allows it on.
              </p>
              <select
                id={`${id}-vault`}
                value={chosen}
                aria-describedby={`${id}-vault-hint`}
                onChange={(event) => setChosen(event.target.value)}
                className={FIELD}
              >
                <option value="">Choose a secret</option>
                {offered.map((ref, index) => (
                  <option key={`${ref.vault}/${ref.secret}`} value={String(index)}>
                    {ref.vault}/{ref.secret}
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <div className="flex flex-col gap-1 text-[13px]">
              <label htmlFor={`${id}-value`}>Value</label>
              <input
                id={`${id}-value`}
                type="password"
                value={value}
                autoComplete="new-password"
                onChange={(event) => setValue(event.target.value)}
                className={FIELD}
              />
            </div>
          )}
          <div>
            <button type="submit" className={SECONDARY} disabled={busy}>
              Save secret
            </button>
          </div>
        </form>
      ) : null}
      {vault.ok ? null : <p className="text-[13px] text-asst-muted">Key Vault secrets are not available: {vault.error}</p>}
      <SaveMessage message={message?.ok === true ? message : null} />
      {message?.ok === false ? (
        <p role="alert" className="text-[13px] text-asst-error">
          {message.text}
        </p>
      ) : null}
    </section>
  );
}
