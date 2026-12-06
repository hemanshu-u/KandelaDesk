import * as esbuild from 'esbuild';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = dirname(fileURLToPath(import.meta.url));
const isWatch = process.argv.includes('--watch');
const includeSourcemap = isWatch || process.argv.includes('--sourcemap') || process.env.NODE_ENV === 'development';

const commonOptions = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  sourcemap: includeSourcemap,
  external: ['electron'],
  logLevel: 'info',
};

const entryPoints = [
  {
    in: resolve(dir, 'src/main.ts'),
    out: resolve(dir, 'dist/main.js'),
  },
  {
    in: resolve(dir, 'src/preload.ts'),
    out: resolve(dir, 'dist/preload.js'),
  },
];

async function run() {
  if (isWatch) {
    const contexts = await Promise.all(
      entryPoints.map((entry) =>
        esbuild.context({
          ...commonOptions,
          entryPoints: [entry.in],
          outfile: entry.out,
        })
      )
    );
    await Promise.all(contexts.map((ctx) => ctx.watch()));
    console.log('[desktop] Watching main.ts and preload.ts...');
    return;
  }

  await Promise.all(
    entryPoints.map((entry) =>
      esbuild.build({
        ...commonOptions,
        entryPoints: [entry.in],
        outfile: entry.out,
      })
    )
  );
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
