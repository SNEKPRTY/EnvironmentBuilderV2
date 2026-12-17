import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { loadScene, validateManifest, type Cloud } from '@automataframework/splat'
import { solvePose, type Rig } from '@portable-scene/player'
import { palette } from './palette.ts'

const colors = new Set(palette)

export interface StagedCastStudioActor {
  id: 'cast-a' | 'cast-b' | string
  base: 'studio-m' | 'studio-f'
  headJointIndex: number
  wardrobeFile: string
  wardrobeSha256: string
  cardsFile: string
  cardsSha256: string
  lashesFile?: string
  lashesSha256?: string
}

export interface StagedCastSpec {
  actors: { id: string; rig: Rig }[]
  manifest: ReturnType<typeof validateManifest>
  studio?: { version: 1; actors: StagedCastStudioActor[] }
}

/** The neutral export tags jacket, trousers and footwear as regions 5–7.
 * Test the samples too, so changing only the palette declaration cannot pass. */
export function checkOutfit(cloud: Pick<Cloud, 'regions' | 'positions' | 'colors'>, height: number) {
  const counts = new Uint32Array(11)
  for (const [i, region] of cloud.regions.entries()) {
    const k = 4 * i, c = cloud.colors
    if (!colors.has((c[k]! << 16) | (c[k + 1]! << 8) | c[k + 2]!) || c[k + 3] !== 255) {
      throw Error('Expected opaque Resurrect 64 actor colors')
    }
    const x = Math.abs(cloud.positions[3 * i]!) / height, y = cloud.positions[3 * i + 1]! / height
    if (region >= counts.length || (region === 0 && x < 0.085 && y > 0.14 && y < 0.78)) {
      throw Error('Unsupported or uncovered actor region')
    }
    counts[region]!++
  }
  if (counts[5]! < 0.1 * cloud.regions.length || counts[6]! < 0.1 * cloud.regions.length ||
      counts[7]! < 0.01 * cloud.regions.length) throw Error('Expected jacket, trousers and shoes')
}

function cleanRig(input: Rig, count: number): Rig {
  const { height, joints } = input
  if (!Number.isFinite(height) || height <= 0 || joints.length !== count) throw Error('Invalid actor binding')
  const rig = {
    height,
    joints: joints.map(({ name, parent, position }, i) => {
      if (!/^[a-zA-Z0-9_-]{1,64}$/.test(name) || !Number.isInteger(parent) || parent >= i ||
          parent < (i ? 0 : -1) || !Array.isArray(position) || position.length !== 3 ||
          !position.every(Number.isFinite)) throw Error('Invalid actor joint')
      return { name, parent, position }
    }),
  }
  if (!solvePose(rig, { idle: 1 }).palette.every(Number.isFinite)) throw Error('Invalid actor pose')
  return rig
}

/** Validate the complete neutral pair. Emit just one verified buffer and one-resource manifest. */
export async function scaleReference(folder: string, resources: Map<string, Buffer>) {
  const read = (name: string) => readFile(join(folder, name))
  const behavior = JSON.parse((await read('behavior.json')).toString())
  if (behavior.version !== '1.0' || behavior.player !== '1.0.0' || behavior.hz !== 60 ||
      !Array.isArray(behavior.actors) || behavior.actors.length !== 2 ||
      JSON.stringify(behavior.palette) !== JSON.stringify(palette)) throw Error('Expected neutral Resurrect 64 pair')
  const manifest = validateManifest(await read('manifest.json'))
  const ids = new Set(behavior.actors.map((a: { resource: string }) => a.resource))
  if (ids.size !== 2 || manifest.resources.length !== 2 || manifest.instances.length !== 2 ||
      manifest.resources.some(r => r.layout !== 'skin4' || !ids.has(r.id)) ||
      new Set(manifest.instances.map(i => i.resource)).size !== 2) throw Error('Invalid actor bindings')
  const buffers = new Map<string, Buffer>()
  const pair = await loadScene(manifest, async file => {
    const bytes = await read(file)
    buffers.set(file, bytes)
    return bytes
  })
  const models = behavior.actors.map((a: { resource: string; rig: Rig }) => {
    const row = manifest.resources.find(r => r.id === a.resource)!
    const rig = cleanRig(a.rig, row.jointCount)
    checkOutfit(pair.clouds.get(a.resource)!, rig.height)
    return { rig, row }
  })
  const { rig, row } = models[1]!
  const id = 'scale', file = 'scale.bin'
  if (resources.has(file)) throw Error('Reserved actor filename ' + file)
  resources.set(file, buffers.get(row.file)!)
  const single = validateManifest({
    version: '1.0',
    required: ['spheres', 'skin4'],
    resources: [{ ...row, id, file }],
    instances: [{ id, resource: id, region: id, transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] }],
    regions: [{ id, bounds: [-rig.height, 0, -rig.height, rig.height, rig.height * 1.1, rig.height], dependencies: [] }],
  })
  return { rig, manifest: single }
}

