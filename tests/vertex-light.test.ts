import assert from 'node:assert/strict'
import test from 'node:test'
import { queens } from '../src/block.ts'
import { compileBlock } from '../src/sectors.ts'
import { buildSectorOcclusion } from '../src/render/sector-occlusion.ts'
import { createSkyBake } from '../src/render/gl/vertex-light.ts'

test('sky bake admits more light under the apartment window and leaves runtime rays untouched', () => {
  const occ = buildSectorOcclusion(compileBlock(queens()))
  const bake = createSkyBake(occ)
  const stamp = occ.stamp
  const window = bake(-8, 3.3, 4.4, 0, 1, 0)
  const corner = bake(-9.4, 3.3, 4.4, 0, 1, 0)
  assert.ok(window > corner && window <= 1 && corner >= 0)
  assert.equal(bake(0, 30, 0, 0, 1, 0), 1)
  assert.equal(bake(0, 30, 0, 0, -1, 0), 0)
  assert.equal(occ.stamp, stamp)
  assert.equal(bake(-8, 3.3, 4.4, 0, 1, 0), window)
})
