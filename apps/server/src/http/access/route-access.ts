import type { PersonRight } from '@unlisted/core';

/**
 * Who may use a route. Every route states one as `config: { access: ... }`:
 *
 * - `public`: anyone, signed in or not.
 * - `signed-in`: any account.
 * - `admin`: an account with the admin role.
 * - `{ person: 'view' | 'manage' }`: an account with that right on the person in `:personId`.
 */
export type RouteAccess = 'public' | 'signed-in' | 'admin' | { readonly person: PersonRight };

/** One method of one route, as the running server holds it. */
export interface DeclaredRoute {
  readonly method: string;
  readonly url: string;
  readonly access: RouteAccess;
}

/** The parts of a registered route that the start-up check looks at. */
export interface RouteFacts {
  readonly url: string;
  readonly access: unknown;
  readonly schema: unknown;
}

/** Reads a declaration without trusting its type, because plug-ins may be plain JavaScript. */
export function parseAccess(value: unknown): RouteAccess | undefined {
  if (value === 'public' || value === 'signed-in' || value === 'admin') return value;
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
      "does not declare who may use it: set config.access to 'public', 'signed-in', 'admin' or { person: 'view' | 'manage' }",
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
  for (const name of [...parameters, ...fields.names].filter(looksLikePath)) {
    problems.push(`has a field "${name}" that looks like a file path; no route may accept one`);
  }
  for (const reference of fields.references) {
    problems.push(`uses the shared schema "${reference}", whose fields cannot be checked here`);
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

/** Field names at any depth in what a route accepts. What it answers with is not looked at. */
function schemaFields(schema: unknown): { names: string[]; references: string[] } {
  const names: string[] = [];
  const references: string[] = [];
  const seen = new Set<object>();

  const visit = (value: unknown): void => {
    if (typeof value !== 'object' || value === null || seen.has(value)) return;
    seen.add(value);
    for (const [key, child] of Object.entries(value) as [string, unknown][]) {
      if (key === 'properties' && typeof child === 'object' && child !== null) {
        names.push(...Object.keys(child));
        Object.values(child).forEach(visit);
      } else if (key === '$ref' && typeof child === 'string') {
        // A reference within the same schema is visited anyway.
        if (!child.startsWith('#')) references.push(child);
      } else {
        visit(child);
      }
    }
  };

  if (typeof schema === 'object' && schema !== null) {
    for (const [part, value] of Object.entries(schema)) {
      if (['params', 'querystring', 'query', 'body'].includes(part)) visit(value);
    }
  }
  return { names, references };
}
