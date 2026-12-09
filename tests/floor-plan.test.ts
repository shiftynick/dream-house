import assert from 'node:assert/strict';
import test from 'node:test';
import { circulationEdges, getDesign, roomOpenings } from '../shared/design.ts';
import { connectedComponents } from '../shared/geometry.ts';
import { emptyScene } from '../shared/model.ts';
import {
  buildFloorPlans,
  floorPlanReadingSchema,
  floorPlanScale,
  type FloorPlanReading,
  type FloorPlanSheet,
} from '../shared/floor-plan.ts';
import type { Scene } from '../shared/model.ts';

/** Single-floor view of the multi-floor builder, as the dialog shows one floor. */
function buildFloorPlan(
  reading: FloorPlanReading,
  image: { width: number; height: number },
  base: Scene,
  { name, ...sheet }: { name: string } & Omit<FloorPlanSheet, 'reading' | 'image'>,
) {
  const build = buildFloorPlans([{ reading, image, ...sheet }], base, { name });
  return {
    ...build.floors[0],
    scene: build.scene,
    issues: build.issues,
    notes: [...build.floors[0].notes, ...build.notes],
  };
}

// 1000 × 700 px drawing at 0.015 m/px: 15 × 10.5 m single-storey ranch.
const image = { width: 1000, height: 700 };
const reading = (): FloorPlanReading =>
  floorPlanReadingSchema.parse({
    title: 'The Aspen',
    units: 'imperial',
    north: 'up',
    level: 'Main floor',
    otherLevels: [],
    rooms: [
      {
        id: 'living',
        name: 'Great Room',
        kind: 'living',
        left: 0,
        top: 0,
        right: 0.4,
        bottom: 0.5,
        dimensionLabel: '19\'8" x 17\'3"',
        widthM: 6,
        depthM: 5.25,
      },
      // Model noise: a few pixels off the shared wall line.
      {
        id: 'kitchen',
        name: 'Kitchen',
        kind: 'kitchen',
        left: 0.405,
        top: 0.004,
        right: 0.7,
        bottom: 0.5,
        widthM: 4.5,
      },
      { id: 'garage', name: 'Garage', kind: 'other', left: 0.7, top: 0, right: 1, bottom: 0.497 },
      { id: 'hall', name: 'Hall', kind: 'hall', left: 0, top: 0.5, right: 1, bottom: 0.6 },
      {
        id: 'bed-1',
        name: 'Primary Bedroom',
        kind: 'bedroom',
        left: 0,
        top: 0.6,
        right: 0.35,
        bottom: 1,
        widthM: 5.2,
        depthM: 4.2,
      },
      { id: 'bath', name: 'Bath', kind: 'bathroom', left: 0.35, top: 0.6, right: 0.55, bottom: 1 },
      {
        id: 'bed-2',
        name: 'Bedroom 2',
        kind: 'bedroom',
        left: 0.55,
        top: 0.6,
        right: 1,
        bottom: 1,
      },
    ],
    openings: [
      { id: 'front-door', kind: 'door', x: 0.2, y: 0, widthM: 0.95 },
      {
        id: 'living-kitchen',
        kind: 'open',
        x: 0.4,
        y: 0.3,
        widthM: 2,
        roomId: 'living',
        toRoomId: 'kitchen',
      },
      { id: 'kitchen-hall', kind: 'door', x: 0.55, y: 0.5 },
      { id: 'living-hall', kind: 'door', x: 0.2, y: 0.5 },
      { id: 'garage-kitchen', kind: 'door', x: 0.7, y: 0.3 },
      { id: 'garage-door', kind: 'door', x: 0.85, y: 0, widthM: 4.8 },
      { id: 'bed-1-door', kind: 'door', x: 0.2, y: 0.6 },
      { id: 'bath-door', kind: 'door', x: 0.45, y: 0.6 },
      { id: 'bed-2-door', kind: 'door', x: 0.8, y: 0.6 },
      { id: 'living-window', kind: 'window', x: 0, y: 0.25, widthM: 1.8 },
      { id: 'bed-1-window', kind: 'window', x: 0.17, y: 1 },
      { id: 'bed-2-window', kind: 'window', x: 0.78, y: 1 },
      { id: 'bath-window', kind: 'window', x: 0.45, y: 1, widthM: 0.6 },
      { id: 'kitchen-window', kind: 'window', x: 0.55, y: 0.003, widthM: 1.2 },
      { id: 'pass-through', kind: 'window', x: 0.4, y: 0.1 },
      { id: 'stray', kind: 'door', x: 0.2, y: 0.3 },
    ],
    stairs: [],
    uncertainties: ['The bath dimension label is illegible.'],
  });

