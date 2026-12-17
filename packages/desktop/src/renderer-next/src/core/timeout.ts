// core 的本地 RPC 没有超时；连接半开或 core 忙于别的事情时，界面上的按钮不能永远停在中间状态。
// 这里只给调用方一个上限，不取消底层请求：已经发出的操作仍会完成，读回执时按结果处理。
export function withinTimeLimit<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms)
    work.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}
