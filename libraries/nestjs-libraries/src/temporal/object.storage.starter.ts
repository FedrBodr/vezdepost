import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { TemporalService } from 'nestjs-temporal-core';
import { objectStorageConfig } from '@gitroom/helpers/utils/object.storage';

/** Starts the transfer of the uploads together with the orchestrator. */
@Injectable()
export class ObjectStorageStarter implements OnApplicationBootstrap {
  private readonly _logger = new Logger(ObjectStorageStarter.name);

  constructor(private _temporalService: TemporalService) {}

  async onApplicationBootstrap() {
    if (!objectStorageConfig()) {
      return;
    }

    try {
      await this._temporalService.client
        .getRawClient()
        .workflow.start('objectStorageWorkflowV1', {
          workflowId: 'object-storage',
          taskQueue: 'main',
          workflowIdConflictPolicy: 'USE_EXISTING',
        });
    } catch (error) {
      this._logger.error('Failed to start the transfer of the uploads', error);
    }
  }
}
