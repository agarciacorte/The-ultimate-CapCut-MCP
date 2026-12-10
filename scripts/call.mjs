import { readFile } from 'node:fs/promises';
import { withClient, call } from './client.mjs';

try {
  const [, , name = 'healthcheck', file] = process.argv;
  const args = file ? JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, '')) : {};
  console.log(JSON.stringify(await withClient(client => call(client, name, args)), null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
