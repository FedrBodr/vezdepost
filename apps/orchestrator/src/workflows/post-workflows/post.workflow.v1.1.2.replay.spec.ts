import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  bundleWorkflowCode,
  Worker,
  WorkflowBundleWithSourceMap,
} from '@temporalio/worker';
import { beforeAll, describe, expect, it } from 'vitest';

// Recorded on a local stand with made-up channels, before channel credentials
// were opened inside the activities. Never record one in production: a history
// holds the posts and the channels of real people.
const history = () =>
  JSON.parse(
    readFileSync(join(__dirname, 'post.workflow.v1.1.2.history.json'), 'utf8')
  );

let workflowBundle: WorkflowBundleWithSourceMap;

beforeAll(async () => {
  workflowBundle = await bundleWorkflowCode({
    workflowsPath: join(__dirname, 'post.workflow.v1.1.2.ts'),
    // The sources instead of dist: the aliases of tsconfig, and no .swcrc, its
    // paths are of another machine
    webpackConfigHook: (config) => ({
      ...config,
      resolve: {
        ...config.resolve,
        alias: {
          ...config.resolve?.alias,
          '@gitroom/orchestrator': join(process.cwd(), 'apps/orchestrator/src'),
          '@gitroom/nestjs-libraries': join(
            process.cwd(),
            'libraries/nestjs-libraries/src'
          ),
          '@gitroom/helpers': join(process.cwd(), 'libraries/helpers/src'),
        },
      },
      module: {
        rules: [
          {
            test: /\.ts$/,
            use: {
              loader: require.resolve('swc-loader'),
              options: {
                swcrc: false,
                jsc: { target: 'es2017', parser: { syntax: 'typescript' } },
              },
            },
          },
        ],
      },
    }),
  });
}, 60_000);

const replay = (recorded: unknown) =>
  Worker.runReplayHistory({ workflowBundle }, recorded);

describe('postWorkflowV112', () => {
  it('replays a run recorded earlier', async () => {
    await expect(replay(history())).resolves.toBeUndefined();
  });

  it('a different order of activities fails the replay', async () => {
    const changed = history();
    const first = changed.events.find(
      (event: any) => event.activityTaskScheduledEventAttributes
    );
    first.activityTaskScheduledEventAttributes.activityType.name = 'another';

    await expect(replay(changed)).rejects.toMatchObject({
      name: 'DeterminismViolationError',
    });
  });
});
