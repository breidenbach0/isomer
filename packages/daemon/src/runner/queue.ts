export interface QueuedJob {
  taskId: string;
  profileId: string;
  profileMaxConcurrency: number;
  projectKey?: string;
  run: () => Promise<void>;
}

export class TaskScheduler {
  private readonly queue: QueuedJob[] = [];
  private activeGlobal = 0;
  private readonly activePerProfile = new Map<string, number>();
  private readonly activeProjects = new Map<string, number>();

  constructor(private readonly getMaxGlobal: () => number) {}

  enqueue(job: QueuedJob): void {
    this.queue.push(job);
    this.drain();
  }

  cancelQueued(taskId: string): boolean {
    const idx = this.queue.findIndex((j) => j.taskId === taskId);
    if (idx === -1) return false;
    this.queue.splice(idx, 1);
    return true;
  }

  getStats(): { activeGlobal: number; activeProjects: number; queued: number } {
    return {
      activeGlobal: this.activeGlobal,
      activeProjects: this.activeProjects.size,
      queued: this.queue.length,
    };
  }

  drain(): void {
    if (this.queue.length === 0) return;
    const maxGlobal = Math.max(1, this.getMaxGlobal());
    let idx = 0;
    while (idx < this.queue.length) {
      const job = this.queue[idx];
      const profileActive = this.activePerProfile.get(job.profileId) ?? 0;
      const profileCap = Math.max(1, job.profileMaxConcurrency);

      // When projectKey is supplied, maxGlobal caps distinct concurrent project MicroVMs;
      // multiple agents targeting an already-active project VM share it freely.
      const hasCapacity = job.projectKey
        ? this.activeProjects.has(job.projectKey) || this.activeProjects.size < maxGlobal
        : this.activeGlobal < maxGlobal;

      if (profileActive < profileCap && hasCapacity) {
        this.queue.splice(idx, 1);
        this.activeGlobal += 1;
        this.activePerProfile.set(job.profileId, profileActive + 1);
        if (job.projectKey) {
          this.activeProjects.set(
            job.projectKey,
            (this.activeProjects.get(job.projectKey) ?? 0) + 1,
          );
        }

        void job
          .run()
          .catch(() => {
            // Errors are recorded inside executor
          })
          .finally(() => {
            this.activeGlobal = Math.max(0, this.activeGlobal - 1);
            const cur = (this.activePerProfile.get(job.profileId) ?? 1) - 1;
            if (cur <= 0) {
              this.activePerProfile.delete(job.profileId);
            } else {
              this.activePerProfile.set(job.profileId, cur);
            }
            if (job.projectKey) {
              const projCur = (this.activeProjects.get(job.projectKey) ?? 1) - 1;
              if (projCur <= 0) {
                this.activeProjects.delete(job.projectKey);
              } else {
                this.activeProjects.set(job.projectKey, projCur);
              }
            }
            this.drain();
          });
      } else {
        idx += 1;
      }
    }
  }
}
