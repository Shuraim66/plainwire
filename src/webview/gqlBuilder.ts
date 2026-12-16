// GraphQL visual query builder: two-way sync between a schema tree and the
// query text. Pure (graphql-js only, no DOM); tested in
// test/graphql-builder.test.ts.
//
// Model: a field is addressed by its operation kind and a path of field
// names from the root type. Text -> tree: parse the query and collect the
// paths in the first operation of each kind, including fields reached through
// fragment spreads and inline fragments (reported in `via`, read-only) and
// aliases (reported in `aliases`).
// Tree -> text: edits are spliced into the original source at AST locations,
// so comments, formatting, fragments, other operations and directives stay
// as written. Only the edited field's head (alias, name, arguments) is
// reprinted when an argument changes.
// Limits: an aliased field is matched by its field name (the first selection
// of that name wins); fields inside fragments are never edited; comments
// inside an argument list being changed are dropped.
import { parse, print, parseValue, Kind, getNamedType, isObjectType, isInterfaceType } from 'graphql';
import type { DocumentNode, OperationDefinitionNode, SelectionSetNode, FieldNode, ArgumentNode, GraphQLSchema, FragmentDefinitionNode } from 'graphql';

export type OpKind = 'query' | 'mutation' | 'subscription';
export type Path = string[];
export type Parsed = { ok: true; doc: DocumentNode | null } | { ok: false; error: string };
export type EditResult = { ok: true; text: string; declared?: string } | { ok: false; error: string };

