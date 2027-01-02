import { Injectable } from '@nestjs/common';
import { Activity, ActivityMethod } from 'nestjs-temporal-core';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { Integration } from '@prisma/client';
import {
  RefreshIntegrationService,
  sealRefreshed,
} from '@gitroom/nestjs-libraries/integrations/refresh.integration.service';

@Injectable()
@Activity()
export class IntegrationsActivity {
  constructor(
    private _integrationService: IntegrationService,
    private _refreshIntegrationService: RefreshIntegrationService
  ) {}

  @ActivityMethod()
  async getIntegrationsById(id: string, orgId: string) {
    return this._integrationService.getIntegrationById(orgId, id);
  }

  // Not an activity: Temporal registers "refreshToken" from PostActivity,
  // which refreshes without the scheduled flag. refreshTokenWorkflow (v1)
  // still calls that name; refreshTokenWorkflowV2 uses scheduledRefreshToken.
  async refreshToken(integration: Integration) {
    return this._refreshIntegrationService.refresh(integration, '', {
      scheduled: true,
    });
  }

  // A transient provider failure is thrown for the activity retry instead of
  // disconnecting the channel (see RefreshIntegrationService.refreshProcess)
  @ActivityMethod()
  async scheduledRefreshToken(integration: Integration) {
    const refresh = await this._refreshIntegrationService.refresh(
      integration,
      '',
      { scheduled: true }
    );
    return refresh && sealRefreshed(refresh);
  }
}
