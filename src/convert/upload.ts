import type { Change } from '../programs/types.ts'
import type { DataRequest } from './data.ts'
import type { Written } from './encode.ts'
import type { PhotoJob, Plan } from './photo.ts'
import type { ConvertFacts, ConvertOptions, ConvertPlan, SourceDescription } from './types.ts'

export interface UploadOptions extends Pick<ConvertOptions, 'describe' | 'verify'> {
  readonly declared?: { readonly extension?: string; readonly mimeType?: string }
  readonly prepareUpload?: typeof prepareUpload
}
export type Upload =
  | { readonly plan: Plan; readonly job: PhotoJob }
  | { readonly request: DataRequest }

export type Output = ConvertFacts & { readonly bytes?: Uint8Array }
export type Description = (
  result: Output | ConvertPlan,
  written?: Written,
) => {
  source?: SourceDescription
  changes: readonly Change[]
  report: string
}

/** Prepare before passthrough or a trial. Finish only once, with the chosen output. */
export async function prepareUpload(input: Upload) {
  const job = 'plan' in input ? input.job : input.request
  const recipe = 'plan' in input ? input.plan.recipe : input.request.recipe
  if (!recipe.metadata && !recipe.color && !job.describe && !job.verify) return
  const policy =
    recipe.metadata !== undefined || recipe.color !== undefined
      ? await (await import('./policy.ts')).preparePolicy(input)
      : undefined
  const describe = job.describe
    ? await (await import('./describe.ts')).describeSource(input)
    : undefined
  return {
    policy,
    async finish<T extends Output | ConvertPlan>(result: T, written?: Written): Promise<T> {
      const facts = describe ? { ...result, ...describe(result, written) } : result
      if (!job.verify || 'reads' in facts) return facts
      const { verifyOutput } = await import('./verify.ts')
      return { ...facts, checks: await verifyOutput(input, facts, written) }
    },
  }
}

export type PreparedUpload = NonNullable<Awaited<ReturnType<typeof prepareUpload>>>
