// client.forcegraph.js 的入口：ForceGraph3D，加上关系图「星光」画法要的几样 three（和图里用的是同一份 three）。
// 只列用到的，打包时其余的 three 摇掉。
import ForceGraph3D from '3d-force-graph'
import { AdditiveBlending, BufferAttribute, BufferGeometry, CanvasTexture, Color, Group, Points, PointsMaterial, REVISION, SRGBColorSpace, Sprite, SpriteMaterial } from 'three'

export { ForceGraph3D }
export const THREE = { AdditiveBlending, BufferAttribute, BufferGeometry, CanvasTexture, Color, Group, Points, PointsMaterial, REVISION, SRGBColorSpace, Sprite, SpriteMaterial }
