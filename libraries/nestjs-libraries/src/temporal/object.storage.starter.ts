import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { TemporalService } from 'nestjs-temporal-core';
import { objectStorageConfig } from '@gitroom/helpers/utils/object.storage';

const START_ATTEMPTS = 20;
const START_PAUSE_MS = 30_000;

/** Starts the transfer of the uploads together with the orchestrator. */
@Injectable()
export class ObjectStorageStarter implements OnApplicationBootstrap {
  private readonly _logger = new Logger(ObjectStorageStarter.name);

  constructor(private _temporalService: TemporalService) {}

  async onApplicationBootstrap() {
    if (objectStorageConfig()) {
      await this.start();
    }
  }

  // After a restart of the server Temporal can come up later than we do. The
  // orchestrator does not wait for the next attempts.
  private async start(attempt = 1): Promise<void> {
    try {
      await this._temporalService.client
        .getRawClient()
        .workflow.start('objectStorageWorkflowV1', {
          workflowId: 'object-storage',
          taskQueue: 'main',
          workflowIdConflictPolicy: 'USE_EXISTING',
        });
    } catch (error) {
      if (attempt >= START_ATTEMPTS) {
        this._logger.error(
          'Failed to start the transfer of the uploads',
          error
        );
        return;
      }
      setTimeout(() => this.start(attempt + 1), START_PAUSE_MS).unref();
    }
  }
}
