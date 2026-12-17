import brandMark from '../assets/brand-mark.png'

// 品牌标记直接使用安装包/任务栏同一份图标资源，保证侧栏与任务栏、托盘完全一致。
export function BrandMark({ size = 26 }: { size?: number }) {
  return (
    <img
      src={brandMark}
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
      draggable={false}
    />
  )
}
