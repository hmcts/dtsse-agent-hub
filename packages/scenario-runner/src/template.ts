import { randomUUID } from "node:crypto";

/** The `{{name}}` references of a recipe, as the hub's `scenario-recipe.ts` reads them. */
const REFERENCE = /\{\{\s*([^{}\s][^{}]*?)\s*\}\}/g;

export interface RunInputs {
  target: string;
  signIn: Readonly<Record<string, string>>;
  secrets: Readonly<Record<string, string>>;
}

/**
 * The names a recipe can use: the runner's built-ins, the recipe's declared vars and what earlier steps captured.
 * `uuid` and `now` give a fresh value at each reference.
 */
export class Scope {
  readonly #inputs: RunInputs;
  readonly #values = new Map<string, string>();

  constructor(inputs: RunInputs) {
    this.#inputs = inputs;
  }

  set(name: string, value: string): void {
    this.#values.set(name, value);
  }

  /** Values a run has been given for secrets, for scrubbing from anything it reports. */
  secretValues(): string[] {
    return Object.values(this.#inputs.secrets).filter((value) => value !== "");
  }

  #lookup(name: string): string {
    if (name === "uuid") {
      return randomUUID();
    }
    if (name === "now") {
      return new Date().toISOString();
    }
    if (name === "target") {
      return this.#inputs.target;
    }
    const [kind, ...rest] = name.split(":");
    const key = rest.join(":");
    if (kind === "signIn" && Object.hasOwn(this.#inputs.signIn, key)) {
      return this.#inputs.signIn[key] as string;
    }
    if (kind === "secret" && Object.hasOwn(this.#inputs.secrets, key)) {
      return this.#inputs.secrets[key] as string;
    }
    if (this.#values.has(name)) {
      return this.#values.get(name) as string;
    }
    throw new Error(`{{${name}}} has no value`);
  }

  render(value: string): string {
    return value.replace(REFERENCE, (_whole, name: string) => this.#lookup(name));
  }

  /** `value` with every string inside it rendered, whatever the nesting. */
  renderDeep(value: unknown): unknown {
    if (typeof value === "string") {
      return this.render(value);
    }
    if (Array.isArray(value)) {
      return value.map((item) => this.renderDeep(item));
    }
    if (typeof value === "object" && value !== null) {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, this.renderDeep(item)]));
    }
    return value;
  }

  /** Declared vars in order, each able to use the ones before it. */
  declare(vars: Readonly<Record<string, string>> | undefined): void {
    for (const [name, template] of Object.entries(vars ?? {})) {
      this.#values.set(name, this.render(template));
    }
  }
}

/** `message` with every secret value replaced, so a failure never repeats one back to the hub. */
export function scrub(message: string, secrets: readonly string[]): string {
  return secrets.reduce((text, secret) => text.split(secret).join("***"), message);
}
