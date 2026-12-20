import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

const repository = resolve(".");
function sources(root: string): string[] {
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const path = join(root, entry.name);
    if (entry.isDirectory()) return entry.name === "test-utils" ? [] : sources(path);
    return entry.name.endsWith(".ts") &&
      !entry.name.endsWith(".test.ts") &&
      !entry.name.endsWith(".d.ts")
      ? [path]
      : [];
  });
}
function parse(path: string) {
  return ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
}
function walk(node: ts.Node, visit: (node: ts.Node) => void) {
  visit(node);
  node.forEachChild((child) => walk(child, visit));
}
const api = resolve("packages/core/src/api");
const modules = new Map(sources(api).map((path) => [path, parse(path)]));
const functions = new Map<
  string,
  {
    path: string;
    node: ts.FunctionDeclaration;
    calls: Set<string>;
    writes: boolean;
    guarded: boolean;
    exported: boolean;
  }
>();
function imported(path: string, name: string, seen = new Set<string>()): string | undefined {
  const key = `${path}:${name}`;
  if (seen.has(key)) return;
  seen.add(key);
  const module = modules.get(path);
  if (!module) return;
  if (module.statements.some((node) => ts.isFunctionDeclaration(node) && node.name?.text === name))
    return key;
  for (const node of module.statements) {
    if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const target = resolve(dirname(path), node.moduleSpecifier.text.replace(/\.js$/, ".ts"));
      if (!node.exportClause) {
        const found = imported(target, name, seen);
        if (found) return found;
      } else if (ts.isNamedExports(node.exportClause)) {
        const binding = node.exportClause.elements.find((entry) => entry.name.text === name);
        if (binding) return imported(target, binding.propertyName?.text ?? binding.name.text, seen);
      }
    }
  }
}
for (const [path, module] of modules) {
  const imports = new Map<string, string>();
  for (const node of module.statements) {
    if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier)) continue;
    const bindings = node.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    const target = resolve(dirname(path), node.moduleSpecifier.text.replace(/\.js$/, ".ts"));
    for (const entry of bindings.elements) {
      const found = imported(target, entry.propertyName?.text ?? entry.name.text);
      if (found) imports.set(entry.name.text, found);
    }
  }
  for (const node of module.statements) {
    if (!ts.isFunctionDeclaration(node) || !node.body || !node.name) continue;
    const item = {
      path,
      node,
      calls: new Set<string>(),
      writes: false,
      guarded: false,
      exported:
        node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) ?? false,
    };
    walk(node.body, (child) => {
      if (!ts.isCallExpression(child)) return;
      const call = child.expression;
      if (ts.isIdentifier(call)) {
        if (call.text === "withActionService") item.guarded = true;
        item.calls.add(imports.get(call.text) ?? `${path}:${call.text}`);
      }
      if (
        ts.isPropertyAccessExpression(call) &&
        /^(?:insert|update|delete)$/.test(call.name.text) &&
        ts.isIdentifier(call.expression) &&
        /^(?:db|tx)$/.test(call.expression.text)
      )
        item.writes = true;
    });
    functions.set(`${path}:${node.name.text}`, item);
  }
}
let changed = true;
while (changed) {
  changed = false;
  for (const item of functions.values()) {
    if (!item.writes && [...item.calls].some((key) => functions.get(key)?.writes)) {
      item.writes = true;
      changed = true;
    }
  }
}

it("admits every exported record writer before SQL, validation and no-effect returns", () => {
  // Taskspace compatibility wrappers choose shared admission or the local observation
  // boundary. Their delegated methods are exercised by the portable enrollment suite.
  const taskspaceDelegates = new Set([
    "addTaskspace",
    "addTaskspaceInTx",
    "updateTaskspace",
    "updateTaskspaceName",
    "updateTaskspaceNameInTx",
    "updateTaskspaceLocation",
    "updateTaskspaceLocationInTx",
    "deleteTaskspaceInTx",
  ]);
  const unguarded: string[] = [];
  for (const item of functions.values()) {
    if (!item.exported || !item.writes || item.guarded) continue;
    if (item.path === join(api, "taskspace.ts") && taskspaceDelegates.has(item.node.name!.text))
      continue;
    unguarded.push(`${relative(repository, item.path)}:${item.node.name!.text}`);
  }
  expect(unguarded).toEqual([]);
  // Keep the audit connected to the actual indirect writers, including empty batch paths.
  for (const [file, method] of [
    ["card/create.ts", "addCards"],
    ["glue.ts", "unglueCards"],
    ["inventory/repair.ts", "repairInventories"],
    ["composite/move.ts", "moveCardsToNamespace"],
  ]) {
    expect(functions.get(`${join(api, file)}:${method}`)?.writes).toBe(true);
  }
});

