const { createHash } = require('node:crypto');
const { readdirSync, readFileSync } = require('node:fs');
const { join, relative } = require('node:path');

// Updates carry only JavaScript. Anything that can change the native part gives a new runtime version,
// so an installed app never receives an update that needs modules it does not have.
const hash = createHash('sha256');
const native = ['plugins', 'modules', 'targets'].flatMap((dir) => readdirSync(join(__dirname, dir), { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => join(relative(__dirname, entry.parentPath), entry.name))).sort();
for (const file of ['package.json', 'package-lock.json', 'app.json', 'certs/updates-certificate.pem', ...native]) {
  hash.update(readFileSync(join(__dirname, file)));
}
const runtimeVersion = hash.digest('hex').slice(0, 16);

module.exports = ({ config }) => ({ ...config, runtimeVersion });