/** Private SNEKPRTY studio Cast staging (Midnight & Juniper from FigureBuilderV2 review). */
export async function stageStudioCast(folder: string, resources: Map<string, Buffer>): Promise<StagedCastSpec> {
  const read = (name: string) => readFile(join(folder, name))
  const behavior = JSON.parse((await read('behavior.json')).toString())
  if (behavior.version !== '1.0' || behavior.hz !== 60 || !Array.isArray(behavior.actors) || behavior.actors.length !== 2) {
    throw Error('Expected FigureBuilderV2 review behavior.json with 2 actors')
  }
  const manifest = validateManifest(await read('manifest.json'))
  const buffers = new Map<string, Buffer>()
  await loadScene(manifest, async file => {
    const bytes = await read(file)
    buffers.set(file, bytes)
    return bytes
  })
  const actors: { id: string; rig: Rig }[] = []
  const stagedResources: typeof manifest.resources = []
  const stagedInstances: typeof manifest.instances = []
  for (let idx = 0; idx < behavior.actors.length; idx++) {
    const entry = behavior.actors[idx] as { resource: string; rig: Rig }
    const row = manifest.resources.find(r => r.id === entry.resource)
    if (!row || row.layout !== 'skin4') throw Error('Invalid studio actor resource ' + entry.resource)
    const rig = cleanRig(entry.rig, row.jointCount)
    const id = idx === 0 ? 'cast-a' : 'cast-b'
    const file = id + '.bin'
    if (resources.has(file)) throw Error('Reserved studio actor filename ' + file)
    resources.set(file, buffers.get(row.file)!)
    actors.push({ id, rig })
    stagedResources.push({ ...row, id, file })
    stagedInstances.push({
      id,
      resource: id,
      region: 'cast',
      transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    })
  }
  const castManifest = validateManifest({
    version: '1.0',
    required: ['spheres', 'skin4'],
    resources: stagedResources,
    instances: stagedInstances,
    regions: [{ id: 'cast', bounds: [-25, -1, -15, 50, 15, 40], dependencies: [] }],
  })

  const studioPath = join(folder, 'cast-studio.json')
  if (!existsSync(studioPath)) {
    return { actors, manifest: castManifest }
  }

  const studioRaw = JSON.parse((await read('cast-studio.json')).toString()) as {
    version?: unknown
    actors?: unknown
  }
  if (!studioRaw || typeof studioRaw !== 'object' || Array.isArray(studioRaw) || studioRaw.version !== 1 ||
      !Array.isArray(studioRaw.actors) || studioRaw.actors.length !== actors.length) {
    throw Error('Expected cast-studio.json version 1 with 2 actors')
  }

  const rootDir = resolve(folder)
  const seenStudioIds = new Set<string>()
  const sha256Of = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
  const readVerifiedAsset = async (
    srcFile: unknown,
    expectedSha: unknown,
    dstFile: string,
    label: string,
  ): Promise<string> => {
    if (typeof srcFile !== 'string' || !srcFile) throw Error(`Missing ${label} filename in cast-studio.json`)
    if (typeof expectedSha !== 'string' || !/^[0-9a-fA-F]{64}$/.test(expectedSha)) {
      throw Error(`Invalid ${label} SHA-256 digest in cast-studio.json`)
    }
    const resolvedSrc = resolve(rootDir, srcFile)
    if (resolvedSrc !== rootDir && !resolvedSrc.startsWith(rootDir + sep)) {
      throw Error(`Unsafe ${label} path in cast-studio.json: ${srcFile}`)
    }
    const bytes = await readFile(resolvedSrc)
    const digest = expectedSha.toLowerCase()
    if (sha256Of(bytes) !== digest) {
      throw Error(`SHA-256 digest mismatch for ${label} (${srcFile})`)
    }
    if (resources.has(dstFile)) throw Error('Reserved studio asset filename ' + dstFile)
    resources.set(dstFile, bytes)
    return digest
  }

  const studioActors: StagedCastStudioActor[] = []
  for (let idx = 0; idx < actors.length; idx++) {
    const rawBehavior = behavior.actors[idx] as { resource: string }
    const stagedActor = actors[idx]!
    const entry = studioRaw.actors[idx] as Record<string, unknown> | null
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw Error(`Invalid cast-studio.json actor entry at index ${idx}`)
    }
    const entryId = entry.id
    if (typeof entryId !== 'string' || (entryId !== rawBehavior.resource && entryId !== stagedActor.id) ||
        seenStudioIds.has(entryId)) {
      throw Error(`Invalid or mismatched cast-studio.json actor id: ${String(entryId)}`)
    }
    seenStudioIds.add(entryId)

    const base = entry.base
    if (base !== 'studio-m' && base !== 'studio-f') {
      throw Error(`Invalid cast-studio.json actor base for ${entryId}: ${String(base)}`)
    }
    const headJointIndex = entry.headJointIndex
    if (typeof headJointIndex !== 'number' || !Number.isInteger(headJointIndex) ||
        headJointIndex < 0 || headJointIndex >= stagedActor.rig.joints.length) {
      throw Error(`Invalid cast-studio.json headJointIndex for ${entryId}: ${String(headJointIndex)}`)
    }

    const wardrobeFile = `${stagedActor.id}-wardrobe.bin`
    const wardrobeSha256 = await readVerifiedAsset(
      entry.wardrobeFile,
      entry.wardrobeSha256,
      wardrobeFile,
      `${stagedActor.id} wardrobe`,
    )
    const cardsFile = `${stagedActor.id}-cards.bin`
    const cardsSha256 = await readVerifiedAsset(
      entry.cardsFile,
      entry.cardsSha256,
      cardsFile,
      `${stagedActor.id} cards`,
    )

    const hasLashesFile = entry.lashesFile !== undefined
    const hasLashesSha = entry.lashesSha256 !== undefined
    if (hasLashesFile !== hasLashesSha) {
      throw Error(`Incomplete lashes fields in cast-studio.json for ${entryId}`)
    }

    let lashesFile: string | undefined
    let lashesSha256: string | undefined
    if (hasLashesFile) {
      lashesFile = `${stagedActor.id}-lashes.bin`
      lashesSha256 = await readVerifiedAsset(
        entry.lashesFile,
        entry.lashesSha256,
        lashesFile,
        `${stagedActor.id} lashes`,
      )
    }

    studioActors.push({
      id: stagedActor.id,
      base,
      headJointIndex,
      wardrobeFile,
      wardrobeSha256,
      cardsFile,
      cardsSha256,
      ...(lashesFile && lashesSha256 ? { lashesFile, lashesSha256 } : {}),
    })
  }

  return { actors, manifest: castManifest, studio: { version: 1, actors: studioActors } }
}
