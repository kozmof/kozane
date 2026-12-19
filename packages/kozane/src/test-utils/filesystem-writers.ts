import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

const mutations = new Set([
  "appendFile",
  "chmod",
  "chown",
  "copyFile",
  "cp",
  "createWriteStream",
  "fchmod",
  "fchown",
  "ftruncate",
  "futimes",
  "lchmod",
  "lchown",
  "link",
  "lutimes",
  "mkdir",
  "mkdtemp",
  "open",
  "rename",
  "rm",
  "rmdir",
  "symlink",
  "truncate",
  "unlink",
  "utimes",
  "write",
  "writeFile",
  "writev",
]);
// Opens are included even for readers, since changing their flags grants write access.
const capability = (name: string) => mutations.has(name.replace(/Sync$/, ""));
const wrappers = new Map([
  [
    "image-cleanup.js",
    new Set(["archiveUnusedImage", "queueImageDeletion", "removeObservedImageFile"]),
  ],
  [
    "taskspace-files.js",
    new Set([
      "writeTaskspaceFile",
      "createTaskspaceFile",
      "createTaskspaceDirectory",
      "renameTaskspaceEntry",
      "deleteTaskspaceEntry",
    ]),
  ],
  [
    "taskspace-directory.js",
    new Set([
      "claimTaskspaceDirectory",
      "renameTaskspaceDirectory",
      "moveTaskspaceDirectory",
      "removeTaskspaceDirectory",
      "restoreTaskspaceDirectory",
      "removeEmptyDirs",
      "makeParentsInside",
    ]),
  ],
]);

/** Audit imports as well as calls, including aliases and promise namespaces. */
export function filesystemWriterCapabilities(text: string): string[] {
  const source = ts.createSourceFile("audit.ts", text, ts.ScriptTarget.Latest, true);
  const result = new Set<string>();
  const namespaces = new Set<string>();
  const opens = new Set<string>();
  const handles = new Set<string>();
  let importsFilesystem = false;
  const atomic = /(?:^|\/)atomic-write\.js$/;
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier))
      continue;
    const specifier = statement.moduleSpecifier.text;
    const filesystem = /^(?:node:)?fs(?:\/promises)?$/.test(specifier);
    const wrapper = wrappers.get(specifier.split("/").at(-1)!);
    if (!filesystem && !atomic.test(specifier) && !wrapper) continue;
    importsFilesystem ||= filesystem;
    const clause = statement.importClause;
    if (!clause || clause.isTypeOnly) continue;
    if (clause.name) namespaces.add(clause.name.text);
    const bindings = clause.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) namespaces.add(bindings.name.text);
    if (bindings && ts.isNamedImports(bindings)) {
      for (const binding of bindings.elements) {
        if (binding.isTypeOnly) continue;
        const name = binding.propertyName?.text ?? binding.name.text;
        if (name === "promises") namespaces.add(binding.name.text);
        if (filesystem && name === "open") opens.add(binding.name.text);
        if (capability(name) || name === "writeFileAtomic" || wrapper?.has(name)) result.add(name);
      }
    }
  }
  function fromNamespace(node: ts.Node): boolean {
    return (
      (ts.isIdentifier(node) && namespaces.has(node.text)) ||
      (ts.isPropertyAccessExpression(node) &&
        ["promises", "default"].includes(node.name.text) &&
        fromNamespace(node.expression))
    );
  }
  function walk(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const value = ts.isAwaitExpression(node.initializer)
        ? node.initializer.expression
        : node.initializer;
      if (
        ts.isCallExpression(value) &&
        ((ts.isIdentifier(value.expression) && opens.has(value.expression.text)) ||
          (ts.isPropertyAccessExpression(value.expression) &&
            value.expression.name.text === "open" &&
            fromNamespace(value.expression.expression)))
      )
        handles.add(node.name.text);
    }
    if (ts.isPropertyAccessExpression(node) && fromNamespace(node.expression)) {
      if (
        capability(node.name.text) ||
        node.name.text === "writeFileAtomic" ||
        [...wrappers.values()].some((methods) => methods.has(node.name.text))
      )
        result.add(node.name.text);
    }
    if (ts.isElementAccessExpression(node) && fromNamespace(node.expression))
      result.add("computed filesystem access");
    // Handle writes are not namespace calls. Keep them visible in files importing fs.
    if (
      importsFilesystem &&
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression) &&
      handles.has(node.expression.expression.text) &&
      /^(?:write|writeFile|writev|truncate|chmod|chown|utimes)$/.test(node.expression.name.text)
    )
      result.add(node.expression.name.text);
    if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require")) &&
      node.arguments.some(
        (arg) =>
          ts.isStringLiteral(arg) &&
          (/^(?:node:)?fs(?:\/promises)?$/.test(arg.text) ||
            atomic.test(arg.text) ||
            wrappers.has(arg.text.split("/").at(-1)!)),
      )
    )
      result.add("dynamic filesystem import");
    if (
      ts.isIdentifier(node) &&
      namespaces.has(node.text) &&
      !ts.isImportClause(node.parent) &&
      !ts.isNamespaceImport(node.parent) &&
      !ts.isImportSpecifier(node.parent) &&
      !(ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node) &&
      !(ts.isElementAccessExpression(node.parent) && node.parent.expression === node)
    )
      result.add("unresolved filesystem reference");
    node.forEachChild(walk);
  }
  walk(source);
  return [...result].sort();
}

export function filesystemWriters(root: string): Record<string, string[]> {
  const result: Record<string, string[]> = {};
  function scan(directory: string) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "test-utils" && entry.name !== "__screenshots__") scan(path);
      } else if (
        /\.(?:[cm]?[jt]sx?|svelte)$/.test(entry.name) &&
        !/\.(?:test|d)\.[cm]?[jt]sx?$/.test(entry.name)
      ) {
        const text = readFileSync(path, "utf8");
        const capabilities =
          entry.name.endsWith(".svelte") && /(?:node:)?fs(?:\/promises)?["']/.test(text)
            ? ["filesystem access in Svelte"]
            : filesystemWriterCapabilities(text);
        if (capabilities.length) result[relative(root, path)] = capabilities;
      }
    }
  }
  scan(root);
  return result;
}
