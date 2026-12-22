import { readFileSync } from 'node:fs';
import { defineConfig } from 'tsup';

const { version } = JSON.parse(readFileSync('./package.json', 'utf8'));

export default defineConfig({
  entry: ['src/index.ts', 'src/cli.ts', 'src/mcp.ts'],
  define: { 'process.env.EMAILS_HELP_PKG_VERSION': JSON.stringify(version) },
  format: ['esm', 'cjs'],
  dts: true,
  clean: true,
  target: 'node18',
  // The CLI is run directly, so it keeps its shebang and an .js extension
  // in both formats; the library gets .cjs for the require path.
  outExtension: ({ format }) => ({ js: format === 'cjs' ? '.cjs' : '.js' }),
});
