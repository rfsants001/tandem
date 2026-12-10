import { readFileSync, readdirSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const protectedDirectories = ["apps", "games"];
const protectedPackages = new Map();

for (const directory of protectedDirectories) {
  for (const entry of readdirSync(join(root, directory), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    try {
      const manifest = JSON.parse(readFileSync(join(root, directory, entry.name, "package.json"), "utf8"));
      if (typeof manifest.name === "string") protectedPackages.set(manifest.name, directory);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
}

function targetDirectory(specifier, filename) {
  if (specifier.startsWith(".") || isAbsolute(specifier)) {
    return relative(root, resolve(dirname(filename), specifier)).split(sep)[0];
  }
  const segments = specifier.split("/");
  const packageName = segments[0].startsWith("@") ? segments.slice(0, 2).join("/") : segments[0];
  return protectedPackages.get(packageName);
}

export const packageBoundaries = {
  meta: {
    type: "problem",
    schema: [],
    messages: { blocked: "Workspace code cannot import from '{{directory}}/' here." },
  },
  create(context) {
    const sourceDirectory = relative(root, context.filename).split(sep)[0];
    function inspect(node) {
      if (!node) return;
      const specifier = node.type === "TemplateLiteral" && node.expressions.length === 0
        ? node.quasis[0].value.cooked
        : node.value;
      if (typeof specifier !== "string") return;
      const directory = targetDirectory(specifier, context.filename);
      if ((directory === "games" && sourceDirectory !== "games")
        || (directory === "apps" && sourceDirectory === "packages")) {
        context.report({ node, messageId: "blocked", data: { directory } });
      }
    }

    return {
      ImportDeclaration: (node) => inspect(node.source),
      ExportAllDeclaration: (node) => inspect(node.source),
      ExportNamedDeclaration: (node) => inspect(node.source),
      ImportExpression: (node) => inspect(node.source),
      TSExternalModuleReference: (node) => inspect(node.expression),
      CallExpression(node) {
        if (node.callee.type === "Identifier" && node.callee.name === "require") inspect(node.arguments[0]);
      },
    };
  },
};
