import { randomUUID } from "node:crypto";

/** The `{{name}}` references of a recipe, as the hub's `scenario-recipe.ts` reads them. */
const REFERENCE = /\{\{\s*([^{}\s][^{}]*?)\s*\}\}/g;

export interface RunInputs {
  target: string;
  signIn: Readonly<Record<string, string>>;
  secrets: Readonly<Record<string, string>>;
}

export interface Scope {
  set(name: string, value: string): void;
  /** Values a run has been given for secrets, for scrubbing from anything it reports. */
  secretValues(): string[];
  render(value: string): string;
  /** `value` with every string inside it rendered, whatever the nesting. */
  renderDeep(value: unknown): unknown;
  /** Declared vars in order, each able to use the ones before it. */
  declare(vars: Readonly<Record<string, string>> | undefined): void;
}

/**
 * The names a recipe can use: the runner's built-ins, the recipe's declared vars and what earlier steps captured.
 * `uuid` and `now` give a fresh value at each reference.
 */
export function createScope(inputs: RunInputs): Scope {
  const values = new Map<string, string>();

  function lookup(name: string): string {
    if (name === "uuid") {
      return randomUUID();
    }
    if (name === "now") {
      return new Date().toISOString();
    }
    if (name === "target") {
      return inputs.target;
    }
    const [kind, ...rest] = name.split(":");
    const key = rest.join(":");
    if (kind === "signIn" && Object.hasOwn(inputs.signIn, key)) {
      return inputs.signIn[key] as string;
    }
    if (kind === "secret" && Object.hasOwn(inputs.secrets, key)) {
      return inputs.secrets[key] as string;
    }
    if (values.has(name)) {
      return values.get(name) as string;
    }
    throw new Error(`{{${name}}} has no value`);
  }

  function render(value: string): string {
    return value.replace(REFERENCE, (_whole, name: string) => lookup(name));
  }

  function renderDeep(value: unknown): unknown {
    if (typeof value === "string") {
      return render(value);
    }
    if (Array.isArray(value)) {
      return value.map((item) => renderDeep(item));
    }
    if (typeof value === "object" && value !== null) {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, renderDeep(item)]));
    }
    return value;
  }

  return {
    set: (name, value) => {
      values.set(name, value);
    },
    secretValues: () => Object.values(inputs.secrets).filter((value) => value !== ""),
    render,
    renderDeep,
    declare: (vars) => {
      for (const [name, template] of Object.entries(vars ?? {})) {
        values.set(name, render(template));
      }
    }
  };
}

/** `message` with every secret value replaced, so a failure never repeats one back to the hub. */
export function scrub(message: string, secrets: readonly string[]): string {
  return secrets.reduce((text, secret) => text.split(secret).join("***"), message);
}
