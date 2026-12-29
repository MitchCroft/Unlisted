import type { FastifyInstance, FastifyRequest, RouteOptions } from 'fastify';

/**
 * Handlers only ever receive the query and body fields their route declares, so the start-up check
 * of field names (route-access.ts) sees everything a request can bring (docs/design.md, Isolation
 * rules, rule 1). Headers are not covered: every request carries some that no route declares.
 */

/**
 * What a route does with query fields it does not declare. Without a setting, as on almost every
 * route, the request is refused. `ignore` is for addresses that other services link to and may add
 * fields to, such as the return address of a login. It never applies to a body.
 */
export type UnknownQuery = 'ignore';

/**
 * Removes the query fields that a route set to ignore them does not declare. Only `request.query`
 * is cleaned: the raw address in `request.url` still has them, so a handler must not read it.
 */
export function dropIgnoredQuery(request: FastifyRequest): void {
  const { config, schema } = request.routeOptions;
  const { query } = request;
  if (config.unknownQuery !== 'ignore' || typeof query !== 'object' || query === null) return;
  const declared = listedFields(schema?.querystring);
  for (const name of Object.keys(query)) {
    if (!declared.has(name)) Reflect.deleteProperty(query, name);
  }
}

/** The fields that a schema lists itself, which are the ones that `dropIgnoredQuery` keeps. */
function listedFields(schema: unknown): Set<string> {
  return new Set(hasKey(schema, 'properties') ? Object.keys(schema.properties ?? {}) : []);
}

/** Keywords that hold an object with a field name as each key. */
const KEYED_BY_FIELD = [
  'properties',
  'dependencies',
  'dependentRequired',
  'dependentSchemas',
] as const;

/**
 * Every field name anywhere in a schema: in alternatives, conditions, definitions and lists of
 * required fields too. Fields of nested objects count as well, because a reference can point there.
 */
function namedFields(schema: unknown, seen = new Set<object>()): Set<string> {
  const names = new Set<string>();
  if (typeof schema !== 'object' || schema === null || seen.has(schema)) return names;
  seen.add(schema);
  const add = (found: Iterable<unknown>) => {
    for (const name of found) if (typeof name === 'string') names.add(name);
  };
  const children = new Map<string, unknown>(Object.entries(schema));
  const required = children.get('required');
  if (Array.isArray(required)) add(required);
  for (const keyword of [...KEYED_BY_FIELD, 'definitions', '$defs']) {
    const group = children.get(keyword);
    if (typeof group !== 'object' || group === null) continue;
    children.delete(keyword);
    // The names of definitions are not names of fields.
    if (KEYED_BY_FIELD.some((known) => known === keyword)) add(Object.keys(group));
    for (const child of Object.values(group) as unknown[]) {
      // A list here names the other fields that this one needs.
      if (Array.isArray(child)) add(child);
      else add(namedFields(child, seen));
    }
  }
  for (const child of children.values()) add(namedFields(child, seen));
  return names;
}

/** Says what a request carries that its route has no schema for, or nothing. */
export function undeclaredInput(request: FastifyRequest): 'query' | 'body' | undefined {
  const { schema } = request.routeOptions;
  const { query, headers } = request;
  if (
    schema?.querystring === undefined &&
    typeof query === 'object' &&
    query !== null &&
    Object.keys(query).length > 0
  ) {
    return 'query';
  }
  // HTTP/1.1 announces every body with one of these headers, so the body need not be read. HTTP/2
  // does not: if it is ever switched on, this check has to change.
  const length = headers['content-length'] ?? '0';
  const hasBody = length !== '0' || headers['transfer-encoding'] !== undefined;
  return schema?.body === undefined && hasBody ? 'body' : undefined;
}

