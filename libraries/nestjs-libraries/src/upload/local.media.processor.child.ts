// An orchestrator process for local.media.processor.processes.spec.ts: answers
// calls to its own LocalMediaProcessor over IPC
import { LocalMediaProcessor } from './local.media.processor';

const processor: any = new LocalMediaProcessor();

process.on('message', async ({ call, method, arg }: any) => {
  try {
    process.send!({ call, value: await processor[method](arg) });
  } catch (err) {
    process.send!({ call, error: (err as Error).message });
  }
});
process.on('disconnect', () => process.exit());
process.send!({ ready: true });
