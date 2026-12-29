import tseslint from "typescript-eslint";
import jsdoc from "eslint-plugin-jsdoc";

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
        plugins: { jsdoc },
        rules: {
            // Only exported functions need a comment. `@param` and `@returns` are optional, but a
            // `@param` must name a real parameter.
            "jsdoc/require-jsdoc": [
                "error",
                {
                    publicOnly: true,
                    require: {
                        FunctionDeclaration: true,
                        ArrowFunctionExpression: true,
                        FunctionExpression: true,
                        MethodDefinition: true,
                    },
                },
            ],
            "jsdoc/check-param-names": ["error", { checkDestructured: false, disableMissingParamChecks: true }],
            // TypeScript already has the types, and a misspelled tag is an error.
            "jsdoc/no-types": "error",
            "jsdoc/check-tag-names": ["error", { definedTags: ["remarks"] }],
        },
    },
);
