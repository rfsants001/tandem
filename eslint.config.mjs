import tsParser from "@typescript-eslint/parser";
import { packageBoundaries } from "./tools/eslint/package-boundaries.mjs";

export default [
  {
    ignores: ["**/dist/**", "**/schemas/**", "upstream/**", "local/**", "builds/**", "installers/**"],
  },
  {
    files: ["**/*.{js,cjs,mjs,ts,cts,mts}"],
    plugins: { tandem: { rules: { "package-boundaries": packageBoundaries } } },
    rules: { "tandem/package-boundaries": "error" },
  },
  {
    files: ["**/*.{ts,cts,mts}"],
    languageOptions: { parser: tsParser },
  },
];
