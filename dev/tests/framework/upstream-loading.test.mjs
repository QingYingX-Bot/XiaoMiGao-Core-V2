import test from 'node:test'
import assert from 'node:assert/strict'
import { availableParallelism } from 'node:os'
import { loadConcurrency } from '../../../lib/core/plugin-load.js'
import { validateConfig } from '../../../lib/core/config/validate.js'

test('automatic plugin concurrency accepts configuration and caps CPU workers and queue size', () => {
  validateConfig('migao', { perf: { load_concurrency: 'auto' } }, 'fixture')
  assert.equal(loadConcurrency('auto', 100), Math.min(8, availableParallelism()))
  assert.equal(loadConcurrency('auto', 1), 1)
  assert.equal(loadConcurrency(2, 100), 2)
  assert.equal(loadConcurrency(10, 3), 3)
  assert.equal(loadConcurrency('auto', 0), 1)
  for (const value of [0, -1, 1.5, 'invalid'])
    assert.throws(() => validateConfig('migao', { perf: { load_concurrency: value } }, 'fixture'), /Invalid/)
})
