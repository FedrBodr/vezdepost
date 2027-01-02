import { Injectable } from '@nestjs/common';
import { Activity, ActivityMethod } from 'nestjs-temporal-core';
import { ObjectStorageTransfer } from '@gitroom/nestjs-libraries/upload/object.storage.transfer';
import { withHeartbeat } from '@gitroom/nestjs-libraries/temporal/temporal.heartbeat';

@Injectable()
@Activity()
export class ObjectStorageActivity {
  private _transfer = new ObjectStorageTransfer();

  @ActivityMethod()
  async transferUploads() {
    return withHeartbeat(() => this._transfer.run());
  }
}
