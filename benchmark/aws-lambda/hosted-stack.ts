import {
  App,
  Duration,
  LegacyStackSynthesizer,
  RemovalPolicy,
  Stack,
  type StackProps,
} from 'aws-cdk-lib'
import * as iam from 'aws-cdk-lib/aws-iam'
import * as lambda from 'aws-cdk-lib/aws-lambda'
import * as logs from 'aws-cdk-lib/aws-logs'
import * as s3 from 'aws-cdk-lib/aws-s3'
import { builds, functionName, sizes } from './hosted-plan.ts'

// hosted.ts starts this file with the name of the run and of its bucket.
const { BENCHMARK_ID: id, BENCHMARK_BUCKET: bucketName } = process.env
if (!id || !bucketName) throw new Error('Start benchmark/aws-lambda/hosted.ts instead.')

const legacy = new LegacyStackSynthesizer()
const props: StackProps = {
  stackName: id,
  // No bootstrap stack is needed, because the code is in the bucket already.
  synthesizer: {
    bind: legacy.bind.bind(legacy),
    addFileAsset: legacy.addFileAsset.bind(legacy),
    addDockerImageAsset: legacy.addDockerImageAsset.bind(legacy),
    synthesize: legacy.synthesize.bind(legacy),
  },
  description: 'Temporary functions for a PureJsImage benchmark. Delete this stack at any time.',
}
const app = new App()
const stack = new Stack(app, id, props)
const role = new iam.Role(stack, 'Role', {
  assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com'),
})
const bucket = s3.Bucket.fromBucketName(stack, 'Bucket', bucketName)
role.addToPolicy(
  new iam.PolicyStatement({
    actions: ['s3:GetObject'],
    resources: [bucket.arnForObjects('input/*')],
  }),
)
role.addToPolicy(
  new iam.PolicyStatement({
    actions: ['s3:PutObject'],
    resources: [bucket.arnForObjects('output/*')],
  }),
)
for (const build of builds)
  for (const size of sizes) {
    const name = functionName(id, build, size)
    const key = `${build}-${size.architecture}-${size.memoryMB}`
    const logGroup = new logs.LogGroup(stack, `Log-${key}`, {
      logGroupName: `/aws/lambda/${name}`,
      removalPolicy: RemovalPolicy.DESTROY,
      retention: logs.RetentionDays.ONE_DAY,
    })
    logGroup.grantWrite(role)
    new lambda.Function(stack, `Function-${key}`, {
      functionName: name,
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture:
        size.architecture === 'arm64' ? lambda.Architecture.ARM_64 : lambda.Architecture.X86_64,
      handler: 'index.handler',
      code: lambda.Code.fromBucket(bucket, `code/${build}.zip`),
      memorySize: size.memoryMB,
      timeout: Duration.minutes(2),
      role,
      logGroup,
    })
  }
app.synth()