/** Everything about a route that would let undeclared fields reach its handler. */
export function openInputProblems(route: RouteOptions, scope: FastifyInstance): string[] {
  const problems: string[] = [];
  const { schema } = route;
  const unknownQuery: unknown = route.config?.unknownQuery;
  if (unknownQuery !== undefined && unknownQuery !== 'ignore') {
    problems.push("has an unknownQuery setting other than 'ignore'; leave it out to refuse them");
  }
  // With this keyword, `properties` next to it names every field that the schema can accept.
  const query = schema?.querystring;
  if (
    unknownQuery === 'ignore' &&
    query !== undefined &&
    !(hasKey(query, 'additionalProperties') && query.additionalProperties === false)
  ) {
    problems.push(
      'ignores unknown query fields, so its query schema must list the known ones itself: properties and additionalProperties: false, not inside a reference or an alternative',
    );
  }
  if (unknownQuery === 'ignore') {
    const listed = listedFields(query);
    for (const name of namedFields(query)) {
      if (listed.has(name)) continue;
      problems.push(
        `ignores unknown query fields, so it would lose "${name}", which its query schema names but does not list in its own properties`,
      );
    }
  }
  if (hasKey(schema?.body, 'content')) {
    problems.push(
      'describes its body by content type, so a body of any other type would not be checked',
    );
  }
  for (const part of ['querystring', 'body'] as const) {
    const declared = schema?.[part];
    if (declared === undefined) continue;
    const place = openPlace(declared, part) ?? openDefinition(declared, part);
    if (place !== undefined) {
      problems.push(
        `accepts fields it does not declare, in ${place}: give every field a type, every list an items schema and every object additionalProperties: false`,
      );
    }
    if (!refusesUndeclared(route, scope, part)) {
      problems.push(`has a validator that does not refuse undeclared fields in its ${part}`);
    }
  }
  if (route.attachValidation === true) {
    problems.push('sets attachValidation, so its handler would run with input that was refused');
  }
  return problems;
}

/**
 * Finds the first place in a schema where a value could hold fields that the schema does not name.
 * Several keywords in one schema all have to hold, so one that closes it is enough.
 */
function openPlace(schema: unknown, place: string): string | undefined {
  if (schema === false) return undefined;
  if (typeof schema !== 'object' || schema === null) return place;
  const keywords = new Map<string, unknown>(Object.entries(schema));
  const isClosed = (part: unknown) => openPlace(part, place) === undefined;
  const list = (keyword: string): unknown[] => {
    const value = keywords.get(keyword);
    return Array.isArray(value) ? value : [];
  };

  if (keywords.has('enum') || keywords.has('const')) return undefined;
  // openDefinition looks at every definition, and the schema itself is being looked at now.
  const reference = keywords.get('$ref');
  if (typeof reference === 'string' && /^#(\/(definitions|\$defs)\/[^/]+)?$/.test(reference)) {
    return undefined;
  }
  if (list('allOf').some(isClosed)) return undefined;
  for (const choices of [list('anyOf'), list('oneOf')]) {
    if (choices.length > 0 && choices.every(isClosed)) return undefined;
  }

  const types = [keywords.get('type')].flat();
  if (types.includes(undefined)) return place;
  if (types.includes('object')) {
    if (keywords.get('additionalProperties') !== false) return place;
    for (const [name, field] of Object.entries(keywords.get('properties') ?? {})) {
      const found = openPlace(field, `${place}.${name}`);
      if (found !== undefined) return found;
    }
  }
  if (!types.includes('array')) return undefined;
  // Where a validator knows prefixItems, `items` says nothing about the first items.
  const items = keywords.has('prefixItems') ? undefined : keywords.get('items');
  return openPlace(items, `${place}[]`);
}

function openDefinition(schema: unknown, place: string): string | undefined {
  for (const keyword of ['definitions', '$defs']) {
    if (!hasKey(schema, keyword)) continue;
    for (const [name, definition] of Object.entries(schema[keyword] ?? {})) {
      const found = openPlace(definition, `${place}#/${keyword}/${name}`);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

const NO_FIELDS: object = { type: 'object', additionalProperties: false, properties: {} };

/**
 * Tries the route's validator on an undeclared field. Fastify's own default removes such a field and
 * carries on, and a plug-in can bring another validator, so the schema alone proves nothing.
 */
function refusesUndeclared(
  route: RouteOptions,
  scope: FastifyInstance,
  httpPart: 'querystring' | 'body',
): boolean {
  const compile = route.validatorCompiler ?? scope.validatorCompiler;
  if (compile === undefined) return false;
  try {
    const { url, method } = route;
    const validate = compile({ schema: NO_FIELDS, method: [method].flat().join(), url, httpPart });
    const answer: unknown = validate({ undeclared: 'x' });
    return answer === false || (hasKey(answer, 'error') && Boolean(answer.error));
  } catch {
    // Such a validator cannot read plain JSON Schema, which is all that this check understands.
    return false;
  }
}

function hasKey<K extends string>(value: unknown, key: K): value is Record<K, unknown> {
  return typeof value === 'object' && value !== null && key in value;
}
