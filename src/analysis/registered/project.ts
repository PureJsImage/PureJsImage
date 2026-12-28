import { normalizeOperationJsonObject } from '../../operations/descriptor.ts'
import {
  createOperationRegistry,
  createValueTypeRegistry,
  type OperationRegistry,
} from '../../operations/registry.ts'
import type { NormalizedScientificDatasetDescriptor } from '../../scientific/dataset.ts'
import type { ScientificDatasetIdentity } from '../../scientific/reader.ts'
import { scientificDatasetValueTypeDefinition } from '../builtins.ts'
import { hashCanonicalJson } from '../canonical-json.ts'
import {
  defineOperation,
  measurementBuild,
  measurementPolicy,
  outputType,
  roiType,
  sourceType,
} from '../measurements/graph.ts'
import {
  type AnalysisProjectV1,
  computeAnalysisProjectHashes,
  normalizeAnalysisProjectV1,
} from '../project.ts'
import {
  canonicalNormalizedRoiSemanticsJson,
  createRoiValueTypeDefinitions,
  type Roi,
} from '../roi.ts'

const token = { type: 'string', minLength: 1, maxLength: 128 }
const operation = defineOperation('registered-spectrum', 'Registered native count spectrum', {
  selectionHash: token,
  direction: token,
})
let operations: OperationRegistry | undefined

export async function registeredProject(
  image: ScientificDatasetIdentity,
  detector: ScientificDatasetIdentity,
  descriptor: NormalizedScientificDatasetDescriptor,
  roi: Roi,
  job: unknown,
  createdWith: AnalysisProjectV1['createdWith'] = measurementBuild,
) {
  const domain = 'purejsimage.roi-semantics.v1'
  const roiIdentity = {
    kind: 'semantic-json' as const,
    domain,
    sha256: await hashCanonicalJson(domain, canonicalNormalizedRoiSemanticsJson(roi)),
  }
  const parameters = normalizeOperationJsonObject({
    selectionHash: await hashCanonicalJson('purejsimage.measurements.registered.v1', job),
    direction: 'image-to-detector',
  })
  const content: Omit<AnalysisProjectV1, 'hashes'> = {
    schemaVersion: 1,
    graph: {
      schemaVersion: 1,
      inputs: [
        { name: 'image', valueType: sourceType },
        { name: 'detector', valueType: sourceType },
        { name: 'selection', valueType: roiType },
      ],
      nodes: [
        {
          id: 'measure',
          operation: { id: operation.descriptor.id, version: 1 },
          inputs: [
            { port: 'dataset', source: { kind: 'input', input: 'image' } },
            { port: 'detector', source: { kind: 'input', input: 'detector' } },
            { port: 'roi', source: { kind: 'input', input: 'selection' } },
          ],
          parameters,
        },
      ],
      outputs: [{ name: 'planes', source: { kind: 'node', nodeId: 'measure', output: 'planes' } }],
    },
    roiSet: { schemaVersion: 1, rois: [roi] },
    bindings: [
      {
        input: 'image',
        valueType: sourceType,
        identity: image,
        value: { kind: 'source', sourceReference: 'image' },
      },
      {
        input: 'detector',
        valueType: sourceType,
        identity: detector,
        value: { kind: 'source', sourceReference: 'detector' },
      },
      {
        input: 'selection',
        valueType: roiType,
        identity: roiIdentity,
        value: { kind: 'roi', roiId: roi.id },
      },
    ],
    sourceReferences: [
      { id: 'image', identity: image },
      { id: 'detector', identity: detector },
    ],
    providerPolicy: measurementPolicy,
    createdWith,
  }
  operations ??= createOperationRegistry([operation])
  const valueTypes = createValueTypeRegistry([
    scientificDatasetValueTypeDefinition,
    ...createRoiValueTypeDefinitions(descriptor),
    outputType,
  ])
  return normalizeAnalysisProjectV1(
    { ...content, hashes: await computeAnalysisProjectHashes(content) },
    { operations, valueTypes, roi: { descriptor } },
  )
}
