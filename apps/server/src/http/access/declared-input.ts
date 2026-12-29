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

/** The parts of a request that Fastify checks against a route's schema. */
const PARTS = ['params', 'headers', 'querystring', 'body'] as const;

/**
 * What a route said about its input when it was added. The start-up check and the check on every
 * request go by this record, so a later change to the route or its schema opens nothing.
 */
export interface DeclaredInput {
  /** Undefined for a part that has no schema. The schemas are the route's own objects. */
  readonly schema: Readonly<Record<(typeof PARTS)[number], unknown>>;
  /** What every object in those schemas held, to notice a change inside one. */
  readonly contents: ReadonlyMap<object, readonly [string, unknown][]>;
  /** The query fields that the schema lists itself. */
  readonly queryFields: ReadonlySet<string>;
  readonly validatorCompiler: RouteOptions['validatorCompiler'];
  readonly attachValidation: unknown;
}

export function recordInput(route: RouteOptions): DeclaredInput {
  const schema = partsOf(route.schema);
  return {
    schema,
    contents: contentsOf(Object.values(schema)),
    queryFields: listedFields(schema.querystring),
    validatorCompiler: route.validatorCompiler,
    attachValidation: route.attachValidation,
  };
}

/** Fastify also accepts `query`, and copies it to `querystring` while the server starts. */
function partsOf(schema: unknown): DeclaredInput['schema'] {
  const part = (key: string) => (hasKey(schema, key) ? schema[key] : undefined);
  const querystring = part('querystring');
  return {
    params: part('params'),
    headers: part('headers'),
    querystring: querystring === undefined ? part('query') : querystring,
    body: part('body'),
  };
}

/** Every object that can be reached from the given values, with what it holds now. */
function contentsOf(values: readonly unknown[]): Map<object, [string, unknown][]> {
  const contents = new Map<object, [string, unknown][]>();
  const visit = (value: unknown) => {
    if (typeof value !== 'object' || value === null || contents.has(value)) return;
    const entries: [string, unknown][] = Object.entries(value);
    contents.set(value, entries);
    for (const [, child] of entries) visit(child);
  };
  values.forEach(visit);
  return contents;
}

/**
 * Says what no longer is as it was when the route was added. Fastify reads all of this once more
 * while the server starts, so the check that it built may not be the one that was declared.
 */
export function changedInput(route: RouteOptions, input: DeclaredInput): string[] {
  const changed: string[] = [];
  const now = partsOf(route.schema);
  const same =
    PARTS.every((part) => now[part] === input.schema[part]) &&
    [...input.contents].every(([object, before]) => {
      const entries: [string, unknown][] = Object.entries(object);
      return (
        entries.length === before.length &&
        entries.every(([key, value], index) => {
          const [oldKey, oldValue] = before[index] ?? [];
          return key === oldKey && Object.is(value, oldValue);
        })
      );
    });
  if (!same) changed.push('schema');
  if (route.validatorCompiler !== input.validatorCompiler) changed.push('validator');
  if (route.attachValidation !== input.attachValidation) changed.push('attachValidation');
  return changed;
}

/**
 * Makes the schemas read-only. Fastify's validator looks some things up in the schema object while it
 * checks a request, such as the field names of an object with more than eight. Only for a server
 * that has passed its start-up check: until then Fastify and plug-ins may still write to them.
 */
export function lockInput(input: DeclaredInput): void {
  for (const object of input.contents.keys()) Object.freeze(object);
}

/**
 * Removes the query fields that a route does not declare, for a route set to ignore them. Only
 * `request.query` is cleaned: the raw address in `request.url` still has them, so a handler must
 * not read it.
 */
