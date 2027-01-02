import { Global, Module } from '@nestjs/common';
import { UploadFactory } from './upload.factory';
import { ObjectStorageDelivery } from './object.storage.delivery';

@Global()
@Module({
  providers: [UploadFactory, ObjectStorageDelivery],
  exports: [UploadFactory, ObjectStorageDelivery],
})
export class UploadModule {}
