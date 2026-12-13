// Origin: Icaro
//
// Deletes common.ts's re-export barrel: every importer takes each name from the
// module that declares it. Pure: ts-morph only parses, and the changes are
// text edits. codemod.ts runs it after the moves, so paths are the new ones.

import { posix } from "node:path";
import {
  type CallExpression,
  type ImportDeclaration,
  Node,
  Project,
  type SourceFile,
  SyntaxKind,
  type VariableStatement,
} from "ts-morph";

interface Edit {
  start: number;
  end: number;
  text: string;
}

const project = new Project({
  useInMemoryFileSystem: true,
  compilerOptions: { allowJs: true },
});

function parse(file: string, text: string): SourceFile {
  return project.createSourceFile("/" + file, text, { overwrite: true });
}

function resolveSpec(file: string, spec: string): string | null {
  return spec.startsWith(".") ? posix.join(posix.dirname(file), spec) : null;
}

function specTo(file: string, target: string): string {
  const rel = posix.relative(posix.dirname(file), target);
  return rel.startsWith(".") ? rel : "./" + rel;
}

function applyEdits(text: string, edits: Edit[]): string {
  let out = text;
  for (const e of [...edits].sort((a, b) => b.start - a.start)) {
    out = out.slice(0, e.start) + e.text + out.slice(e.end);
  }
  return out;
}

/** Each re-exported name, and the module that declares it. */
export function barrelHomes(
  barrel: string,
  text: string,
): Map<string, string> {
  const homes = new Map<string, string>();
  for (const decl of parse(barrel, text).getExportDeclarations()) {
    const spec = decl.getModuleSpecifierValue();
    const target = spec === undefined ? null : resolveSpec(barrel, spec);
    if (target === null) continue;
    for (const name of decl.getNamedExports()) {
      homes.set(name.getAliasNode()?.getText() ?? name.getName(), target);
    }
  }
  return homes;
}

/** The barrel without its re-exports, `comParse`, and what only they used. */
export function emptyBarrel(barrel: string, text: string): string {
  let source = parse(barrel, text);
  const cut: Edit[] = [];
  const remove = (node: Node, start = node.getStart()) => {
    let end = node.getEnd();
    while (text[end] === "\n") end++;
    cut.push({ start, end, text: "" });
  };
  for (const decl of source.getExportDeclarations()) {
    if (decl.getModuleSpecifierValue() !== undefined) remove(decl);
  }
  const wrapper = source.getFunction("comParse");
  if (wrapper !== undefined) {
    remove(wrapper, wrapper.getJsDocs()[0]?.getStart() ?? wrapper.getStart());
  }
  const out = applyEdits(text, cut);

  source = parse(barrel, out);
  const used = new Set(
    source.getDescendantsOfKind(SyntaxKind.Identifier)
      .filter((id) => !id.getFirstAncestorByKind(SyntaxKind.ImportDeclaration))
      .map((id) => id.getText()),
  );
  const unused: Edit[] = [];
  for (const decl of source.getImportDeclarations()) {
    const names = decl.getNamedImports();
    const live = names.some((n) =>
      used.has(n.getAliasNode()?.getText() ?? n.getName())
    );
    if (names.length > 0 && !live) {
      unused.push({
        start: decl.getStart(),
        end: decl.getEnd() + 1,
        text: "",
      });
    }
  }
  return applyEdits(out, unused).trimEnd() + "\n";
}

