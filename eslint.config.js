import tseslint from "typescript-eslint";
import tsdoc from "eslint-plugin-tsdoc";

export default tseslint.config(
  {
    ignores: ["dist/**", "api-docs/**"],
  },
  ...tseslint.configs.recommended,
  {
    rules: {
      // Require braces on every if/for/while body, even single-statement ones.
      curly: ["error", "all"],
    },
  },
  {
    // Comments follow TSDoc, see CLAUDE.md's "Code style".
    files: ["**/*.ts"],
    plugins: { tsdoc },
    rules: {
      "tsdoc/syntax": "warn",
    },
  },
);
