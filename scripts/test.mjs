import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const files = readdirSync('test').filter((file) => file.endsWith('.test.mjs')).sort();
if (files.length === 0) throw new Error('No test files found');
const result = spawnSync(process.execPath, ['--test', ...files.map((file) => `test/${file}`)], { stdio: 'inherit' });
if (result.error) throw result.error;
if (result.signal) throw new Error(`Tests terminated by ${result.signal}`);
process.exitCode = result.status ?? 1;
