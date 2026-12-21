// 刷新合并器：同一时间只跑一个任务，执行期间再次触发只记一次尾部重跑。
// TFS 面板用它合并连发的 tfs.changed，避免多条全量 tf status 排进 core 的同工作区串行队列，
// 让刷新指示器在文件批量新增后仍能很快停下。
export class RefreshCoalescer {
  private active: Promise<void> | null = null
  private again = false

  constructor(private readonly task: () => Promise<void>) {}

  get running(): boolean {
    return this.active !== null
  }

  run(): Promise<void> {
    if (this.active) {
      this.again = true
      return this.active
    }
    const cycle = (async () => {
      try {
        do {
          this.again = false
          await this.task()
        } while (this.again)
      } finally {
        this.active = null
      }
    })()
    this.active = cycle
    return cycle
  }
}
