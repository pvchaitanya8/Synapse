import { forceCenter, forceCollide, forceLink, forceManyBody, forceSimulation, type SimulationLinkDatum, type SimulationNodeDatum } from 'd3-force'

export type LayoutNode = SimulationNodeDatum & { id: string; degree: number }
export type LayoutLink<N extends LayoutNode = LayoutNode> = SimulationLinkDatum<N> & { sourceKey: string; targetKey: string }
export type GraphLayoutRequest = { nodes: LayoutNode[]; links: LayoutLink[]; width: number; height: number; reducedMotion: boolean }
export type GraphLayoutControl = { type: 'pause' | 'resume' }
export type GraphLayoutMessage = GraphLayoutRequest | GraphLayoutControl

export function createGraphSimulation<N extends LayoutNode>(nodes: N[], links: LayoutLink<N>[], width: number, height: number) {
  return forceSimulation(nodes)
    .force('link', forceLink<N, LayoutLink<N>>(links).id(node => node.id).distance(112))
    .force('charge', forceManyBody().strength(-260))
    .force('collision', forceCollide<N>().radius(node => Math.max(24, 17 + node.degree * 2)))
    .force('center', forceCenter(width / 2, height / 2))
    .alphaDecay(0.07)
}

export function settleGraphSimulation<N extends LayoutNode>(simulation: ReturnType<typeof createGraphSimulation<N>>) {
  simulation.stop().tick(Math.ceil(Math.log(simulation.alphaMin()) / Math.log(1 - simulation.alphaDecay())))
}
