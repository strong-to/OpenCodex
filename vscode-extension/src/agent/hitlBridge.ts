export type HitlKind = 'write_file' | 'run_command' | 'risk'

export interface HitlRequest {
  id: string
  kind: HitlKind
  title: string
  detail: string
  description: string
  preview?: string
}

export type HitlRequestFn = (req: Omit<HitlRequest, 'id'>) => Promise<boolean>

export type HitlEmitter = (req: HitlRequest) => void

/**
 * HITL 桥：Agent 侧 await 确认，UI 侧通过 respond 解除挂起
 */
export class HitlBridge {
  private pending = new Map<string, (approved: boolean) => void>()
  private seq = 0
  private emit: HitlEmitter

  constructor(emit: HitlEmitter) {
    this.emit = emit
  }

  request: HitlRequestFn = req => {
    const id = `hitl_${Date.now()}_${++this.seq}`
    return new Promise<boolean>(resolve => {
      this.pending.set(id, resolve)
      this.emit({ ...req, id })
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id)
          resolve(false)
        }
      }, 120_000)
    })
  }

  respond(id: string, approved: boolean): boolean {
    const resolve = this.pending.get(id)
    if (!resolve) return false
    this.pending.delete(id)
    resolve(approved)
    return true
  }

  clear(): void {
    for (const [, resolve] of this.pending) {
      resolve(false)
    }
    this.pending.clear()
  }
}
