import { Injectable } from '@nestjs/common';
import { Activity, ActivityMethod } from 'nestjs-temporal-core';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { ObjectStorageTransfer } from '@gitroom/nestjs-libraries/upload/object.storage.transfer';
import { withHeartbeat } from '@gitroom/nestjs-libraries/temporal/temporal.heartbeat';

@Injectable()
@Activity()
export class ObjectStorageActivity {
  private _transfer = new ObjectStorageTransfer({
    queue: () => this._postsService.getQueuedPosts(),
  });

  constructor(private _postsService: PostsService) {}

  @ActivityMethod()
  async transferUploads() {
    return withHeartbeat(() => this._transfer.run());
  }
}
