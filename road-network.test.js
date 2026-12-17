"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const roads = require("./road-network.js");

function straightGraph() {
  return roads.buildGraph([{
    id: 20,
    nodes: [1, 2, 3],
    geometry: [
      { lat: 36.35, lon: 138.15 },
      { lat: 36.35, lon: 138.151 },
      { lat: 36.35, lon: 138.152 },
    ],
  }]);
}

test("snaps GPS samples to OSM geometry and records only newly walked ranges", () => {
  const graph = straightGraph();
  const start = roads.snapPoint([36.35001, 138.1501], graph, 5);
  const end = roads.snapPoint([36.35001, 138.1519], graph, 5);
  assert.ok(start);
  assert.ok(end);

  const route = roads.findRoute(start, end, graph, 250);
  assert.ok(route);
  assert.ok(route.segments.length >= 2);

  const savedEdges = {};
  const firstDistance = roads.addRoute(savedEdges, route);
  const repeatedDistance = roads.addRoute(savedEdges, roads.findRoute(end, start, graph, 250));
  assert.ok(firstDistance > 150);
  assert.equal(repeatedDistance, 0);
  assert.ok(Math.abs(roads.totalDistance(savedEdges) - firstDistance) < 0.001);
});

test("does not invent a route across disconnected streets", () => {
  const graph = roads.buildGraph([
    { id: 1, nodes: [1, 2], geometry: [{ lat: 36.35, lon: 138.15 }, { lat: 36.35, lon: 138.151 }] },
    { id: 2, nodes: [3, 4], geometry: [{ lat: 36.36, lon: 138.16 }, { lat: 36.36, lon: 138.161 }] },
  ]);
  const start = roads.snapPoint([36.35, 138.1505], graph, 5);
  const end = roads.snapPoint([36.36, 138.1605], graph, 5);
  assert.ok(start);
  assert.ok(end);
  assert.equal(roads.findRoute(start, end, graph, 500), null);
});

test("rejects location jumps and implausible walking speeds", () => {
  const start = [36.35, 138.15];
  assert.equal(roads.isPlausibleStep(start, [36.3501, 138.15], 10, 55, 6), true);
  assert.equal(roads.isPlausibleStep(start, [36.351, 138.15], 10, 55, 6), false);
  assert.equal(roads.isPlausibleStep(start, [36.3501, 138.15], 0, 55, 6), false);
});

test("the bundled demo anchors connect on the local OpenStreetMap network", () => {
  const data = JSON.parse(fs.readFileSync("roads.json", "utf8"));
  const graph = roads.buildGraph(data.elements);
  const start = roads.snapPoint([36.3508, 138.1578], graph, 45);
  const end = roads.snapPoint([36.3517, 138.1605], graph, 45);
  assert.ok(start);
  assert.ok(end);
  const route = roads.findRoute(start, end, graph, 1200);
  assert.ok(route);
  assert.ok(route.length > 200);
  assert.ok(route.segments.length > 1);
});
