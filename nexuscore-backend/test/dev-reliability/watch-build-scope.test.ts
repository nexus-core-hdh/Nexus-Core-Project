// Dev watch mode restarts the API after every successful compile, and each restart takes it offline
// for roughly 7-14 s (the frontend then shows "The NexusCore API is temporarily unavailable").
// Watch mode (start:dev / start:debug -> tsconfig.watch.json) must therefore compile only what the API
// runs (src/), so saving a seed or a one-off script under prisma/ or scripts/ no longer restarts it.
// The production build (nest build -> tsconfig.build.json) must still compile prisma/ and scripts/,
// because `npm run db:setup` runs dist/prisma/setup.js and the compiled scripts. The API entry stays
// at dist/src/main.js. No database is used.
import { describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as path from 'path';
import * as ts from 'typescript';

const ROOT = path.resolve(__dirname, '../..');
const pkg = require(path.join(ROOT, 'package.json'));

function filesOf(config: string): string[] {
  const file = path.join(ROOT, config);
  const read = ts.readConfigFile(file, ts.sys.readFile);
  assert.equal(read.error, undefined, `${config} parses`);
  const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, ROOT, undefined, file);
  return parsed.fileNames.map((f) => path.relative(ROOT, f).split(path.sep).join('/'));
}

describe('watch build scope', () => {
  test('start:dev and start:debug watch with tsconfig.watch.json', () => {
    assert.match(pkg.scripts['start:dev'], /nest start --watch -p tsconfig\.watch\.json$/);
    assert.match(pkg.scripts['start:debug'], /nest start --debug --watch -p tsconfig\.watch\.json$/);
    assert.equal(pkg.scripts.build, 'nest build', 'the production build keeps tsconfig.build.json');
  });

  test('watch mode compiles src/ only: seeds and scripts are not watched', () => {
    const files = filesOf('tsconfig.watch.json');
    assert.ok(files.includes('src/main.ts'));
    assert.deepEqual(files.filter((f) => !f.startsWith('src/')), []);
    assert.equal(files.some((f) => f.endsWith('.spec.ts')), false);
  });

  test('the production build still compiles db:setup and its steps', () => {
    const files = filesOf('tsconfig.build.json');
    assert.ok(files.includes('prisma/setup.ts'));
    assert.ok(files.includes('prisma/seed.ts'));
    assert.ok(files.includes('scripts/seed-general-settings-menu-item.ts'));
    assert.equal(pkg.scripts['db:setup'], 'node dist/prisma/setup.js');
  });

  test('the API entry stays at dist/src/main.js in watch mode (rootDir ./)', () => {
    const read = ts.readConfigFile(path.join(ROOT, 'tsconfig.watch.json'), ts.sys.readFile);
    const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, ROOT);
    assert.equal(path.resolve(parsed.options.rootDir!), ROOT);
    assert.equal(path.resolve(parsed.options.outDir!), path.join(ROOT, 'dist'));
  });
});