test('a labelled plan becomes a connected, valid house at the printed scale', () => {
  const build = buildFloorPlan(reading(), image, emptyScene, { name: 'The Aspen' });
  assert.ok(build.scene, JSON.stringify({ notes: build.notes, issues: build.issues }));
  assert.ok(Math.abs(build.metersPerPixel! - 0.015) < 0.0005);
  assert.equal(build.wallHeightAssumed, true);
  const scene = build.scene;
  assert.equal(scene.name, 'The Aspen');
  assert.equal(scene.rooms.length, 7);
  const room = (id: string) => scene.rooms.find((r) => r.id === id)!;
  // Kitchen's noisy west edge snapped onto the living room's east wall.
  assert.ok(
    Math.abs(
      room('living').x + room('living').width / 2 - (room('kitchen').x - room('kitchen').width / 2),
    ) < 1e-6,
  );
  assert.ok(Math.abs(room('living').width - 6) < 0.1);
  assert.ok(Math.abs(room('hall').depth - 1.05) < 0.06, 'narrow hallways are kept');
  const footprintWest = Math.min(...scene.rooms.map((r) => r.x - r.width / 2));
  const footprintEast = Math.max(...scene.rooms.map((r) => r.x + r.width / 2));
  assert.ok(Math.abs(footprintWest + footprintEast) < 0.06, 'footprint is centered on the site');

  const interior = scene.rooms.map((r) => r.id);
  assert.equal(connectedComponents(interior, circulationEdges(scene)).length, 1);
  assert.equal(getDesign(scene).connections.length, 7);
  assert.equal(getDesign(scene).connections.find((c) => c.id === 'living-kitchen')?.kind, 'open');
  const front = roomOpenings(scene, 'living', 'north').find((o) => o.id === 'front-door');
  assert.equal(front?.kind, 'door');
  const garage = roomOpenings(scene, 'garage', 'north').find((o) => o.id === 'garage-door');
  assert.ok(garage && garage.width <= room('garage').width - 0.2, 'wide doors fit their wall');
  assert.equal(roomOpenings(scene, 'living', 'west')[0]?.kind, 'window');
  assert.equal(roomOpenings(scene, 'bath', 'south')[0]?.width, 0.6);

  const skipped = Object.fromEntries(
    build.openings.filter((o) => !o.built).map((o) => [o.id, o.reason]),
  );
  assert.deepEqual(Object.keys(skipped).sort(), ['pass-through', 'stray']);
  assert.match(skipped['pass-through']!, /Interior windows/);
  assert.equal(build.issues.filter((i) => i.severity === 'error').length, 0);
  const requirements = getDesign(scene).requirements.map((r) => r.id);
  assert.deepEqual(requirements, [
    'floor-plan-source',
    'floor-plan-wall-height',
    'floor-plan-note-1',
  ]);
  assert.ok(build.rooms.every((r) => r.included && r.pixels));
  assert.equal(build.rooms.find((r) => r.id === 'living')!.mismatch, undefined);
});

test('north arrow orientation rotates the plan onto the site', () => {
  const rotated = { ...reading(), north: 'right' as const };
  const build = buildFloorPlan(rotated, image, emptyScene, { name: 'Rotated' });
  assert.ok(build.scene);
  const living = build.scene.rooms.find((r) => r.id === 'living')!;
  // 6 m left-to-right on paper now runs north-south.
  assert.ok(Math.abs(living.depth - 6) < 0.1 && Math.abs(living.width - 5.25) < 0.1);
  const pixels = build.rooms.find((r) => r.id === 'living')!.pixels!;
  assert.ok(Math.abs(pixels.right - 400) < 5 && Math.abs(pixels.bottom - 350) < 5);
});

test('an unscaled reading waits for one known dimension', () => {
  const plain = reading();
  for (const room of plain.rooms) {
    delete room.widthM;
    delete room.depthM;
  }
  assert.equal(floorPlanScale(plain, image).metersPerPixel, null);
  const waiting = buildFloorPlan(plain, image, emptyScene, { name: 'Plain' });
  assert.equal(waiting.scene, null);
  assert.match(waiting.notes[0], /no scale/);
  const scaled = buildFloorPlan(plain, image, emptyScene, {
    name: 'Plain',
    metersPerPixel: 0.02,
  });
  assert.ok(scaled.scene);
  assert.ok(Math.abs(scaled.scene.rooms.find((r) => r.id === 'living')!.width - 8) < 0.1);
});

