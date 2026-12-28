import { ModuleRef, Reflector } from '@nestjs/core';
import { ImmichWorker, QueueName } from 'src/enum.js';
import { ConfigRepository } from 'src/repositories/config.repository.js';
import { EventRepository } from 'src/repositories/event.repository.js';
import { JobRepository } from 'src/repositories/job.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { QueueService } from 'src/services/queue.service.js';
import { WorkflowExecutionService } from 'src/services/workflow-execution.service.js';
import { ServiceMocks, newTestService } from 'test/utils.js';

const { runningQueues } = vi.hoisted(() => ({ runningQueues: new Set<string>() }));

vi.mock('bullmq', async (importOriginal) => ({
  ...(await importOriginal<typeof import('bullmq')>()),
  Worker: class {
    concurrency = 1;

    constructor(
      private name: string,
      _processor: unknown,
      options: { autorun?: boolean },
    ) {
      if (options.autorun ?? true) {
        void this.run();
      }
    }

    run() {
      runningQueues.add(this.name);
      return Promise.resolve();
    }
  },
}));

const plugin = {
  id: 'plugin-1',
  name: 'plugin',
  version: '1.0.0',
  wasmBytes: Buffer.from(''),
  methods: [{ hostFunctions: false }, { hostFunctions: true }],
};

const otherQueues = Object.values(QueueName).filter((name) => name !== QueueName.Workflow);

describe(WorkflowExecutionService.name, () => {
  let mocks: ServiceMocks;
  let eventRepository: EventRepository;

  beforeEach(() => {
    runningQueues.clear();

    const workflow = newTestService(WorkflowExecutionService);
    mocks = workflow.mocks;
    mocks.config.getWorker.mockReturnValue(ImmichWorker.Microservices);
    mocks.database.withLock.mockResolvedValue(void 0);
    mocks.plugin.getForLoad.mockResolvedValue([plugin] as never);

    const instances = new Map<unknown, unknown>([
      [Reflector, new Reflector()],
      [WorkflowExecutionService, workflow.sut],
    ]);
    const moduleRef = { get: (token: unknown) => instances.get(token) } as unknown as ModuleRef;
    const config = mocks.config as unknown as ConfigRepository;
    const logger = mocks.logger as unknown as LoggingRepository;

    eventRepository = new EventRepository(moduleRef, config, logger);
    const jobRepository = new JobRepository(moduleRef, config, eventRepository, logger);
    vi.spyOn(jobRepository, 'setup').mockReturnValue();

    const queue = newTestService(QueueService, { job: jobRepository, config });
    instances.set(QueueService, queue.sut);

    eventRepository.setup({ services: [QueueService, WorkflowExecutionService] });
  });

  describe('AppBootstrap', () => {
    it('should not process workflow jobs until plugins are loaded', async () => {
      const runningDuringLoad: string[][] = [];
      mocks.plugin.load.mockImplementation(() => {
        runningDuringLoad.push([...runningQueues]);
        return Promise.resolve();
      });

      await eventRepository.emit('AppBootstrap');

      expect(runningDuringLoad).toEqual([otherQueues, otherQueues]);
      expect(runningQueues).toContain(QueueName.Workflow);
    });

    it('should process workflow jobs when a plugin fails to load', async () => {
      mocks.plugin.load.mockRejectedValue(new Error('Unable to instantiate plugin'));

      await eventRepository.emit('AppBootstrap');

      expect(mocks.plugin.load).toHaveBeenCalledTimes(2);
      expect(runningQueues).toContain(QueueName.Workflow);
    });
  });
});
