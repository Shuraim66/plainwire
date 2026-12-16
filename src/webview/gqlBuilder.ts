// GraphQL visual query builder: two-way sync between a schema tree and the
// query text. Pure (graphql-js only, no DOM); tested in
// test/graphql-builder.test.ts.
//
// Model: a field is addressed by its operation kind and a path of field
// names from the root type. Text -> tree: parse the query and collect the
// paths of plain field selections in the first operation of each kind.
// Tree -> text: parse, rebuild only that operation's selection set, print.
// Fragment definitions, other operations, variable definitions and
// directives are carried through the AST unchanged.
// Honest limits: printing normalises formatting and drops comments; fields
// inside fragment spreads / inline fragments are shown as not checked and
// are never edited; an aliased field is matched by its field name (the
// first selection of that name wins).
import { parse, print, parseValue, Kind, getNamedType, isObjectType, isInterfaceType } from 'graphql';
import type { DocumentNode, OperationDefinitionNode, SelectionSetNode, FieldNode, ArgumentNode, GraphQLSchema, OperationTypeNode } from 'graphql';

export type OpKind = 'query' | 'mutation' | 'subscription';
export type Path = string[];
export type Parsed = { ok: true; doc: DocumentNode | null } | { ok: false; error: string };

export function parseQuery(text: string): Parsed {
  if (!text.trim()) return { ok: true, doc: null };
  try { return { ok: true, doc: parse(text) }; } catch (e) { return { ok: false, error: (e as Error).message }; }
}

function opOf(doc: DocumentNode | null, kind: OpKind): OperationDefinitionNode | undefined {
  return doc?.definitions.find((d): d is OperationDefinitionNode => d.kind === Kind.OPERATION_DEFINITION && d.operation === kind);
}

const key = (kind: OpKind, path: Path) => kind + ':' + path.join('.');

/** Selected field paths ("query:user.name") and their argument text ("query:user" -> {id: "1"}). */
export function selection(text: string): { ok: boolean; error?: string; checked: Set<string>; args: Map<string, Record<string, string>> } {
  const checked = new Set<string>();
  const args = new Map<string, Record<string, string>>();
  const p = parseQuery(text);
  if (!p.ok) return { ok: false, error: p.error, checked, args };
  for (const kind of ['query', 'mutation', 'subscription'] as OpKind[]) {
    const op = opOf(p.doc, kind);
    if (!op) continue;
    const walk = (set: SelectionSetNode | undefined, path: Path) => {
      for (const s of set?.selections ?? []) {
        if (s.kind !== Kind.FIELD) continue;
        const pp = [...path, s.name.value];
        const k = key(kind, pp);
        if (checked.has(k)) continue;
        checked.add(k);
        if (s.arguments?.length) args.set(k, Object.fromEntries(s.arguments.map((a) => [a.name.value, print(a.value)])));
        walk(s.selectionSet, pp);
      }
    };
    walk(op.selectionSet, []);
  }
  return { ok: true, checked, args };
}

type Mut = (f: FieldNode | undefined) => FieldNode | undefined;

function field(name: string): FieldNode {
  return { kind: Kind.FIELD, name: { kind: Kind.NAME, value: name } };
}
function withSel(set: SelectionSetNode | undefined, path: Path, mut: Mut): SelectionSetNode {
  const sels = [...(set?.selections ?? [])];
  const i = sels.findIndex((s) => s.kind === Kind.FIELD && s.name.value === path[0]);
  const cur = i >= 0 ? (sels[i] as FieldNode) : undefined;
  let next: FieldNode | undefined;
  if (path.length === 1) next = mut(cur);
  else {
    const base = cur ?? field(path[0]);
    next = { ...base, selectionSet: withSel(base.selectionSet, path.slice(1), mut) };
  }
  if (i >= 0) { if (next) sels[i] = next; else sels.splice(i, 1); } else if (next) sels.push(next);
  return { kind: Kind.SELECTION_SET, selections: sels };
}

function edit(text: string, kind: OpKind, path: Path, mut: Mut): { ok: true; text: string } | { ok: false; error: string } {
  if (!path.length) return { ok: false, error: 'Empty field path.' };
  const p = parseQuery(text);
  if (!p.ok) return { ok: false, error: 'The query does not parse, so the builder cannot change it: ' + p.error };
  const defs = [...(p.doc?.definitions ?? [])];
  let i = defs.findIndex((d) => d.kind === Kind.OPERATION_DEFINITION && d.operation === kind);
  if (i < 0) {
    defs.push({ kind: Kind.OPERATION_DEFINITION, operation: kind as OperationTypeNode, selectionSet: { kind: Kind.SELECTION_SET, selections: [] } });
    i = defs.length - 1;
  }
  const op = defs[i] as OperationDefinitionNode;
  const set = withSel(op.selectionSet, path, mut);
  if (set.selections.length) defs[i] = { ...op, selectionSet: set }; else defs.splice(i, 1);
  // An operation with no selections cannot be printed validly; drop empty parents' braces is left to print().
  return { ok: true, text: defs.length ? print({ kind: Kind.DOCUMENT, definitions: defs }) + '\n' : '' };
}

/** Check (add, with its ancestors) or uncheck (remove, with its subtree) a field. */
export function toggleField(text: string, kind: OpKind, path: Path, on: boolean) {
  return edit(text, kind, path, (f) => (on ? f ?? field(path[path.length - 1]) : undefined));
}

/**
 * Set one argument of a selected field from GraphQL value text ("1",
 * "\"x\"", "$id", "{a: 1}"). Empty text removes the argument. Variables
 * used here are not declared automatically.
 */
export function setArg(text: string, kind: OpKind, path: Path, arg: string, value: string) {
  let v: ArgumentNode['value'] | undefined;
  if (value.trim()) {
    try { v = parseValue(value); } catch (e) { return { ok: false as const, error: `Argument ${arg}: ${(e as Error).message}` }; }
  }
  return edit(text, kind, path, (f) => {
    const base = f ?? field(path[path.length - 1]);
    const rest = (base.arguments ?? []).filter((a) => a.name.value !== arg);
    const args = v ? [...rest, { kind: Kind.ARGUMENT, name: { kind: Kind.NAME, value: arg }, value: v } as ArgumentNode] : rest;
    return { ...base, arguments: args };
  });
}

/** Whether a field's named type has sub-fields (object or interface). */
export function hasChildren(schema: GraphQLSchema, typeName: string): boolean {
  const t = schema.getType(typeName);
  return !!t && (isObjectType(t) || isInterfaceType(t));
}

export function childFields(schema: GraphQLSchema, typeName: string) {
  const t = schema.getType(typeName);
  if (!t || !(isObjectType(t) || isInterfaceType(t))) return [];
  return Object.values(t.getFields()).map((f) => ({
    name: f.name, type: String(f.type), typeName: getNamedType(f.type).name,
    args: f.args.map((a) => ({ name: a.name, type: String(a.type) })),
  }));
}
