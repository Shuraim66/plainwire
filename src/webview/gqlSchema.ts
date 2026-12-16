// GraphQL schema helpers for the webview explorer and autocomplete. Pure
// (graphql-js only, no DOM): unit-tested in test/graphql-schema.test.ts.
// Schema text (names, descriptions) is untrusted and is only ever rendered
// with textContent by the caller.
import {
  buildClientSchema, GraphQLSchema, IntrospectionQuery, GraphQLNamedType, GraphQLField, GraphQLArgument,
  isObjectType, isInterfaceType, isUnionType, isEnumType, isInputObjectType, isScalarType, getNamedType,
  isNonNullType, isLeafType, buildSchema, GraphQLType, validate, parse, GraphQLError,
} from 'graphql';

export type { GraphQLSchema };

/** Build a schema from an introspection result ({ __schema } or { data: { __schema } }). Throws with a short message. */
export function loadSchema(introspection: unknown): GraphQLSchema {
  if (introspection && typeof introspection === 'object' && typeof (introspection as { sdl?: unknown }).sdl === 'string') return loadSchemaText((introspection as { sdl: string }).sdl);
  let v = introspection as { data?: unknown; __schema?: unknown } | null;
  if (v && typeof v === 'object' && 'data' in v && v.data && typeof v.data === 'object') v = v.data as typeof v;
  if (!v || typeof v !== 'object' || !v.__schema) throw new Error('Not an introspection result (no __schema).');
  return buildClientSchema(v as unknown as IntrospectionQuery, { assumeValid: false });
}

/**
 * Build a schema from local file text: SDL (.graphql / .graphqls) or an
 * introspection JSON. Throws with a short message.
 */
export function loadSchemaText(text: string): GraphQLSchema {
  const t = text.replace(/^\uFEFF/, '').trim();
  if (!t) throw new Error('The schema file is empty.');
  if (t.startsWith('{')) {
    let j: unknown;
    try { j = JSON.parse(t); } catch (e) { throw new Error('Schema JSON does not parse: ' + (e as Error).message, { cause: e }); }
    return loadSchema(j);
  }
  try { return buildSchema(t); } catch (e) { throw new Error('Schema SDL is not valid: ' + (e as Error).message, { cause: e }); }
}

export interface ArgInfo { name: string; type: string; required: boolean; description?: string; defaultValue?: string }
export interface FieldInfo { name: string; type: string; typeName: string; args: ArgInfo[]; description?: string; deprecated?: string }
export interface RootInfo { kind: 'query' | 'mutation' | 'subscription'; typeName: string; fields: FieldInfo[] }
export interface TypeInfo {
  name: string;
  kind: 'object' | 'interface' | 'union' | 'enum' | 'input' | 'scalar';
  description?: string;
  fields?: FieldInfo[];
  inputFields?: ArgInfo[];
  enumValues?: { name: string; description?: string; deprecated?: string }[];
  possibleTypes?: string[];
  interfaces?: string[];
}

const str = (t: GraphQLType) => String(t);
function argInfo(a: GraphQLArgument): ArgInfo {
  const out: ArgInfo = { name: a.name, type: str(a.type), required: isNonNullType(a.type) && a.defaultValue === undefined };
  if (a.description) out.description = a.description;
  if (a.defaultValue !== undefined) out.defaultValue = JSON.stringify(a.defaultValue);
  return out;
}
function fieldInfo(f: GraphQLField<unknown, unknown>): FieldInfo {
  const out: FieldInfo = { name: f.name, type: str(f.type), typeName: getNamedType(f.type).name, args: f.args.map(argInfo) };
  if (f.description) out.description = f.description;
  if (f.deprecationReason) out.deprecated = f.deprecationReason;
  return out;
}

/** Root operation types and their fields, in schema order. */
export function rootFields(schema: GraphQLSchema): RootInfo[] {
  const out: RootInfo[] = [];
  const roots: [RootInfo['kind'], ReturnType<GraphQLSchema['getQueryType']>][] = [
    ['query', schema.getQueryType()], ['mutation', schema.getMutationType()], ['subscription', schema.getSubscriptionType()],
  ];
  for (const [kind, t] of roots) if (t) out.push({ kind, typeName: t.name, fields: Object.values(t.getFields()).map(fieldInfo) });
  return out;
}

