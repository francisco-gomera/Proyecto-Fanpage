import fs from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Injectable } from '@nestjs/common';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { ObjectStoragePort } from './object-storage.port';
@Injectable()
export class S3StorageAdapter implements ObjectStoragePort {
  private client = new S3Client({
    region: process.env.OBJECT_STORAGE_REGION,
    endpoint: process.env.OBJECT_STORAGE_ENDPOINT,
    forcePathStyle: process.env.OBJECT_STORAGE_FORCE_PATH_STYLE === 'true',
    credentials: {
      accessKeyId: process.env.OBJECT_STORAGE_ACCESS_KEY_ID!,
      secretAccessKey: process.env.OBJECT_STORAGE_SECRET_ACCESS_KEY!,
    },
  });
  private bucket = process.env.OBJECT_STORAGE_BUCKET!;
  async presignUpload(key: string, contentType: string, sizeBytes: number) {
    const expiresIn = 600;
    const url = await getSignedUrl(
      this.client,
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ContentType: contentType,
        ContentLength: sizeBytes,
      }),
      { expiresIn },
    );
    return { url, headers: { 'content-type': contentType }, expiresIn };
  }
  async presignDownload(key: string, expiresIn = 3600) {
    return getSignedUrl(this.client, new GetObjectCommand({ Bucket: this.bucket, Key: key }), {
      expiresIn,
    });
  }
  async exists(key: string): Promise<boolean> {
    try {
      await this.head(key);
      return true;
    } catch {
      return false;
    }
  }
  async head(key: string) {
    let lastError: any;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const value = await this.client.send(
          new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
        );
        return {
          sizeBytes: value.ContentLength ?? 0,
          contentType: value.ContentType,
          checksum: value.ChecksumSHA256 ?? value.ETag,
        };
      } catch (err: any) {
        lastError = err;
        const isNotFound =
          err.name === 'NotFound' ||
          err.name === 'NoSuchKey' ||
          err.$metadata?.httpStatusCode === 404;
        if (isNotFound) {
          throw err;
        }
        if (attempt < 2) {
          await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
          continue;
        }
        throw err;
      }
    }
    throw lastError;
  }
  async delete(key: string) {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }
  async downloadToFile(key: string, destinationFilePath: string): Promise<void> {
    const res = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    if (!res.Body) throw new Error('Empty object body from S3');
    const writeStream = fs.createWriteStream(destinationFilePath);
    await pipeline(res.Body as any, writeStream);
  }
  async uploadFromFile(key: string, sourceFilePath: string, contentType: string): Promise<number> {
    const stats = await fs.promises.stat(sourceFilePath);
    const readStream = fs.createReadStream(sourceFilePath);
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: readStream,
        ContentType: contentType,
        ContentLength: stats.size,
      }),
    );
    return stats.size;
  }
}
