/** 地圖用到才載入；載入失敗只顯示提示，不影響其他操作 */
import { Component, lazy, Suspense, type ComponentProps, type ReactNode } from 'react';

const SceneMap = lazy(() => import('./map'));
class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? <p className="why">地圖無法載入，請改用 GPS 或座標設定位置</p> : this.props.children; }
}
export const LazyMap = (p: ComponentProps<typeof SceneMap>) => (
  <Boundary><Suspense fallback={<div className="empty">地圖載入中</div>}><SceneMap {...p} /></Suspense></Boundary>
);
