import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";

/** Production source calls `log` from @garuda/log. Tests and scripts may use console. */
const noConsole = {
  selector: "CallExpression[callee.type='MemberExpression'][callee.object.name='console']",
  message:
    "Use `log` from `@garuda/log` (`log.info`, `log.warn`, `log.error`). Direct console is only allowed in tests and scripts.",
};

/** `as unknown as` skips the type checker. Parse at the boundary, or keep the cast in an adapter file. */
const noDoubleCast = {
  selector:
    "TSAsExpression[expression.type='TSAsExpression'][expression.typeAnnotation.type='TSUnknownKeyword']",
  message:
    "Do not double-cast with `as unknown as`. Validate with a schema or an `isX` type guard. SDK, RPC, pg-mem, and WebGL casts stay in an adapter file (see the adapter override in eslint.config.js).",
};

const adapters = [
  "packages/market-data/src/phoenix.ts",
  "packages/db/src/memory.ts",
  "packages/web/src/polyfills.ts",
  "packages/web/src/components/CheckoutTransition.tsx",
  "packages/router/src/phoenix-client.ts",
];

const testsAndScripts = [
  "**/*.{test,spec}.ts",
  "**/*.{test,spec}.tsx",
  "**/test/**",
  "scripts/**",
  "packages/*/scripts/**",
  "packages/*/src/cli/**",
];

export default [
  {
    ignores: ["**/dist/**", "coverage/**", "**/*.d.ts"],
  },
  {
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        ecmaVersion: "latest",
        sourceType: "module",
        ecmaFeatures: { jsx: true },
      },
    },
    rules: {
      "no-empty": "error",
      "no-restricted-syntax": ["error", noConsole, noDoubleCast],
    },
  },
  {
    files: ["packages/web/**/*.{ts,tsx}"],
    plugins: { "react-hooks": reactHooks },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "error",
    },
  },
  {
    files: testsAndScripts,
    rules: {
      "no-restricted-syntax": "off",
    },
  },
  {
    files: ["packages/log/src/**"],
    rules: {
      "no-restricted-syntax": ["error", noDoubleCast],
    },
  },
  {
    files: adapters,
    rules: {
      "no-restricted-syntax": ["error", noConsole],
    },
  },
];