it("keeps application shared-row SQL inside core handlers and recorded imports", () => {
  const shared = new Set([
    "namespaceTable",
    "partitionTable",
    "layerTable",
    "scopeTable",
    "taskspaceTable",
    "inventoryTable",
    "cardTable",
    "glueTable",
    "glueRelTable",
    "scopeRelTable",
    "scopeAreaTable",
    "warpTable",
  ]);
  const writes: string[] = [];
  for (const path of sources(resolve("packages/kozane/src"))) {
    const module = parse(path);
    const tables = new Set(shared);
    for (const statement of module.statements) {
      if (!ts.isImportDeclaration(statement)) continue;
      const bindings = statement.importClause?.namedBindings;
      if (!bindings || !ts.isNamedImports(bindings)) continue;
      for (const binding of bindings.elements) {
        if (shared.has(binding.propertyName?.text ?? binding.name.text))
          tables.add(binding.name.text);
      }
    }
    walk(module, (node) => {
      if (ts.isTaggedTemplateExpression(node) || ts.isStringLiteral(node)) {
        const text = ts.isTaggedTemplateExpression(node)
          ? node.template.getText(module)
          : node.text;
        if (
          /\b(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|REPLACE\s+INTO|UPDATE|DELETE\s+FROM)\s+["`[]?(?:namespace|partition|layer|scope|taskspace|inventory|card|glue|glue_rel|scope_rel|scope_area|warp)["`\]]?(?=[\s(])/i.test(
            text,
          )
        ) {
          writes.push(`${relative(repository, path)}:shared SQL literal`);
        }
      }
      if (
        !ts.isCallExpression(node) ||
        !ts.isPropertyAccessExpression(node.expression) ||
        !/^(?:insert|update|delete)$/.test(node.expression.name.text)
      )
        return;
      const table = node.arguments[0];
      const name =
        table &&
        (ts.isIdentifier(table)
          ? table.text
          : ts.isPropertyAccessExpression(table)
            ? table.name.text
            : undefined);
      if (name && tables.has(name))
        writes.push(
          `${relative(repository, path)}:${module.getLineAndCharacterOfPosition(node.getStart(module)).line + 1}`,
        );
    });
  }
  expect(writes).toEqual([]);
});

it("keeps portable shared handlers free of host filesystem dependencies", () => {
  const hostImports: string[] = [];
  for (const path of [
    ...sources(resolve("packages/core/src/services")),
    ...sources(resolve("packages/core/src/api")),
    resolve("packages/core/src/actions/service-registry.ts"),
  ]) {
    const module = parse(path);
    walk(module, (node) => {
      const specifier =
        ts.isImportDeclaration(node) || ts.isExportDeclaration(node)
          ? node.moduleSpecifier
          : ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword
            ? node.arguments[0]
            : undefined;
      if (
        specifier &&
        ts.isStringLiteral(specifier) &&
        /^(?:node:)?(?:fs|child_process)(?:\/|$)|lib\/server\//.test(specifier.text)
      )
        hostImports.push(`${relative(repository, path)}:${specifier.text}`);
    });
  }
  expect(hostImports).toEqual([]);
});

it("routes application action producers through managed or explicitly trusted capture", () => {
  const unhosted: string[] = [];
  const producers: string[] = [];
  for (const path of sources(resolve("packages/kozane/src"))) {
    const module = parse(path);
    const calls = new Set<string>();
    walk(module, (node) => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression))
        calls.add(node.expression.text);
    });
    if (![...calls].some((name) => /^(?:runActionGroup|composeActions(?:V\d+)?)$/.test(name)))
      continue;
    producers.push(relative(repository, path));
    if (
      [
        "runCliAction",
        "runHostedCliAction",
        "serviceActionHost",
        "runWithCapturedActionImages",
      ].some((name) => calls.has(name))
    )
      continue;
    if (path === resolve("packages/kozane/src/cli/lib/db-json/import-action.ts")) {
      // Compatibility replacement checks enrollment inside the root writer lock.
      // The managed import suite also proves supplied capture cannot bypass this refusal.
      expect(module.text).toContain("SELECT 1 FROM action_workspace_enrollment LIMIT 1");
      expect(module.text).toContain("Legacy JSON replacement is unavailable after enrollment");
      continue;
    }
    unhosted.push(relative(repository, path));
  }
  expect(unhosted).toEqual([]);
  expect(producers).toContain("packages/kozane/src/db/service-actions.ts");
  expect(producers).toContain("packages/kozane/src/cli/lib/namespace-seed-action.ts");
});
