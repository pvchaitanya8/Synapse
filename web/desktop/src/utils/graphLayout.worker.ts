import { createGraphSimulation, settleGraphSimulation, type GraphLayoutMessage } from './graphSimulation'

export type GraphLayoutFrame = { positions: Float64Array; settled: boolean }

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<GraphLayoutMessage>) => void) | null
  postMessage: (message: GraphLayoutFrame, transfer: ArrayBuffer[]) => void
}

let activeSimulation: ReturnType<typeof createGraphSimulation> | null = null
let reducedMotion = false

scope.onmessage = ({ data }) => {
  if ('type' in data) {
    if (data.type === 'pause') activeSimulation?.stop()
    else if (!reducedMotion && activeSimulation && activeSimulation.alpha() > activeSimulation.alphaMin()) activeSimulation.restart()
    return
  }
  activeSimulation?.stop()
  reducedMotion = data.reducedMotion
  const simulation = createGraphSimulation(data.nodes, data.links, data.width, data.height)
  activeSimulation = simulation
  const publish = (settled = false) => {
    const positions = new Float64Array(data.nodes.length * 4)
    data.nodes.forEach((node, index) => {
      positions[index * 4] = node.x ?? 0
      positions[index * 4 + 1] = node.y ?? 0
      positions[index * 4 + 2] = node.vx ?? 0
      positions[index * 4 + 3] = node.vy ?? 0
    })
    scope.postMessage({ positions, settled }, [positions.buffer])
  }
  if (data.reducedMotion) {
    settleGraphSimulation(simulation)
    publish(true)
  } else {
    let previous = 0
    publish()
    simulation.on('tick', () => {
      const now = performance.now()
      if (now - previous < 33) return
      previous = now
      publish()
    }).on('end', () => publish(true))
  }
}
