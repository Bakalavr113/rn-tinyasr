// Writes src/catalog.ts: which file knows a language, and the hash and size of every archive.
// Run it after a change of the pinned TinyASR:
//   node scripts/catalog.mjs
// The languages come from models.json of that revision, the sizes from its file list, the hashes from
// vendor/ENGINE_VERSION and scripts/models.json. File names do not tell the languages: "en" is in four of them.
import {readFile, writeFile} from 'node:fs/promises';

const text = file => readFile(new URL('../' + file, import.meta.url), 'utf8');
const json = async url => {
  const response = await fetch(url);
  if (!response.ok) throw Error(`${url}: ${response.status}`);
  return response.json();
};
const pin = await text('vendor/ENGINE_VERSION');
const revision = pin.match(/^commit\s+([a-f0-9]{40})$/m)[1];
const repository = pin.match(/^repository\s+https:\/\/github\.com\/(\S+)$/m)[1];
const hashes = JSON.parse(await text('scripts/models.json'));
// The VAD and the files of downloadExtra().
const helpers = [...pin.matchAll(/^sha256\s+(\w{64})\s+models\/([\w.]+)\.gz$/gm)].map(([, hash, name]) => [name, hash]);
const {tree, truncated} = await json(`https://api.github.com/repos/${repository}/git/trees/${revision}?recursive=1`);
if (truncated) throw Error('Incomplete file list');
const size = name => {
  const file = tree.find(({path}) => path === `models/${name}.gz`);
  if (!file) throw Error(`No ${name} in ${revision}`);
  return file.size;
};

const archives = helpers, languages = [];
for (const entry of await json(`https://raw.githubusercontent.com/${repository}/${revision}/models.json`)) {
  const name = entry.model.match(/\/models\/([\w-]+\.tzf)\.gz$/)?.[1];
  if (!name) continue; // the helpers
  const hash = hashes[name.replace('.tzf', '')];
  if (!hash) throw Error(`No hash for ${name} in scripts/models.json`);
  archives.push([name, hash]);
  for (const code of entry.languages) {
    if (languages.some(([known]) => known === code)) throw Error(`Two models for ${code}`);
    languages.push([code, name]);
  }
}
const quote = value => `'${value}'`;
await writeFile(new URL('../src/catalog.ts', import.meta.url), `// Made by scripts/catalog.mjs from the pinned TinyASR. Do not edit.
export const revision = '${revision}';
/** \`sha256\` and \`size\` are of the .gz archive. */
export const archives: Readonly<Record<string, {sha256: string; size: number}>> = {
${archives.map(([name, hash]) => `  ${quote(name)}: {sha256: ${quote(hash)}, size: ${size(name)}},`).join('\n')}
};
export const languages: Readonly<Record<string, string>> = {
${languages.map(([code, name]) => `  ${quote(code)}: ${quote(name)},`).join('\n')}
};
`);
console.log(`${languages.length} languages, ${archives.length} archives`);
