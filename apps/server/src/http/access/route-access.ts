import type { PersonRight } from '@unlisted/core';

/**
 * Who may use a route. Every route states one as `config: { access: ... }`:
 *
 * - `public`: anyone, signed in or not.
 * - `own-session`: whoever has a session, also one that lets nobody in at this moment. Only to end that one:
 *   the handler does not get to know whose it is.
 * - `signed-in`: any account.
 * - `admin`: an account with the admin role.
 * - `{ person: 'view' | 'manage' }`: an account with that right on the person in `:personId`.
 */
export type RouteAccess =
  'public' | 'own-session' | 'signed-in' | 'admin' | { readonly person: PersonRight };

/** One method of one route, as the running server holds it. */
export interface DeclaredRoute {
  readonly method: string;
  readonly url: string;
  readonly access: RouteAccess;
  /** Whether it drops query fields it does not declare, instead of refusing the request. */
  readonly ignoresUnknownQuery: boolean;
}

/** The parts of a registered route that the start-up check looks at. */
export interface RouteFacts {
  readonly url: string;
  readonly access: unknown;
  readonly schema: unknown;
}

/** Reads a declaration without trusting its type, because plug-ins may be plain JavaScript. */
export function parseAccess(value: unknown): RouteAccess | undefined {
  if (value === 'public' || value === 'own-session') return value;
  if (value === 'signed-in' || value === 'admin') return value;
  if (typeof value !== 'object' || value === null || !('person' in value)) return undefined;
  const { person } = value;
  return person === 'view' || person === 'manage' ? { person } : undefined;
}

/** Everything wrong with a route's declaration, in words for whoever is adding the route. */
export function routeProblems(route: RouteFacts): string[] {
  const problems: string[] = [];
  const parameters = parameterNames(route.url);
  const access = parseAccess(route.access);

  if (access === undefined) {
    problems.push(
      "does not declare who may use it: set config.access to 'public', 'own-session', 'signed-in', 'admin' or { person: 'view' | 'manage' }",
    );
  } else if (typeof access === 'object' && !parameters.includes('personId')) {
    problems.push('is a person route, so its address needs a :personId parameter');
  } else if (typeof access !== 'object' && parameters.includes('personId')) {
    problems.push('takes a personId, so it must be declared as a person route');
  }

  if (route.url.includes('*')) {
    problems.push('has a wildcard address, which would accept a file path');
  }
  const fields = schemaFields(route.schema);
  const names = [...parameters, ...fields.names];
  for (const name of new Set(names.filter(looksLikePath))) {
    problems.push(`has a field "${name}" that looks like a file path; no route may accept one`);
  }
  // The gate checks :personId and nothing else, so a second id would reach the handler unchecked.
  const unchecked = [...parameters.filter((name) => name !== 'personId'), ...fields.names];
  for (const name of new Set(unchecked.filter(looksLikePersonId))) {
    problems.push(
      `has a field "${name}" that looks like a person's id; only :personId in the address is checked`,
    );
  }
  for (const part of new Set(fields.unreadable)) {
    problems.push(`has a schema with ${part}, whose fields cannot be checked`);
  }
  return problems;
}

function parameterNames(url: string): string[] {
  // A doubled colon is a literal colon, not a parameter.
  return [...url.replaceAll('::', '').matchAll(/:([^/:.\-(?*]+)/g)].map((match) => match[1] ?? '');
}

const PATH_WORDS = new Set(
  'path paths file files filename filepath folder folders dir directory directories'.split(' '),
);

/** Compares whole words, so `file_path` and `fileName` match and `profile` does not. */
function looksLikePath(name: string): boolean {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .some((word) => PATH_WORDS.has(word));
}

/**
 * Matches `otherPersonId`, `person_id`, `personIds`, `x-person-uuid` and a bare `person`, but not
 * `personName`. It goes by name only: an id called `id`, `subject` or `relative` is not noticed.
 */
function looksLikePersonId(name: string): boolean {
  const letters = name.toLowerCase().replace(/[^a-z0-9]+/g, '');
  return /(person|people)s?(id|uuid|guid)|^(person|people)s?$/.test(letters);
}

/** The parts of a route's schema that describe a request, by the names Fastify gives them. */
const REQUEST_PARTS = ['params', 'querystring', 'query', 'headers', 'body'];

/**
 * Field names at any depth in what a route accepts, and whatever hides field names from this
 * check. What the route answers with is not looked at.
 *
 * Only plain JSON Schema can be read. Fields that a schema does not mention are not seen here;
 * declared-input.ts makes sure that they never reach a handler.
 */
function schemaFields(schema: unknown): { names: string[]; unreadable: string[] } {
  const names: string[] = [];
  const unreadable: string[] = [];
  // Per part, because two parts may share one schema and have different rules.
  let seen = new Set<object>();

  const visit = (value: unknown): void => {
    if (typeof value === 'function') unreadable.push('parts that are not JSON Schema');
    if (typeof value !== 'object' || value === null || seen.has(value)) return;
    seen.add(value);
    if (!isPlain(value)) {
      unreadable.push('parts that are not JSON Schema');
      return;
    }
    for (const [key, child] of entries(value)) {
      if (key === 'properties' && typeof child === 'object' && child !== null) {
        for (const [name, field] of entries(child)) {
          names.push(name);
          visit(field);
        }
      } else if (key === 'patternProperties') {
        unreadable.push('patternProperties');
      } else if (key === '$id') {
        // Fastify uses whichever schema it already knows by that name.
        unreadable.push('an $id');
      } else if (/^\$\w*ref$/i.test(key) && typeof child === 'string') {
        // A reference within the same schema is visited anyway.
        if (!child.startsWith('#')) unreadable.push(`a reference to "${child}"`);
      } else {
        visit(child);
      }
    }
  };

  if (typeof schema === 'object' && schema !== null) {
    for (const [part, value] of entries(schema)) {
      seen = new Set();
      if (part === 'params') {
        // The checked parameter may be described; its name was looked at in the address.
        const before = names.length;
        visit(value);
        const own = names.splice(before).filter((name) => name !== 'personId');
        names.push(...own);
      } else if (REQUEST_PARTS.includes(part)) {
        visit(value);
      }
    }
  }
  return { names, unreadable };
}

const entries = (value: object): [string, unknown][] => Object.entries(value);

/** Schema libraries use classes. JSON Schema is arrays and plain objects. */
function isPlain(value: object): boolean {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === null || prototype === Object.prototype || Array.isArray(value);
}
