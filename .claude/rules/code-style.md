# Code Style

- Language: TypeScript on Node 22 LTS. Imports use the `.ts` extension. Erasable syntax only (no enums, no parameter properties), so Node can strip types in tests.
- Formatter and linter: Biome (`biome.json`). Two-space indent, 100 columns.
  - `npm run lint`: lint and format check, writes nothing
  - `npm run format`: rewrites files: formatting plus safe lint fixes
- Type check: `npm run typecheck` (`tsc --noEmit`). esbuild only strips types.
- Tests: `npm test` builds the bundle, then runs `node --test` over `packages/*/test/**/*.test.ts`. Integration tests run the built `dist/cli.js`.
- Git access: shell out to the `git` CLI via `child_process`. No git libraries.
