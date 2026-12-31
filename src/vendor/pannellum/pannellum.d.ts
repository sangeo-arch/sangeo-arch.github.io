/** Pannellum 2.5.7(MIT, COPYING) 가운데 우리가 쓰는 것만. 파일은 window.pannellum 에 스스로 붙는다 */
export interface PannellumViewer {
  getYaw(): number;
  getPitch(): number;
  getHfov(): number;
  setHfov(v: number, animated?: number | boolean): PannellumViewer;
  setYaw(v: number, animated?: number | boolean): PannellumViewer;
  setPitch(v: number, animated?: number | boolean): PannellumViewer;
  setUpdate(on: boolean): PannellumViewer;
  resize(): void;
  destroy(): void;
  on(type: string, fn: (arg?: unknown) => void): PannellumViewer;
}
declare global {
  interface Window {
    pannellum?: { viewer(el: HTMLElement, config: Record<string, unknown>): PannellumViewer };
  }
}
