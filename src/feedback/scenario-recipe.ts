/**
 * The `{{name}}` templating of a scenario's recipe, and the check that every name it uses is one the recipe defines.
 * Pure, so the schema, the editor and the runner all read a recipe the same way.
 */

const REFERENCE = /\{\{\s*([^{}\s][^{}]*?)\s*\}\}/g;

export const VAR_NAME = /^[A-Za-z][A-Za-z0-9_]*$/;

const FIXED_BUILTINS: ReadonlySet<string> = new Set(["uuid", "now", "target"]);
const PARAMETERISED_BUILTIN = /^(?:signIn:[A-Za-z0-9_.-]+(?::\d+)?|secret:[A-Za-z0-9_.-]+)$/;

/** Whether `name` is supplied by the runner rather than declared by the recipe. */
export function isBuiltin(name: string): boolean {
  return FIXED_BUILTINS.has(name) || PARAMETERISED_BUILTIN.test(name);
}

/** The names a string refers to, in order, repeats included. */
export function referencedNames(value: string): string[] {
  return [...value.matchAll(REFERENCE)].map((match) => match[1] as string);
}

/** `value` with each `{{name}}` replaced by `vars[name]`; a name `vars` does not hold throws. */
export function renderTemplate(value: string, vars: Readonly<Record<string, string>>): string {
  return value.replace(REFERENCE, (_whole, name: string) => {
    if (!Object.hasOwn(vars, name)) {
      throw new Error(`{{${name}}} is not defined`);
    }
    return vars[name] as string;
  });
}

/** One `{{name}}` in a recipe, where it is and the step it is in (null for the vars and the start path). */
export interface TemplateUse {
  name: string;
  path: string;
  step: number | null;
}

interface RecipeShape {
  vars?: Readonly<Record<string, string>>;
  steps: readonly {
    http?: unknown;
    browser?: unknown;
    capture?: Readonly<Record<string, unknown>>;
  }[];
  start: string;
}

function* stringsIn(value: unknown, path: string): Generator<[string, string]> {
  if (typeof value === "string") {
    yield [path, value];
  } else if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      yield* stringsIn(item, `${path}.${index}`);
    }
  } else if (typeof value === "object" && value !== null) {
    for (const [key, item] of Object.entries(value)) {
      yield* stringsIn(item, `${path}.${key}`);
    }
  }
}

/** Every `{{name}}` the recipe uses, in the order it would be read: the vars, then each step's request, actions and capture sources, then the start path. */
export function templateNames(recipe: RecipeShape): TemplateUse[] {
  const uses: TemplateUse[] = [];
  const collect = (value: unknown, path: string, step: number | null) => {
    for (const [at, text] of stringsIn(value, path)) {
      for (const name of referencedNames(text)) {
        uses.push({ name, path: at, step });
      }
    }
  };
  collect(recipe.vars ?? {}, "vars", null);
  for (const [index, step] of recipe.steps.entries()) {
    collect(step.http, `steps.${index}.http`, index);
    collect(step.browser, `steps.${index}.browser`, index);
    collect(step.capture, `steps.${index}.capture`, index);
  }
  collect(recipe.start, "start", null);
  return uses;
}

/**
 * The uses of a name nothing defines: a var is defined by being declared (for the vars, only once an earlier one has
 * declared it), by an earlier step capturing it, or by being a built-in.
 */
export function checkRecipeTemplates(recipe: RecipeShape): TemplateUse[] {
  const declared = Object.keys(recipe.vars ?? {});
  const capturedBefore = (step: number): Set<string> => {
    const names = new Set<string>();
    for (const earlier of recipe.steps.slice(0, step)) {
      for (const name of Object.keys(earlier.capture ?? {})) {
        names.add(name);
      }
    }
    return names;
  };
  const allCaptured = capturedBefore(recipe.steps.length);
  return templateNames(recipe).filter(({ name, path, step }) => {
    if (isBuiltin(name)) {
      return false;
    }
    if (step !== null) {
      return !declared.includes(name) && !capturedBefore(step).has(name);
    }
    if (path.startsWith("vars.")) {
      const key = path.split(".")[1] as string;
      return !declared.slice(0, declared.indexOf(key)).includes(name);
    }
    return !declared.includes(name) && !allCaptured.has(name);
  });
}
