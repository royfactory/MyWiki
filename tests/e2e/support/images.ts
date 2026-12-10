import { createRequire } from 'node:module';

// 테스트 이미지 생성·검사용. sharp는 apps/server 의존성을 그대로 빌려 쓴다(제품 코드는 건드리지 않음)
const require = createRequire(new URL('../../../apps/server/package.json', import.meta.url));
export const sharp: any = require('sharp');

export async function png(w: number, h: number, color = { r: 200, g: 40, b: 40 }): Promise<Buffer> {
  return sharp({ create: { width: w, height: h, channels: 3, background: color } })
    .png()
    .toBuffer();
}
export async function gif(w = 20, h = 20): Promise<Buffer> {
  return sharp({ create: { width: w, height: h, channels: 3, background: { r: 1, g: 2, b: 3 } } })
    .gif()
    .toBuffer();
}
/** GPS EXIF가 들어간 JPEG */
export async function jpegWithGps(w = 1600, h = 900): Promise<Buffer> {
  return sharp({
    create: { width: w, height: h, channels: 3, background: { r: 10, g: 120, b: 200 } },
  })
    .jpeg()
    .withExif({
      IFD0: { Make: 'LibroQA', Model: 'E2E' },
      IFD3: {
        GPSLatitudeRef: 'N',
        GPSLatitude: '37/1 33/1 0/1',
        GPSLongitudeRef: 'E',
        GPSLongitude: '126/1 58/1 0/1',
      },
    } as any)
    .toBuffer();
}
export async function meta(buf: Buffer) {
  return sharp(buf).metadata();
}

// e2e 버킷(libro-e2e) 직접 읽기 — 서버가 만든 파생 파일 확인용(읽기만)
const s3req = createRequire(new URL('../../../packages/providers/package.json', import.meta.url));
const { S3Client, GetObjectCommand, ListObjectsV2Command } = s3req('@aws-sdk/client-s3');
const s3 = new S3Client({
  endpoint: process.env.LIBRO_S3_ENDPOINT ?? 'http://localhost:8433',
  region: process.env.LIBRO_S3_REGION ?? 'us-east-1',
  forcePathStyle: true,
  credentials: {
    accessKeyId: process.env.LIBRO_S3_ACCESS_KEY ?? 'libro-dev',
    secretAccessKey: process.env.LIBRO_S3_SECRET_KEY ?? 'libro-dev-secret',
  },
});
const BUCKET = process.env.LIBRO_S3_BUCKET ?? 'libro-e2e';
export async function s3Get(key: string): Promise<Buffer> {
  const r = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
  return Buffer.from(await r.Body.transformToByteArray());
}
export async function s3List(prefix: string): Promise<string[]> {
  const r = await s3.send(new ListObjectsV2Command({ Bucket: BUCKET, Prefix: prefix }));
  return (r.Contents ?? []).map((c: any) => c.Key);
}