export function dropIgnoredQuery(request: FastifyRequest, input: DeclaredInput): void {
  const { query } = request;
  if (typeof query !== 'object' || query === null) return;
  for (const name of Object.keys(query)) {
    if (!input.queryFields.has(name)) Reflect.deleteProperty(query, name);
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

/** A schema and every schema inside it: alternatives, conditions, definitions and nested fields too. */
function allSchemas(schema: unknown, seen = new Set<object>()): Set<object> {
  if (typeof schema !== 'object' || schema === null || seen.has(schema)) return seen;
  seen.add(schema);
  for (const [keyword, child] of Object.entries(schema) as [string, unknown][]) {
    // These hold values, not schemas.
    if (keyword === 'const' || keyword === 'enum') continue;
    const isGroup = [...KEYED_BY_FIELD, 'definitions', '$defs'].includes(keyword);
    const inside = isGroup && typeof child === 'object' && child !== null;
    for (const part of inside ? (Object.values(child) as unknown[]) : [child]) {
      allSchemas(part, seen);
    }
  }
  return seen;
}

/**
 * Every field name that a schema or a schema inside it spells out, in lists of required fields and
 * in fixed values for a whole object too. Fields of nested objects count as well, because a
 * reference can point there. Only `propertyNames` is not read: see `openInputProblems`.
 */
function namedFields(schemas: Iterable<object>): Set<string> {
  const names = new Set<string>();
  const add = (list: unknown) => {
    if (!Array.isArray(list)) return;
    for (const name of list as unknown[]) if (typeof name === 'string') names.add(name);
  };
  const addKeys = (value: unknown) => {
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      add(Object.keys(value));
    }
  };
  for (const schema of schemas) {
    const keywords = new Map<string, unknown>(Object.entries(schema));
    add(keywords.get('required'));
    for (const keyword of KEYED_BY_FIELD) {
      const group = keywords.get(keyword);
      addKeys(group);
      // A list here names the other fields that this one needs.
      if (typeof group === 'object' && group !== null) Object.values(group).forEach(add);
    }
    addKeys(keywords.get('const'));
    const values = keywords.get('enum');
    if (Array.isArray(values)) values.forEach(addKeys);
  }
  return names;
}

/** Says what a request carries that its route has no schema for, or nothing. */
export function undeclaredInput(
  request: FastifyRequest,
  { schema }: DeclaredInput,
): 'query' | 'body' | undefined {
  const { query, headers } = request;
  if (
    schema.querystring === undefined &&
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
  return schema.body === undefined && hasBody ? 'body' : undefined;
}

export interface InputRoute {
  readonly url: string;
  readonly methods: readonly string[];
  readonly scope: FastifyInstance;
  readonly input: DeclaredInput;
  readonly unknownQuery: unknown;
}

/**
 * Everything about a route that would let undeclared fields reach its handler, or silently lose one
 * that it names. It goes by what the route said when it was added; see `changedInput` for the rest.
 */
export function openInputProblems(route: InputRoute): string[] {
  const problems: string[] = [];
  const { input, unknownQuery } = route;
  const { schema } = input;
  if (unknownQuery !== undefined && unknownQuery !== 'ignore') {
    problems.push("has an unknownQuery setting other than 'ignore'; leave it out to refuse them");
  }
  // With this keyword, `properties` next to it names every field that the schema can accept.
  const query = schema.querystring;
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
    const listed = input.queryFields;
    const schemas = allSchemas(query);
    if ([...schemas].some((part) => hasKey(part, 'propertyNames'))) {
      // It can name fields by pattern or by reference, so its names cannot be listed here. Next to a
      // closed list of properties it adds nothing.
      problems.push(
        'ignores unknown query fields, so its query schema may not use propertyNames: list the known fields in its own properties instead',
      );
    }
    for (const name of namedFields(schemas)) {
      if (listed.has(name)) continue;
      problems.push(
        `ignores unknown query fields, so it would lose "${name}", which its query schema names but does not list in its own properties`,
      );
    }
  }
  if (hasKey(schema.body, 'content')) {
    problems.push(
      'describes its body by content type, so a body of any other type would not be checked',
    );
  }
  for (const part of ['querystring', 'body'] as const) {
    const declared = schema[part];
    if (declared === undefined) continue;
    const place = openPlace(declared, part) ?? openDefinition(declared, part);
    if (place !== undefined) {
      problems.push(
        `accepts fields it does not declare, in ${place}: give every field a type, every list an items schema and every object additionalProperties: false`,
      );
    }
    if (!refusesUndeclared(route, part)) {
      problems.push(`has a validator that does not refuse undeclared fields in its ${part}`);
    }
  }
  // Fastify refuses wrong input only if this is exactly false, which it sets when a route leaves it out.
  if (input.attachValidation !== false) {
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
  { url, methods, scope, input }: InputRoute,
  httpPart: 'querystring' | 'body',
): boolean {
  const compile = input.validatorCompiler ?? scope.validatorCompiler;
  if (compile === undefined) return false;
  try {
    const validate = compile({ schema: NO_FIELDS, method: methods.join(), url, httpPart });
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
