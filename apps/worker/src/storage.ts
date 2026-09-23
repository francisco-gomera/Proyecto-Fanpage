import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, S3Client } from '@aws-sdk/client-s3';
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
}