test('leaving out rooms and tiny spaces is reported instead of failing', () => {
  const source = reading();
  source.rooms.push({
    id: 'linen',
    name: 'Linen',
    kind: 'other',
    left: 0.3,
    top: 0.95,
    right: 0.35,
    bottom: 1,
  });
  const build = buildFloorPlan(source, image, emptyScene, {
    name: 'Partial',
    excludedRoomIds: ['hall'],
    wallHeight: 3,
  });
  assert.equal(build.wallHeight, 3);
  assert.equal(build.wallHeightAssumed, false);
  const linen = build.rooms.find((r) => r.id === 'linen')!;
  assert.equal(linen.included, false);
  assert.match(linen.excludedReason!, /minimum room size/);
  assert.equal(build.rooms.find((r) => r.id === 'hall')!.excludedReason, 'Left out by you.');
  assert.ok(build.notes.some((note) => /No door or stair was read into/.test(note)));
});

test('a mismatched printed dimension is flagged against the built size', () => {
  const source = reading();
  source.rooms[0].widthM = 7.5;
  source.rooms[0].dimensionLabel = '24\'7" x 17\'3"';
  const build = buildFloorPlan(source, image, emptyScene, { name: 'Mismatch' });
  assert.match(build.rooms.find((r) => r.id === 'living')!.mismatch!, /plan says 24'7"/);
});

// Upper floor drawn on its own sheet at a different scale and margin.
const upperImage = { width: 800, height: 760 };
const ux = (m: number) => (m / 0.0175 + 60) / 800;
const uz = (m: number) => (m / 0.0175 + 80) / 760;
const box = (west: number, east: number, north: number, south: number) => ({
  left: ux(west),
  right: ux(east),
  top: uz(north),
  bottom: uz(south),
});
const upper = (stairs = true): FloorPlanReading =>
  floorPlanReadingSchema.parse({
    units: 'imperial',
    north: 'up',
    level: 'Upper floor',
    otherLevels: [],
    rooms: [
      {
        id: 'bed-3',
        name: 'Bedroom 3',
        kind: 'bedroom',
        ...box(0, 5.25, 0, 5.25),
        widthM: 5.25,
        depthM: 5.25,
      },
      {
        id: 'bed-4',
        name: 'Bedroom 4',
        kind: 'bedroom',
        ...box(5.25, 10.5, 0, 5.25),
        widthM: 5.25,
      },
      { id: 'hall', name: 'Landing', kind: 'hall', ...box(0, 10.5, 5.25, 6.45) },
      { id: 'bath-2', name: 'Bath 2', kind: 'bathroom', ...box(0, 4, 6.45, 10.5) },
      {
        id: 'study',
        name: 'Study',
        kind: 'other',
        ...box(4, 10.5, 6.45, 10.5),
        widthM: 6.5,
        depthM: 4.05,
      },
    ],
    openings: [
      { id: 'bed-3-door', kind: 'door', x: ux(2.6), y: uz(5.25) },
      { id: 'bed-4-door', kind: 'door', x: ux(8), y: uz(5.25) },
      { id: 'bath-2-door', kind: 'door', x: ux(2), y: uz(6.45) },
      { id: 'study-door', kind: 'door', x: ux(7), y: uz(6.45) },
      { id: 'bed-3-window', kind: 'window', x: ux(2.6), y: uz(0) },
      { id: 'study-window', kind: 'window', x: ux(7), y: uz(10.5) },
    ],
    stairs: stairs
      ? [
          {
            note: 'Straight stair down to the main hall',
            ...box(5, 9, 5.3, 6.25),
            rises: 'right',
            leads: 'down',
          },
        ]
      : [],
    uncertainties: [],
  });
const lowerWithStair = () => {
  const source = reading();
  source.stairs = [
    {
      note: 'Straight stair up to the landing',
      left: 5 / 15,
      right: 9 / 15,
      top: 5.3 / 10.5,
      bottom: 6.25 / 10.5,
      rises: 'right',
      leads: 'up',
    },
  ];
  return source;
};

test('two floors stack at the floor height and connect through the drawn stair', () => {
  const build = buildFloorPlans(
    [
      { reading: lowerWithStair(), image },
      { reading: upper(), image: upperImage },
    ],
    emptyScene,
    { name: 'The Aspen' },
  );
  assert.ok(
    build.scene,
    JSON.stringify({
      notes: build.notes,
      issues: build.issues,
      floors: build.floors.map((f) => f.notes),
    }),
  );
  const scene = build.scene;
  assert.equal(scene.rooms.length, 12);
  assert.deepEqual(
    build.floors.map((floor) => [floor.level, floor.elevation, floor.alignment]),
    [
      ['Main floor', 0, undefined],
      ['Upper floor', 2.7, 'stairs'],
    ],
  );
  const room = (id: string) => scene.rooms.find((r) => r.id === id)!;
  // Room IDs stay unique across floors.
  assert.equal(room('hall-2').name, 'Landing');
  assert.equal(room('hall-2').elevation, 2.7);
  // The upper west wall stacks exactly on the great room's west wall.
  assert.ok(
    Math.abs(
      room('bed-3').x - room('bed-3').width / 2 - (room('living').x - room('living').width / 2),
    ) < 1e-6,
  );
  assert.ok(Math.abs(room('study').width - 6.5) < 0.1);
  assert.equal(scene.stairs.length, 1);
  const [stair] = scene.stairs;
  assert.equal(stair.rotation, 90, 'rises toward the east, as drawn');
  assert.equal(stair.rise, 2.7);
  assert.ok(Math.abs(stair.run - 4) < 0.1);
  assert.deepEqual(getDesign(scene).stairLinks, [
    { stairId: 'stair-1', lowerRoomId: 'hall', upperRoomId: 'hall-2' },
  ]);
  const interior = scene.rooms.map((r) => r.id);
  assert.equal(connectedComponents(interior, circulationEdges(scene)).length, 1);
  assert.equal(build.issues.filter((i) => i.severity === 'error').length, 0);
  assert.equal(build.floors[0].stairs[0].built, true);
  assert.equal(build.floors[1].stairs[0].matched, true);
  // The floor below is mapped into the upper drawing for the overlay.
  const great = build.floors[1].below.find(
    (b) => Math.abs(b.left - 60) < 3 && Math.abs(b.top - 80) < 3,
  );
  assert.ok(great, JSON.stringify(build.floors[1].below));
});

test('without stairs an upper floor aligns by footprint and can be nudged', () => {
  const sheets = (nudge?: { x: number; z: number }): FloorPlanSheet[] => [
    { reading: reading(), image },
    { reading: upper(false), image: upperImage, nudge },
  ];
  const aligned = buildFloorPlans(sheets(), emptyScene, { name: 'Aspen' });
  assert.equal(aligned.floors[1].alignment, 'footprint');
  assert.ok(aligned.notes.some((note) => /No door or stair was read into .*Bedroom 3/.test(note)));
  const west = (b: typeof aligned) => {
    const bed = b.scene!.rooms.find((r) => r.id === 'bed-3')!;
    return bed.x - bed.width / 2;
  };
  assert.ok(Math.abs(west(aligned) - -7.5) < 1e-6, 'north-west corners line up');
  const nudged = buildFloorPlans(sheets({ x: 4.5, z: 0 }), emptyScene, { name: 'Aspen' });
  assert.ok(Math.abs(west(nudged) - -3) < 1e-6);
});

test('a stair that cannot land on the floor above is reported, not guessed', () => {
  const lower = lowerWithStair();
  const build = buildFloorPlans(
    [
      { reading: lower, image },
      { reading: upper(false), image: upperImage, nudge: { x: 10.5, z: 0 } },
    ],
    emptyScene,
    { name: 'Aspen' },
  );
  assert.equal(build.floors[0].stairs[0].built, false);
  assert.match(build.floors[0].stairs[0].reason!, /do not land inside rooms on both floors/);
  const single = buildFloorPlans([{ reading: lower, image }], emptyScene, { name: 'Aspen' });
  assert.match(single.floors[0].stairs[0].reason!, /no imported floor above/);
});

test('default furnishings are fitted inside the imported rooms', () => {
  const build = buildFloorPlans(
    [
      { reading: lowerWithStair(), image },
      { reading: upper(), image: upperImage },
    ],
    emptyScene,
    { name: 'Aspen' },
  );
  const codes = build.issues.map((issue) => issue.code);
  for (const code of ['furniture_outside_room', 'door_swing_obstructed', 'door_approach_blocked'])
    assert.ok(!codes.includes(code), `${code} in ${codes.join(', ')}`);
  assert.ok(build.scene!.rooms.find((room) => room.id === 'living')!.furniture!.length > 0);
});
