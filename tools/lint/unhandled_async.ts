// `icaro/unhandled-async`: a promise nobody catches, so its failure is silent.
// Reports, within one file:
//   1. a statement that only calls a same-file `async function` that can reject;
//   2. an inline async arrow that can reject, passed to a call whose own result
//      is thrown away (a click handler, a timer). Not in tests (a `tests` folder
//      or a `_test` file), where `Deno.test` and the helpers around it await
//      the callback.
// "Can reject" means an `await` outside any `try` that has a `catch`, not
// counting nested functions or `await x.catch(...)`.
//
// Deno gives lint plugins no types, so this only sees what the syntax shows. It
// misses async functions imported from another file, async methods and arrows
// held in variables, a promise returned without `await` (`() => call()`),
// `for await`, an async function called where it is written, and `void call()`,
// which reads as deliberate.

/** True for `x.catch(...)`, whose await cannot reject. */
function isCaught(node: Deno.lint.Expression): boolean {
  return node.type === "CallExpression" &&
    node.callee.type === "MemberExpression" &&
    "name" in node.callee.property &&
    node.callee.property.name === "catch";
}

function isNode(value: unknown): value is Deno.lint.Node {
  return typeof value === "object" && value !== null && "type" in value &&
    typeof value.type === "string";
}

/** True if `node`, a part of a function's body, lets a rejection out. */
function escapes(node: unknown): boolean {
  if (Array.isArray(node)) return node.some(escapes);
  if (!isNode(node)) return false;
  if (/Function(Declaration|Expression)$/.test(node.type)) return false;
  if (node.type === "AwaitExpression" && !isCaught(node.argument)) return true;
  if (node.type === "TryStatement" && node.handler !== null) {
    return escapes(node.handler.body) || escapes(node.finalizer);
  }
  for (const key in node) {
    if (key !== "parent" && escapes(Reflect.get(node, key))) return true;
  }
  return false;
}

const plugin: Deno.lint.Plugin = {
  name: "icaro",
  rules: {
    "unhandled-async": {
      create(context) {
        const isTestFile = /[\\/]tests[\\/]|_test\.[jt]s$/.test(
          context.filename,
        );
        const functions = new Map<string, Deno.lint.FunctionDeclaration>();
        const calls: { call: Deno.lint.CallExpression; name: string }[] = [];
        return {
          FunctionDeclaration(node) {
            // Calling an async generator returns no promise.
            if (node.async && !node.generator && node.id !== null) {
              functions.set(node.id.name, node);
            }
          },
          ExpressionStatement({ expression }) {
            if (
              expression.type === "CallExpression" &&
              expression.callee.type === "Identifier"
            ) {
              calls.push({ call: expression, name: expression.callee.name });
            }
          },
          "CallExpression > ArrowFunctionExpression[async=true]"(node) {
            const call = node.parent;
            if (
              isTestFile === false && call.arguments.includes(node) &&
              call.parent.type === "ExpressionStatement" &&
              escapes(node.body)
            ) {
              context.report({
                node,
                message: "Async callback can reject with nobody to catch it",
                hint: "Catch the failure inside the callback",
              });
            }
          },
          // Declarations are hoisted, so calls are judged once all are known.
          "Program:exit"() {
            for (const { call, name } of calls) {
              const declared = functions.get(name);
              if (declared !== undefined && escapes(declared.body)) {
                context.report({
                  node: call,
                  message: `${name} can reject and nothing catches it`,
                  hint: "Add .catch(), or catch inside the function",
                });
              }
            }
          },
        };
      },
    },
  },
};

export default plugin;