/** `file`'s text with what it takes from `barrel` taken from `homes`. */
export function splitBarrel(
  file: string,
  text: string,
  barrel: string,
  homes: Map<string, string>,
  own: ReadonlySet<string>,
): string {
  const source = parse(file, text);
  const edits: Edit[] = [];
  const fail = (why: string): never => {
    throw new Error(`barrel: ${file}: ${why}`);
  };
  const home = (name: string): string => {
    const found = homes.get(name) ?? (own.has(name) ? barrel : undefined);
    return found ?? fail(`no module for ${name}`);
  };
  const isBarrel = (spec: string | undefined) =>
    spec !== undefined && resolveSpec(file, spec) === barrel;
  const quoted = (target: string) => `"${specTo(file, target)}"`;
  const group = <T>(items: T[], nameOf: (item: T) => string) => {
    const out = new Map<string, T[]>();
    for (const item of items) {
      const target = home(nameOf(item));
      out.set(target, [...(out.get(target) ?? []), item]);
    }
    return out;
  };
  const identifiers = new Set(
    source.getDescendantsOfKind(SyntaxKind.Identifier).map((i) => i.getText()),
  );
  /** A local name for a module's namespace that the file does not use. */
  const localFor = (target: string): string => {
    const stem = posix.basename(target, ".ts").replace(
      /_(\w)/g,
      (_, c: string) => c.toUpperCase(),
    );
    for (const name of [stem, stem + "Module", stem + "Exports"]) {
      if (!identifiers.has(name)) return name;
    }
    return fail(`no free name for ${target}`);
  };
  /**
   * The modules that `declared`'s `.x` reads and destructurings take from, with
   * each pointed at its module's local; `declared`'s name stays when one module
   * serves them all. Null when the object is also used whole.
   */
  const namespace = (declared: Node): [string, string][] | null => {
    const name = declared.getText();
    const symbol = declared.getSymbol();
    const reads: [Node, string][] = [];
    const taken: [VariableStatement, [string, string][]][] = [];
    for (const id of source.getDescendantsOfKind(SyntaxKind.Identifier)) {
      if (id === declared || id.getSymbol() !== symbol) continue;
      const parent = id.getParentOrThrow();
      if (
        Node.isPropertyAccessExpression(parent) &&
        parent.getExpression() === id
      ) {
        reads.push([id, home(parent.getName())]);
        continue;
      }
      const statement = Node.isVariableDeclaration(parent) &&
          parent.getInitializer() === id ?
        parent.getVariableStatement() :
        undefined;
      const bound = Node.isVariableDeclaration(parent) ?
        parent.getNameNode() :
        undefined;
      if (
        statement === undefined || bound === undefined ||
        !Node.isObjectBindingPattern(bound) ||
        statement.getDeclarations().length !== 1
      ) return null;
      taken.push([
        statement,
        bound.getElements().map((e) => [
          home((e.getPropertyNameNode() ?? e.getNameNode()).getText()),
          e.getText(),
        ]),
      ]);
    }
    const targets = [
      ...new Set([
        ...reads.map(([, target]) => target),
        ...taken.flatMap(([, list]) => list.map(([target]) => target)),
      ]),
    ];
    if (targets.length === 0) return [[barrel, name]];
    if (targets.length === 1) return [[targets[0], name]];
    const locals = new Map(targets.map((t) => [t, localFor(t)]));
    const local = (target: string) => locals.get(target) as string;
    for (const [id, target] of reads) {
      edits.push({
        start: id.getStart(),
        end: id.getEnd(),
        text: local(target),
      });
    }
    for (const [statement, list] of taken) {
      const kind = statement.getDeclarationKind();
      const lines = targets.flatMap((target) => {
        const own = list.filter(([t]) => t === target).map(([, e]) => e);
        return own.length === 0 ?
          [] :
          [`${kind} { ${own.join(", ")} } = ${local(target)};`];
      });
      edits.push({
        start: statement.getStart(),
        end: statement.getEnd(),
        text: lines.join("\n"),
      });
    }
    return [...locals];
  };

  // static imports: one declaration per module, joined to any already there
  const fromBarrel: ImportDeclaration[] = [];
  for (const decl of source.getImportDeclarations()) {
    if (!isBarrel(decl.getModuleSpecifierValue())) continue;
    const star = decl.getNamespaceImport();
    if (star === undefined) {
      fromBarrel.push(decl);
      continue;
    }
    const modules = namespace(star) ??
      fail(`${star.getText()} is used as a value`);
    edits.push({
      start: decl.getStart(),
      end: decl.getEnd(),
      text: modules.map(([target, local]) =>
        `import * as ${local} from ${quoted(target)};`
      ).join("\n"),
    });
  }
  for (const typeOnly of [false, true]) {
    const decls = fromBarrel.filter((d) => d.isTypeOnly() === typeOnly);
    if (decls.length === 0) continue;
    const specs = decls.flatMap((d) => d.getNamedImports());
    const wanted = group(specs, (s) => s.getName());
    const anchors = new Map<string, ImportDeclaration>();
    for (const decl of source.getImportDeclarations()) {
      const spec = decl.getModuleSpecifierValue();
      const target = resolveSpec(file, spec);
      if (
        target === null || target === barrel || !wanted.has(target) ||
        decl.isTypeOnly() !== typeOnly || decl.getNamedImports().length === 0 ||
        decl.getDefaultImport() !== undefined
      ) continue;
      anchors.set(target, decl);
    }
    const fresh: string[] = [];
    const keyword = typeOnly ? "import type" : "import";
    for (const [target, names] of wanted) {
      const anchor = anchors.get(target);
      const all = [
        ...(anchor?.getNamedImports() ?? []).map((s) => s.getText()),
        ...names.map((s) => s.getText()),
      ];
      const line = `${keyword} { ${[...new Set(all)].join(", ")} } from ${
        quoted(target)
      };`;
      if (anchor === undefined) fresh.push(line);
      else {
        edits.push({
          start: anchor.getStart(),
          end: anchor.getEnd(),
          text: line,
        });
      }
    }
    for (const [i, decl] of decls.entries()) {
      const at = i === 0 ? fresh.join("\n") : "";
      const end = decl.getEnd();
      edits.push({
        start: decl.getStart(),
        end: at === "" && text[end] === "\n" ? end + 1 : end,
        text: at,
      });
    }
  }

  for (const decl of source.getExportDeclarations()) {
    if (!isBarrel(decl.getModuleSpecifierValue())) continue;
    const names = decl.getNamedExports();
    if (names.length === 0) fail("export *");
    const keyword = decl.isTypeOnly() ? "export type" : "export";
    edits.push({
      start: decl.getStart(),
      end: decl.getEnd(),
      text: [...group(names, (s) => s.getName())].map(([target, list]) =>
        `${keyword} { ${list.map((s) => s.getText()).join(", ")} } from ${
          quoted(target)
        };`
      ).join("\n"),
    });
  }

  // dynamic imports
  const calls = source.getDescendantsOfKind(SyntaxKind.CallExpression).filter(
    (call: CallExpression) => {
      const arg = call.getArguments()[0];
      return call.getExpression().getKind() === SyntaxKind.ImportKeyword &&
        arg !== undefined && Node.isStringLiteral(arg) &&
        isBarrel(arg.getLiteralValue());
    },
  );
  const load = (target: string) => `await import(${quoted(target)})`;
  for (const call of calls) {
    const awaited = call.getParent();
    if (awaited === undefined || !Node.isAwaitExpression(awaited)) {
      fail("import() that is not awaited");
      continue;
    }
    let outer: Node = awaited;
    while (Node.isParenthesizedExpression(outer.getParentOrThrow())) {
      outer = outer.getParentOrThrow();
    }
    const parent = outer.getParentOrThrow();
    const repoint = (target: string) => {
      const arg = call.getArguments()[0];
      edits.push({
        start: arg.getStart(),
        end: arg.getEnd(),
        text: quoted(target),
      });
    };
    // loaded only for its effect
    if (Node.isExpressionStatement(parent)) continue;
    if (Node.isPropertyAccessExpression(parent)) {
      repoint(home(parent.getName()));
      continue;
    }
    /** Every module the barrel offered, in one object. */
    const whole = () => {
      const all = [barrel, ...new Set(homes.values())];
      edits.push({
        start: outer.getStart(),
        end: outer.getEnd(),
        text: `{ ${all.map((t) => `...(${load(t)})`).join(", ")} }`,
      });
    };
    if (Node.isVariableDeclaration(parent)) {
      const list = parent.getParentOrThrow();
      const statement = list.getParentOrThrow();
      if (
        !Node.isVariableDeclarationList(list) ||
        !Node.isVariableStatement(statement) ||
        list.getDeclarations().length !== 1
      ) fail("import() in a declaration list");
      const kind = list.getText().split(/\s/)[0];
      const bound = parent.getNameNode();
      let lines: string[];
      if (Node.isObjectBindingPattern(bound)) {
        const elements = bound.getElements();
        if (elements.some((e) => e.getDotDotDotToken() !== undefined)) {
          fail("rest element");
        }
        const named = group(
          elements,
          (e) => (e.getPropertyNameNode() ?? e.getNameNode()).getText(),
        );
        lines = [...named].map(([target, list]) =>
          `${kind} { ${list.map((e) => e.getText()).join(", ")} } = ${
            load(target)
          };`
        );
      } else {
        const modules = namespace(bound);
        if (modules === null) {
          whole();
          continue;
        }
        if (modules.length === 1) {
          repoint(modules[0][0]);
          continue;
        }
        lines = modules.map(([target, local]) =>
          `${kind} ${local} = ${load(target)};`
        );
      }
      edits.push({
        start: statement.getStart(),
        end: statement.getEnd(),
        text: lines.join("\n"),
      });
      continue;
    }
    whole();
  }
  return applyEdits(text, edits);
}
