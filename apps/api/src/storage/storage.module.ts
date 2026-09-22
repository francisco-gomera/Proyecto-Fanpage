import { Global, Module } from '@nestjs/common';
import { OBJECT_STORAGE } from './object-storage.port';
import { S3StorageAdapter } from './s3-storage.adapter';
@Global()
@Module({
  providers: [S3StorageAdapter, { provide: OBJECT_STORAGE, useExisting: S3StorageAdapter }],
  exports: [OBJECT_STORAGE],
})
export class StorageModule {}
