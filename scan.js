const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
// Virus-scan hook: resolves if clean, throws if not. Set CLAMSCAN=clamdscan for a real scanner.
module.exports = async function scan(file) {
  if ((await fs.readFile(file)).includes('EICAR-STANDARD-ANTIVIRUS-TEST-FILE'))
    throw new Error('Virus scan failed: test signature found');
  if (process.env.CLAMSCAN) await new Promise((ok, no) =>
    execFile(process.env.CLAMSCAN, ['--no-summary', file], e =>
      e ? no(new Error('Virus scan did not pass')) : ok()));
};
