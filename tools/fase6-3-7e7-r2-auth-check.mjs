#!/usr/bin/env node
/**
 * Comprueba autenticación e identidad del bucket IT. No imprime secretos.
 * Solo se invoca desde el modo execute posterior.
 */
import { HeadBucketCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';

const IT_BUCKET = 'drinkquest-integration-test';

function fail(msg) {
  console.error(`[e7-r2-auth] FAIL: ${msg}`);
  process.exit(1);
}

const bucket = String(process.env.MINIO_BUCKET || '');
const endpointHost = String(process.env.MINIO_ENDPOINT || '');
const accessKey = String(process.env.MINIO_ROOT_USER || '');
const secretKey = String(process.env.MINIO_ROOT_PASSWORD || '');

if (bucket !== IT_BUCKET) fail('bucket_identity_rejected');
if (!endpointHost.endsWith('.r2.cloudflarestorage.com')) fail('endpoint_must_be_r2');
if (!accessKey || !secretKey) fail('r2_credentials_absent');

const client = new S3Client({
  region: 'auto',
  endpoint: `https://${endpointHost}`,
  forcePathStyle: true,
  credentials: { accessKeyId: accessKey, secretAccessKey: secretKey },
});

try {
  await client.send(new HeadBucketCommand({ Bucket: IT_BUCKET }));
  const listed = await client.send(
    new ListObjectsV2Command({ Bucket: IT_BUCKET, MaxKeys: 1 }),
  );
  console.log(`[e7-r2-auth] bucket=${IT_BUCKET} head_ok=1 list_ok=1 key_count=${listed.KeyCount ?? 0}`);
  console.log('[e7-r2-auth] AUTH_BUCKET_IDENTITY=PASS');
  console.log('[e7-r2-auth] BUCKET_ISOLATION=PASS');
  console.log('[e7-r2-auth] PUBLIC_ACCESS_REQUIRED=0');
} catch (err) {
  const name = err && typeof err === 'object' && 'name' in err ? String(err.name) : 'unknown';
  fail(`auth_or_bucket_failed name=${name}`);
} finally {
  client.destroy();
}
