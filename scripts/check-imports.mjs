// Импорт из чужого модуля — только через его index.ts (docs/code-rules.md).
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve, relative, sep } from 'node:path';

const MODULES = resolve('src/modules');
const files = execSync('git ls-files src/modules', { encoding: 'utf8' })
  .split('\n')
  .filter((f) => f.endsWith('.ts'));

function moduleOf(absPath) {
  const rel = relative(MODULES, absPath);
  return rel.startsWith('..') ? null : rel.split(sep)[0];
}

const errors = [];
for (const file of files) {
  const own = moduleOf(resolve(file));
  const text = readFileSync(file, 'utf8');
  for (const [, spec] of text.matchAll(/from\s+['"](\.[^'"]+)['"]/g)) {
    const target = resolve(dirname(file), spec);
    const other = moduleOf(target);
    if (!other || other === own) continue;
    const inside = relative(resolve(MODULES, other), target);
    if (inside !== 'index.ts') errors.push(`${file}: импорт во внутренности модуля ${other} (${spec})`);
  }
}
if (errors.length > 0) {
  console.error('Нарушены границы модулей:');
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}
console.log(`Границы модулей в порядке (${files.length} файлов).`);
