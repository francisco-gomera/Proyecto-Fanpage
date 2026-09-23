export const OBJECT_STORAGE = Symbol('OBJECT_STORAGE');
export type StoredObjectHead = { sizeBytes: number; contentType?: string; checksum?: string };
export interface ObjectStoragePort {
  presignUpload(
    key: string,
    contentType: string,
    sizeBytes: number,
  ): Promise<{ url: string; headers: Record<string, string>; expiresIn: number }>;
  presignDownload(key: string, expiresIn?: number): Promise<string>;
  head(key: string): Promise<StoredObjectHead>;
  exists(key: string): Promise<boolean>;
  delete(key: string): Promise<void>;
  downloadToFile(key: string, destinationFilePath: string): Promise<void>;
  uploadFromFile(key: string, sourceFilePath: string, contentType: string): Promise<number>;
}