/** Details of a named type, or undefined. */
export function typeInfo(schema: GraphQLSchema, name: string): TypeInfo | undefined {
  const t: GraphQLNamedType | undefined = schema.getType(name);
  if (!t) return undefined;
  const base = { name: t.name, ...(t.description ? { description: t.description } : {}) };
  if (isObjectType(t)) return { ...base, kind: 'object', fields: Object.values(t.getFields()).map(fieldInfo), interfaces: t.getInterfaces().map((i) => i.name) };
  if (isInterfaceType(t)) return { ...base, kind: 'interface', fields: Object.values(t.getFields()).map(fieldInfo), possibleTypes: schema.getPossibleTypes(t).map((p) => p.name) };
  if (isUnionType(t)) return { ...base, kind: 'union', possibleTypes: t.getTypes().map((p) => p.name) };
  if (isEnumType(t)) return { ...base, kind: 'enum', enumValues: t.getValues().map((v) => ({ name: v.name, ...(v.description ? { description: v.description } : {}), ...(v.deprecationReason ? { deprecated: v.deprecationReason } : {}) })) };
  if (isInputObjectType(t)) return { ...base, kind: 'input', inputFields: Object.values(t.getFields()).map((f) => argInfo(f as unknown as GraphQLArgument)) };
  if (isScalarType(t)) return { ...base, kind: 'scalar' };
  return undefined;
}

/** Counts for the status line. */
export function schemaStats(schema: GraphQLSchema): { types: number; queries: number; mutations: number; subscriptions: number } {
  const n = (t: ReturnType<GraphQLSchema['getQueryType']>) => (t ? Object.keys(t.getFields()).length : 0);
  const types = Object.keys(schema.getTypeMap()).filter((k) => !k.startsWith('__')).length;
  return { types, queries: n(schema.getQueryType()), mutations: n(schema.getMutationType()), subscriptions: n(schema.getSubscriptionType()) };
}

/** Case-insensitive search over root fields and type names. */
export function searchSchema(schema: GraphQLSchema, q: string, limit = 50): { kind: 'field' | 'type'; label: string; root?: string; typeName: string }[] {
  const needle = q.trim().toLowerCase();
  if (!needle) return [];
  const out: { kind: 'field' | 'type'; label: string; root?: string; typeName: string }[] = [];
  for (const r of rootFields(schema)) for (const f of r.fields) if (f.name.toLowerCase().includes(needle)) out.push({ kind: 'field', label: f.name, root: r.kind, typeName: f.typeName });
  for (const name of Object.keys(schema.getTypeMap())) if (!name.startsWith('__') && name.toLowerCase().includes(needle)) out.push({ kind: 'type', label: name, typeName: name });
  return out.slice(0, limit);
}

/** Leaf (scalar/enum) fields of an object/interface type, for a starting selection set. */
function leafSelection(schema: GraphQLSchema, typeName: string, max = 8): string[] {
  const t = schema.getType(typeName);
  if (!t || !(isObjectType(t) || isInterfaceType(t))) return [];
  return Object.values(t.getFields()).filter((f) => isLeafType(getNamedType(f.type)) && !f.args.some((a) => isNonNullType(a.type))).slice(0, max).map((f) => f.name);
}

/**
 * Text for a field click in the explorer. With an empty document: a whole
 * operation with variables for required arguments. Otherwise: just the field
 * (required arguments as variables) and a starting selection set.
 */
export function fieldSnippet(schema: GraphQLSchema, kind: RootInfo['kind'], fieldName: string, wholeOperation: boolean): string {
  const root = kind === 'query' ? schema.getQueryType() : kind === 'mutation' ? schema.getMutationType() : schema.getSubscriptionType();
  const f = root?.getFields()[fieldName];
  if (!f) return fieldName;
  const req = f.args.filter((a) => isNonNullType(a.type) && a.defaultValue === undefined);
  const args = req.length ? `(${req.map((a) => `${a.name}: $${a.name}`).join(', ')})` : '';
  const named = getNamedType(f.type);
  const pad = wholeOperation ? '    ' : '  ';
  let sel = '';
  if (!isLeafType(named)) {
    const leaves = isUnionType(named) ? ['__typename'] : leafSelection(schema, named.name);
    sel = ` {\n${(leaves.length ? leaves : ['__typename']).map((l) => `${pad}${l}`).join('\n')}\n${wholeOperation ? '  ' : ''}}`;
  }
  const field = `${f.name}${args}${sel}`;
  if (!wholeOperation) return field;
  const vars = req.length ? `(${req.map((a) => `$${a.name}: ${String(a.type)}`).join(', ')})` : '';
  const opName = f.name.charAt(0).toUpperCase() + f.name.slice(1);
  return `${kind} ${opName}${vars} {\n  ${field}\n}\n`;
}

/** Validation problems of a query against the schema (empty when valid or blank). {{vars}} are masked first. */
export function validateQuery(schema: GraphQLSchema, query: string): { message: string; line?: number; column?: number }[] {
  if (!query.trim()) return [];
  const masked = query.replace(/\{\{\s*[A-Za-z0-9_.$-]+\s*\}\}/g, (m) => '"' + 'x'.repeat(Math.max(0, m.length - 2)) + '"');
  try {
    return validate(schema, parse(masked)).map(loc);
  } catch (e) {
    return [loc(e as GraphQLError)];
  }
}
function loc(e: GraphQLError): { message: string; line?: number; column?: number } {
  const l = e.locations?.[0];
  return l ? { message: e.message, line: l.line, column: l.column } : { message: e.message };
}
