import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const noInnerHtml = {
  selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']",
  message: 'dangerouslySetInnerHTML is banned.',
};
// `engine.internals` is a test diagnostic. Features use the public Engine facade (docs/CLIENT-ENGINE.md "Public facade").
const noInternals = {
  selector: "MemberExpression[property.name='internals']",
  message: 'engine.internals is for tests and the engine itself. Use the public Engine methods (sealForFeature, sendCallMessage, enqueueBody, ...).',
};

export default tseslint.config(
  { ignores: ['dist', 'spike/dist', 'node_modules', 'coverage', 'test-results', 'test-results-calls', 'playwright-report'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
    rules: {
      // XSS hardening (docs/ARCHITECTURE.md section 5).
      'no-restricted-syntax': ['error', noInnerHtml, noInternals],
    },
  },
  {
    // The engine itself, its tests and test utilities may use the diagnostics handle.
    files: ['src/engine/**', '**/*.test.ts', '**/*.test.tsx', '**/*.test-util.ts', 'e2e/**'],
    rules: { 'no-restricted-syntax': ['error', noInnerHtml] },
  },
);
