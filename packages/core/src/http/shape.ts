/**
 * What a request may hold: one definition gives the type, a check, and the JSON Schema that the server
 * hands to its framework. So the three cannot come apart.
 *
 * A shape says what kind of thing is where, and how much of it. Whether an email address is one, or a
 * place fits a country, is for the checks beside the type in question, such as `checkProfile`: they have
 * words for the person who typed it.
 */
export type Schema =
  | {
      readonly type: 'string';
      readonly minLength?: number;
      readonly maxLength?: number;
      readonly enum?: readonly string[];
      /** In the words of JSON Schema, which are those of JavaScript with the flag `u`. */
      readonly pattern?: string;
    }
  | { readonly type: 'integer'; readonly minimum: number; readonly maximum: number }
  | { readonly type: 'boolean' }
  | { readonly type: 'array'; readonly items: Schema; readonly maxItems: number }
  | ObjectSchema;

interface ObjectSchema {
  readonly type: 'object';
  readonly properties: Readonly<Record<string, Schema>>;
  readonly required: readonly string[];
  readonly additionalProperties: false;
}

declare const meant: unique symbol;
export interface Shape<T> {
  readonly schema: Schema;
  /** Only for the compiler. Nothing has it. */
  readonly [meant]?: T;
}

/** What a value of this shape is. */
export type Meant<S> = S extends Shape<infer T> ? T : never;

interface OptionalShape<T> extends Shape<T> {
  readonly isOptional: true;
}

type Fields = Readonly<Record<string, Shape<unknown>>>;
type OptionalNames<F extends Fields> = {
  [K in keyof F]: F[K] extends { readonly isOptional: true } ? K : never;
}[keyof F];
type ObjectOf<F extends Fields> = {
  readonly [K in Exclude<keyof F, OptionalNames<F>>]: Meant<F[K]>;
} & { readonly [K in OptionalNames<F>]?: Meant<F[K]> };

/** A text, by default one that says something. */
export const text = (atMost: number, atLeast = 1): Shape<string> => ({
  schema: { type: 'string', minLength: atLeast, maxLength: atMost },
});

/**
 * Something that can have many lines. It has at least one character that is no space, and none that only
 * controls a machine, or that is half of one: no person types those, and not every program can take them. A page
 * break is let in, because a scan has them. `withoutPageBreaks` takes them out before anything else happens.
 */
export const longText = (atMost: number): Shape<string> => ({
  schema: { type: 'string', minLength: 1, maxLength: atMost, pattern: PLAIN_LINES },
});
const PLAIN_LINES =
  '^(?=[\\s\\S]*\\S)[^\\u0000-\\u0008\\u000b\\u000e-\\u001f\\u007f-\\u0084\\u0086-\\u009f\\p{Surrogate}]*$';

/** An id, or a reference or a fingerprint that the server gave out. */
export const id = text(100);

export const wholeNumber = (from: number, to: number): Shape<number> => ({
  schema: { type: 'integer', minimum: from, maximum: to },
});

export const yesOrNo: Shape<boolean> = { schema: { type: 'boolean' } };

export const oneOf = <const Words extends readonly string[]>(
  ...words: Words
): Shape<Words[number]> => ({ schema: { type: 'string', enum: words } });

export const list = <T>(item: Shape<T>, atMost: number): Shape<readonly T[]> => ({
  schema: { type: 'array', items: item.schema, maxItems: atMost },
});

/** A field that may be left out. It is never null. */
export const optional = <T>({ schema }: Shape<T>): OptionalShape<T> => ({
  schema,
  isOptional: true,
});

/** Exactly these fields. */
export function object<const F extends Fields>(fields: F): Shape<ObjectOf<F>> {
  const entries = Object.entries(fields);
  return {
    schema: {
      type: 'object',
      properties: Object.fromEntries(entries.map(([name, { schema }]) => [name, schema])),
      required: entries.filter(([, shape]) => !('isOptional' in shape)).map(([name]) => name),
      additionalProperties: false,
    },
  };
}

/** What is wrong with one field. */
export interface FieldProblem {
  /** Such as `settings.sending.host`. Empty when it is about the whole request. */
  readonly field: string;
  /** Never repeats what was sent. */
  readonly message: string;
}

export type Checked<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly problems: readonly FieldProblem[] };

/** Whoever sends something else than the app's own pages needs no complete list. */
const MOST_PROBLEMS = 20;

/** Whether something from outside has this shape. It changes nothing, and turns no text into a number. */
export function check<T>(shape: Shape<T>, value: unknown): Checked<T> {
  const problems: FieldProblem[] = [];
  look(shape.schema, value, [], problems);
  return problems.length === 0 ? { ok: true, value: value as T } : { ok: false, problems };
}

function look(
  schema: Schema,
  value: unknown,
  place: readonly string[],
  problems: FieldProblem[],
): void {
  if (problems.length >= MOST_PROBLEMS) return;
  const message = wrongWith(schema, value);
  if (message !== undefined) problems.push({ field: place.join('.'), message });
  else if (schema.type === 'array') {
    // By number, because `forEach` leaves out the gaps of a list.
    const items = value as readonly unknown[];
    for (let at = 0; at < items.length; at += 1) {
      look(schema.items, items[at], [...place, String(at)], problems);
    }
  } else if (schema.type === 'object') {
    const given = new Map(Object.entries(value as object));
    for (const [name, field] of Object.entries(schema.properties)) {
      const own = [...place, name];
      if (given.has(name)) look(field, given.get(name), own, problems);
      else if (schema.required.includes(name)) {
        problems.push({ field: own.join('.'), message: 'This is missing' });
      }
    }
  }
}

/** What is wrong with a value itself, without what is in it. */
function wrongWith(schema: Schema, value: unknown): string | undefined {
  switch (schema.type) {
    case 'string': {
      if (typeof value !== 'string') return 'This has to be a text';
      if (schema.enum !== undefined && !schema.enum.includes(value)) {
        return 'This is not one of the choices';
      }
      const { minLength = 0, maxLength = Infinity } = schema;
      const length = lengthOf(value, maxLength);
      if (length < minLength) return 'This is too short';
      if (length > maxLength) return 'This is too long';
      const isPlain = schema.pattern === undefined || new RegExp(schema.pattern, 'u').test(value);
      return isPlain ? undefined : 'This is empty, or has a character that is not text';
    }
    case 'integer':
      if (typeof value !== 'number' || !Number.isInteger(value)) {
        return 'This has to be a whole number';
      }
      if (value < schema.minimum) return 'This is too small';
      return value > schema.maximum ? 'This is too large' : undefined;
    case 'boolean':
      return typeof value === 'boolean' ? undefined : 'This has to be yes or no';
    case 'array':
      if (!Array.isArray(value)) return 'This has to be a list';
      return value.length > schema.maxItems ? 'This list is too long' : undefined;
    case 'object': {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return 'This has to be a group of fields';
      }
      // Without the name: whoever sent it could write anything there.
      return Object.keys(value).every((name) => Object.hasOwn(schema.properties, name))
        ? undefined
        : 'There is a field here that is not known';
    }
  }
}

/** Counted as JSON Schema counts: a letter outside the first 65,536 is one, not two. */
function lengthOf(value: string, atMost: number): number {
  // Before anything reads the text, so that a very long one takes no time.
  return value.length > 2 * atMost ? value.length : Array.from(value).length;
}
