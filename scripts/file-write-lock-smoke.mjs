import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { withFileWriteLocks } from '../dist/fsOps.js';

async function withinTimeout(operation, label) {
  let timeout;
  try {
    return await Promise.race([
      operation,
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error(`file lock timed out: ${label}`)), 5000);
      })
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

const tempRoot = await fs.realpath(os.tmpdir());
const fixture = await fs.mkdtemp(path.join(tempRoot, 'codexpro-file-lock-'));
try {
  const target = path.join(fixture, 'z-target');
  const alias = path.join(fixture, 'a-alias');
  const existing = path.join(target, 'nested', 'existing.txt');
  const aliased = path.join(alias, 'nested', 'existing.txt');
  const other = path.join(fixture, 'm-other.txt');
  await fs.mkdir(path.dirname(existing), { recursive: true });
  await fs.writeFile(existing, 'fixture\n');
  await fs.symlink(target, alias, process.platform === 'win32' ? 'junction' : 'dir');

  let calls = 0;
  const task = () => ++calls;
  assert.equal(await withinTimeout(withFileWriteLocks([existing, aliased], task), 'existing alias'), 1);
  const missing = path.join('nested', 'new-directory', 'missing.txt');
  assert.equal(await withinTimeout(withFileWriteLocks([
    path.join(target, missing), path.join(alias, missing)
  ], task), 'missing alias'), 2);

  // The raw paths sort in opposite orders; both batches cover the same two keys.
  let active = false;
  const checkExclusive = async () => {
    assert.equal(active, false, 'overlapping batches must not run concurrently');
    active = true;
    try {
      await fs.readFile(existing);
      return ++calls;
    } finally {
      active = false;
    }
  };
  const results = await withinTimeout(Promise.all([
    withFileWriteLocks([aliased, other], checkExclusive),
    withFileWriteLocks([existing, other], checkExclusive)
  ]), 'oppositely ordered alias batches');
  assert.deepEqual(results.sort(), [3, 4]);

  const failure = new Error('test callback failed');
  await assert.rejects(withinTimeout(withFileWriteLocks([existing, aliased, other], () => {
    throw failure;
  }), 'failing callback'), (error) => error === failure);
  assert.equal(await withinTimeout(withFileWriteLocks([aliased, other], task), 'reacquire after failure'), 5);
} finally {
  assert.equal(path.dirname(await fs.realpath(fixture)), tempRoot);
  await fs.rm(fixture, { recursive: true, force: true });
}

console.log('file write lock smoke passed');