export function parseQuery(text: string): Parsed {
  if (!text.replace(/#[^\n\r]*/g, '').trim()) return { ok: true, doc: null }; // empty or comments only
  try { return { ok: true, doc: parse(text) }; } catch (e) { return { ok: false, error: (e as Error).message }; }
}

function opOf(doc: DocumentNode | null, kind: OpKind): OperationDefinitionNode | undefined {
  return doc?.definitions.find((d): d is OperationDefinitionNode => d.kind === Kind.OPERATION_DEFINITION && d.operation === kind);
}

const key = (kind: OpKind, path: Path) => kind + ':' + path.join('.');

export interface Selection {
  ok: boolean;
  error?: string;
  /** Every selected path, direct or through a fragment. */
  checked: Set<string>;
  /** Argument text of direct selections ("query:user" -> {id: "1"}). */
  args: Map<string, Record<string, string>>;
  /** Paths selected only through a fragment: path -> fragment name or "... on Type". Not editable in the tree. */
  via: Map<string, string>;
  /** Aliases used for a path ("query:user" -> ["me"]). */
  aliases: Map<string, string[]>;
}

/** Selected field paths ("query:user.name"), their argument text, fragment origins and aliases. */
export function selection(text: string): Selection {
  const checked = new Set<string>();
  const args = new Map<string, Record<string, string>>();
  const via = new Map<string, string>();
  const aliases = new Map<string, string[]>();
  const p = parseQuery(text);
  if (!p.ok) return { ok: false, error: p.error, checked, args, via, aliases };
  const frags = new Map<string, FragmentDefinitionNode>();
  for (const d of p.doc?.definitions ?? []) if (d.kind === Kind.FRAGMENT_DEFINITION) frags.set(d.name.value, d);
  for (const kind of ['query', 'mutation', 'subscription'] as OpKind[]) {
    const op = opOf(p.doc, kind);
    if (!op) continue;
    const direct = new Set<string>();
    const walk = (set: SelectionSetNode | undefined, path: Path, from: string | undefined, seen: Set<string>) => {
      for (const s of set?.selections ?? []) {
        if (s.kind === Kind.INLINE_FRAGMENT) {
          walk(s.selectionSet, path, from ?? (s.typeCondition ? `... on ${s.typeCondition.name.value}` : '...'), seen);
        } else if (s.kind === Kind.FRAGMENT_SPREAD) {
          const name = s.name.value;
          const f = frags.get(name);
          if (f && !seen.has(name)) walk(f.selectionSet, path, from ?? name, new Set([...seen, name]));
        } else {
          const pp = [...path, s.name.value];
          const k = key(kind, pp);
          if (s.alias) aliases.set(k, [...(aliases.get(k) ?? []), s.alias.value].filter((v, i, a) => a.indexOf(v) === i));
          checked.add(k);
          if (from === undefined) {
            if (!direct.has(k) && s.arguments?.length) args.set(k, Object.fromEntries(s.arguments.map((a) => [a.name.value, print(a.value)])));
            direct.add(k);
          } else if (!via.has(k)) via.set(k, from);
          walk(s.selectionSet, pp, from, seen);
        }
      }
    };
    walk(op.selectionSet, [], undefined, new Set());
    for (const k of direct) via.delete(k);
  }
  return { ok: true, checked, args, via, aliases };
}

// ---------------------------------------------------------------- source splicing

const splice = (text: string, start: number, end: number, ins: string) => text.slice(0, start) + ins + text.slice(end);
const lineStart = (text: string, pos: number) => text.lastIndexOf('\n', pos - 1) + 1;
const indentAt = (text: string, pos: number) => (text.slice(lineStart(text, pos)).match(/^[ \t]*/) ?? [''])[0];

/** Direct field nodes along `path` (first selection with that field name at each level). */
function resolve(op: OperationDefinitionNode, path: Path): FieldNode[] {
  const out: FieldNode[] = [];
  let set: SelectionSetNode | undefined = op.selectionSet;
  for (const name of path) {
    const f: FieldNode | undefined = set?.selections.find((s): s is FieldNode => s.kind === Kind.FIELD && s.name.value === name);
    if (!f) break;
    out.push(f);
    set = f.selectionSet;
  }
  return out;
}

function chainMulti(rest: Path, indent: string): string {
  return rest.length > 1 ? `${rest[0]} {\n${indent}  ${chainMulti(rest.slice(1), indent + '  ')}\n${indent}}` : rest[0];
}
function chainInline(rest: Path): string {
  return rest.length > 1 ? `${rest[0]} { ${chainInline(rest.slice(1))} }` : rest[0];
}

function parsedOrError(text: string): { ok: true; doc: DocumentNode | null } | { ok: false; error: string } {
  const p = parseQuery(text);
  return p.ok ? p : { ok: false, error: 'The query does not parse, so the builder cannot change it: ' + p.error };
}

function addField(text: string, kind: OpKind, path: Path): EditResult {
  const p = parsedOrError(text);
  if (!p.ok) return p;
  const op = opOf(p.doc, kind);
  if (!op || !op.loc) {
    const head = kind === 'query' ? '' : `${kind} `;
    const block = `${head}{\n  ${chainMulti(path, '  ')}\n}\n`;
    const base = text.replace(/\s+$/, '');
    return { ok: true, text: base ? `${base}\n\n${block}` : block };
  }
  const nodes = resolve(op, path);
  if (nodes.length === path.length) return { ok: true, text };
  const rest = path.slice(nodes.length);
  const parent = nodes.length ? nodes[nodes.length - 1] : op;
  const ss = parent.selectionSet;
  const lineOf = parent.loc ? parent.loc.start : 0;
  const baseIndent = indentAt(text, lineOf);
  const childIndent = baseIndent + '  ';
  if (!ss || !ss.loc) {
    // A leaf field gets a selection set.
    const end = parent.loc!.end;
    return { ok: true, text: splice(text, end, end, ` {\n${childIndent}${chainMulti(rest, childIndent)}\n${baseIndent}}`) };
  }
  const close = ss.loc.end - 1;
  const inner = text.slice(ss.loc.start, ss.loc.end);
  if (!inner.includes('\n')) {
    const pad = text[close - 1] === ' ' ? '' : ' ';
    return { ok: true, text: splice(text, close, close, `${pad}${chainInline(rest)} `) };
  }
  const ls = lineStart(text, close);
  if (/^[ \t]*$/.test(text.slice(ls, close))) {
    // "}" on its own line: new field on the line above it (after any trailing comments).
    const ind = ss.selections.length ? indentAt(text, ss.selections[ss.selections.length - 1].loc!.start) : childIndent;
    return { ok: true, text: splice(text, ls, ls, `${ind}${chainMulti(rest, ind)}\n`) };
  }
  return { ok: true, text: splice(text, close, close, `\n${childIndent}${chainMulti(rest, childIndent)}\n${baseIndent}`) };
}

/** Removes a source range; the whole line when nothing else (but a comment) is on it. */
function removeRange(text: string, start: number, end: number): string {
  const ls = lineStart(text, start);
  const nl = text.indexOf('\n', end);
  const le = nl < 0 ? text.length : nl;
  if (/^[ \t]*$/.test(text.slice(ls, start)) && /^[ \t,]*(#.*)?$/.test(text.slice(end, le))) return splice(text, ls, nl < 0 ? le : le + 1, '');
  let e = end;
  while (text[e] === ' ' || text[e] === ',') e++;
  return splice(text, start, e, '');
}

function removeField(text: string, kind: OpKind, path: Path): EditResult {
  const p = parsedOrError(text);
  if (!p.ok) return p;
  const op = opOf(p.doc, kind);
  if (!op) return { ok: true, text };
  const nodes = resolve(op, path);
  if (nodes.length < path.length) return { ok: true, text };
  // Remove the highest ancestor that would be left with an empty selection set.
  let i = nodes.length - 1;
  while (i > 0 && nodes[i - 1].selectionSet!.selections.length === 1) i--;
  if (i === 0 && op.selectionSet.selections.length === 1) {
    const out = removeRange(text, op.loc!.start, op.loc!.end);
    return { ok: true, text: out.trim() ? out.replace(/\n{3,}/g, '\n\n') : '' };
  }
  return { ok: true, text: removeRange(text, nodes[i].loc!.start, nodes[i].loc!.end) };
}

/** Check (add, with its ancestors) or uncheck (remove, with its subtree) a field. */
export function toggleField(text: string, kind: OpKind, path: Path, on: boolean): EditResult {
  if (!path.length) return { ok: false, error: 'Empty field path.' };
  return on ? addField(text, kind, path) : removeField(text, kind, path);
}

/** Declares $name: type on the operation when it is not declared yet. */
export function declareVariable(text: string, kind: OpKind, name: string, type: string): EditResult {
  const p = parsedOrError(text);
  if (!p.ok) return p;
  const op = opOf(p.doc, kind);
  if (!op || !op.loc) return { ok: true, text };
  const defs = op.variableDefinitions ?? [];
  if (defs.some((d) => d.variable.name.value === name)) return { ok: true, text };
  const decl = `$${name}: ${type}`;
  if (defs.length) { const at = defs[defs.length - 1].loc!.end; return { ok: true, text: splice(text, at, at, `, ${decl}`), declared: name }; }
  if (op.name?.loc) { const at = op.name.loc.end; return { ok: true, text: splice(text, at, at, `(${decl})`), declared: name }; }
  const at = op.loc.start;
  if (text[at] === '{') return { ok: true, text: splice(text, at, at, `${kind}(${decl}) `), declared: name };
  return { ok: true, text: splice(text, at + kind.length, at + kind.length, `(${decl})`), declared: name };
}

/**
 * Set one argument of a field from GraphQL value text ("1", "\"x\"", "$id",
 * "{a: 1}"). Empty text removes the argument. A bare `$var` value is declared
 * on the operation with `argType` (the schema type, e.g. "ID!") when given.
 */
export function setArg(text: string, kind: OpKind, path: Path, arg: string, value: string, argType?: string): EditResult {
  if (!path.length) return { ok: false, error: 'Empty field path.' };
  let v: ArgumentNode['value'] | undefined;
  if (value.trim()) {
    try { v = parseValue(value); } catch (e) { return { ok: false, error: `Argument ${arg}: ${(e as Error).message}` }; }
  }
  const added = addField(text, kind, path);
  if (!added.ok) return added;
  const p = parsedOrError(added.text);
  if (!p.ok) return p;
  const op = opOf(p.doc, kind)!;
  const f = resolve(op, path)[path.length - 1];
  const rest = (f.arguments ?? []).filter((a) => a.name.value !== arg);
  const args = v ? [...rest, { kind: Kind.ARGUMENT, name: { kind: Kind.NAME, value: arg }, value: v } as ArgumentNode] : rest;
  const head = print({ ...f, arguments: args, selectionSet: undefined });
  const end = f.selectionSet?.loc ? f.selectionSet.loc.start : f.loc!.end;
  let out = splice(added.text, f.loc!.start, end, head + (f.selectionSet ? ' ' : ''));
  if (v && v.kind === Kind.VARIABLE && argType) {
    const d = declareVariable(out, kind, v.name.value, argType);
    if (!d.ok) return d;
    out = d.text;
    if (d.declared) return { ok: true, text: out, declared: d.declared };
  }
  return { ok: true, text: out };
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
