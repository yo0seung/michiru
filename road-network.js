(function attachRoadNetwork(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.MichiruRoadNetwork = api;
})(globalThis, function createRoadNetwork() {
  const EARTH_RADIUS = 6371000;

  function metersBetween(a, b) {
    const lat1 = a[0] * Math.PI / 180;
    const lat2 = b[0] * Math.PI / 180;
    const dLat = (b[0] - a[0]) * Math.PI / 180;
    const dLng = (b[1] - a[1]) * Math.PI / 180;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
    return 2 * EARTH_RADIUS * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
  }

  function isPlausibleStep(start, end, elapsedSeconds, maxDistance, maxSpeed) {
    const distance = metersBetween(start, end);
    return distance <= maxDistance && elapsedSeconds > 0 && distance / elapsedSeconds <= maxSpeed;
  }

  function buildGraph(elements) {
    const graph = { edges: [], adjacency: new Map(), nodeCoords: new Map() };
    for (const way of elements) {
      if (!Array.isArray(way.nodes) || !Array.isArray(way.geometry) || way.nodes.length !== way.geometry.length) continue;
      for (let index = 0; index < way.nodes.length - 1; index += 1) {
        const aNode = String(way.nodes[index]);
        const bNode = String(way.nodes[index + 1]);
        const a = [way.geometry[index].lat, way.geometry[index].lon];
        const b = [way.geometry[index + 1].lat, way.geometry[index + 1].lon];
        const length = metersBetween(a, b);
        if (!Number.isFinite(length) || length < 0.2 || aNode === bNode) continue;

        const edge = {
          key: `${way.id}:${index}`,
          aNode,
          bNode,
          a,
          b,
          length,
        };
        graph.edges.push(edge);
        graph.nodeCoords.set(aNode, a);
        graph.nodeCoords.set(bNode, b);
        if (!graph.adjacency.has(aNode)) graph.adjacency.set(aNode, []);
        if (!graph.adjacency.has(bNode)) graph.adjacency.set(bNode, []);
        graph.adjacency.get(aNode).push({ edge, to: bNode });
        graph.adjacency.get(bNode).push({ edge, to: aNode });
      }
    }
    return graph;
  }

  function snapPoint(point, graph, maxDistance) {
    let best = null;
    for (const edge of graph.edges) {
      const latitude = point[0] * Math.PI / 180;
      const scaleX = 111320 * Math.cos(latitude);
      const scaleY = 111320;
      const bx = (edge.b[1] - edge.a[1]) * scaleX;
      const by = (edge.b[0] - edge.a[0]) * scaleY;
      const px = (point[1] - edge.a[1]) * scaleX;
      const py = (point[0] - edge.a[0]) * scaleY;
      const denominator = bx * bx + by * by;
      const t = denominator === 0 ? 0 : Math.max(0, Math.min(1, (px * bx + py * by) / denominator));
      const projected = [edge.a[0] + (edge.b[0] - edge.a[0]) * t, edge.a[1] + (edge.b[1] - edge.a[1]) * t];
      const distance = metersBetween(point, projected);
      if ((!best || distance < best.distance) && distance <= maxDistance) best = { edge, t, point: projected, distance };
    }
    return best;
  }

  function heapPush(heap, item) {
    heap.push(item);
    let index = heap.length - 1;
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2);
      if (heap[parent].priority <= item.priority) break;
      heap[index] = heap[parent];
      index = parent;
    }
    heap[index] = item;
  }

  function heapPop(heap) {
    const first = heap[0];
    const last = heap.pop();
    if (heap.length > 0) {
      let index = 0;
      while (true) {
        const left = index * 2 + 1;
        const right = left + 1;
        if (left >= heap.length) break;
        const child = right < heap.length && heap[right].priority < heap[left].priority ? right : left;
        if (heap[child].priority >= last.priority) break;
        heap[index] = heap[child];
        index = child;
      }
      heap[index] = last;
    }
    return first;
  }

  function shortestPath(graph, start, target, maxLength) {
    if (start === target) return { length: 0, steps: [] };
    const targetPoint = graph.nodeCoords.get(target);
    const frontier = [];
    const costs = new Map([[start, 0]]);
    const previous = new Map();
    heapPush(frontier, { node: start, priority: metersBetween(graph.nodeCoords.get(start), targetPoint) });

    while (frontier.length > 0) {
      const current = heapPop(frontier);
      const currentCost = costs.get(current.node);
      if (current.node === target) break;
      if (current.priority > maxLength + metersBetween(graph.nodeCoords.get(current.node), targetPoint)) continue;

      for (const link of graph.adjacency.get(current.node) || []) {
        const nextCost = currentCost + link.edge.length;
        if (nextCost > maxLength || nextCost >= (costs.get(link.to) ?? Infinity)) continue;
        costs.set(link.to, nextCost);
        previous.set(link.to, { node: current.node, edge: link.edge });
        heapPush(frontier, {
          node: link.to,
          priority: nextCost + metersBetween(graph.nodeCoords.get(link.to), targetPoint),
        });
      }
    }

    if (!costs.has(target)) return null;
    const steps = [];
    let node = target;
    while (node !== start) {
      const link = previous.get(node);
      if (!link) return null;
      steps.unshift({ edge: link.edge, fromNode: link.node, toNode: node });
      node = link.node;
    }
    return { length: costs.get(target), steps };
  }

  function findRoute(start, end, graph, maxLength = 100) {
    let best = null;
    const consider = (length, segments) => {
      if (length <= maxLength && (!best || length < best.length)) best = { length, segments };
    };

    if (start.edge.key === end.edge.key) {
      consider(Math.abs(end.t - start.t) * start.edge.length, [{
        edge: start.edge,
        fromT: start.t,
        toT: end.t,
      }]);
    }

    const startNodes = [
      { node: start.edge.aNode, t: 0 },
      { node: start.edge.bNode, t: 1 },
    ];
    const endNodes = [
      { node: end.edge.aNode, t: 0 },
      { node: end.edge.bNode, t: 1 },
    ];

    for (const startNode of startNodes) {
      const startLength = Math.abs(start.t - startNode.t) * start.edge.length;
      for (const endNode of endNodes) {
        const endLength = Math.abs(end.t - endNode.t) * end.edge.length;
        if (startLength + endLength > maxLength) continue;
        const middle = shortestPath(graph, startNode.node, endNode.node, maxLength - startLength - endLength);
        if (!middle) continue;

        const segments = [{
          edge: start.edge,
          fromT: start.t,
          toT: startNode.t,
        }];
        middle.steps.forEach((step) => {
          segments.push({
            edge: step.edge,
            fromT: step.fromNode === step.edge.aNode ? 0 : 1,
            toT: step.toNode === step.edge.aNode ? 0 : 1,
          });
        });
        segments.push({
          edge: end.edge,
          fromT: endNode.t,
          toT: end.t,
        });
        consider(startLength + middle.length + endLength, segments);
      }
    }
    return best;
  }

  function mergedRanges(ranges, fromT, toT) {
    const additions = fromT === toT ? [] : [[Math.min(fromT, toT), Math.max(fromT, toT)]];
    const sorted = [...ranges, ...additions]
      .map(([start, end]) => [Math.max(0, start), Math.min(1, end)])
      .filter(([start, end]) => end > start)
      .sort((a, b) => a[0] - b[0]);
    const merged = [];
    for (const range of sorted) {
      const last = merged[merged.length - 1];
      if (last && range[0] <= last[1] + 1e-8) last[1] = Math.max(last[1], range[1]);
      else merged.push(range);
    }
    return merged;
  }

  function rangeLength(ranges) {
    return ranges.reduce((sum, [start, end]) => sum + end - start, 0);
  }

  function addRoute(savedEdges, route) {
    let added = 0;
    for (const segment of route.segments) {
      const { edge, fromT, toT } = segment;
      const saved = savedEdges[edge.key] || {
        length: edge.length,
        coords: [edge.a, edge.b],
        ranges: [],
      };
      const previousLength = rangeLength(saved.ranges);
      saved.ranges = mergedRanges(saved.ranges, fromT, toT);
      added += (rangeLength(saved.ranges) - previousLength) * saved.length;
      savedEdges[edge.key] = saved;
    }
    return added;
  }

  function totalDistance(savedEdges) {
    return Object.values(savedEdges).reduce((sum, edge) => sum + edge.length * rangeLength(edge.ranges), 0);
  }

  function pointsForRange(coords, range) {
    const pointAt = (t) => [
      coords[0][0] + (coords[1][0] - coords[0][0]) * t,
      coords[0][1] + (coords[1][1] - coords[0][1]) * t,
    ];
    return [pointAt(range[0]), pointAt(range[1])];
  }

  return { addRoute, buildGraph, findRoute, isPlausibleStep, metersBetween, pointsForRange, snapPoint, totalDistance };
});
