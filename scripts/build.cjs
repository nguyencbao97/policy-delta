'use strict';
// Compile a portable report viewer. Only the three named synthetic examples
// are embedded. There is no scanner for other JSON files on the build machine.
const fs = require('node:fs');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8').replace(/\r\n/g, '\n');
const examples = ['before', 'after', 'checks'].map(name => JSON.parse(read('examples/' + name + '.json')));
const parts = {
  STYLE: read('src/viewer.css'),
  ENGINE: read('src/compare.js'),
  EXAMPLES: JSON.stringify(examples).replaceAll('<', '\\u003c'),
  VIEWER: read('src/viewer.js')
};
const result = read('src/viewer.html').replace(/@@([A-Z]+)@@/g, (_, key) => parts[key]);
const output = path.join(__dirname, '..', 'docs', 'index.html');
if (process.argv.includes('--check')) {
  if (read('docs/index.html') !== result) {
    console.error('Viewer is out of date. Run npm run build and commit docs/index.html.');
    process.exitCode = 1;
  } else console.log('Portable viewer matches the source files.');
} else {
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, result);
  console.log('Built docs/index.html');
}
