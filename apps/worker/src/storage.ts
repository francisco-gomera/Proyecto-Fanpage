import fs from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

export class WorkerStorage {
  private client = new S3Client({
    region: process.env.OBJECT_STORAGE_REGION,
    endpoint: process.env.OBJECT_STORAGE_ENDPOINT,
    forcePathStyle: process.env.OBJECT_STORAGE_FORCE_PATH_STYLE === 'true',
    credentials: {
      accessKeyId: process.env.OBJECT_STORAGE_ACCESS_KEY_ID!,
      secretAccessKey: process.env.OBJECT_STORAGE_SECRET_ACCESS_KEY!,
    },
  });

  async exists(key: string): Promise<boolean> {
    try {
      await this.client.send(
        new HeadObjectCommand({ Bucket: process.env.OBJECT_STORAGE_BUCKET!, Key: key }),
      );
      return true;
    } catch {
      return false;
    }
  }

  async delete(key: string) {
    await this.client.send(
      new DeleteObjectCommand({ Bucket: process.env.OBJECT_STORAGE_BUCKET!, Key: key }),
    );
  }

  getUrl(key: string) {
    return getSignedUrl(
      this.client,
      new GetObjectCommand({ Bucket: process.env.OBJECT_STORAGE_BUCKET!, Key: key }),
      { expiresIn: 7200 },
    );
  }

  async downloadToFile(key: string, destinationPath: string): Promise<void> {
    const res = await this.client.send(
      new GetObjectCommand({ Bucket: process.env.OBJECT_STORAGE_BUCKET!, Key: key }),
    );
    if (!res.Body) {
      throw new Error(`S3 object body is empty for key: ${key}`);
    }
    const writeStream = fs.createWriteStream(destinationPath);
    await pipeline(res.Body as Readable, writeStream);
  }

  async getStream(key: string, offset = 0): Promise<{ stream: Readable; sizeBytes: number }> {
    const head = await this.client.send(
      new HeadObjectCommand({ Bucket: process.env.OBJECT_STORAGE_BUCKET!, Key: key }),
    );
    const sizeBytes = head.ContentLength ?? 0;
    const res = await this.client.send(
      new GetObjectCommand({
        Bucket: process.env.OBJECT_STORAGE_BUCKET!,
        Key: key,
        ...(offset > 0 ? { Range: `bytes=${offset}-` } : {}),
      }),
    );
    if (!res.Body) {
      throw new Error(`S3 object body is empty for key: ${key}`);
    }
    return { stream: res.Body as Readable, sizeBytes };
  }

  async uploadFromFile(key: string, filePath: string, contentType: string): Promise<void> {
    const fileStream = fs.createReadStream(filePath);
    const fileStat = fs.statSync(filePath);
    await this.client.send(
      new PutObjectCommand({
        Bucket: process.env.OBJECT_STORAGE_BUCKET!,
        Key: key,
        Body: fileStream,
        ContentLength: fileStat.size,
        ContentType: contentType,
      }),
    );
  }
}
