import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Check,
  ChevronLeft,
  ChevronRight,
  FileImage,
  Layers,
  LoaderCircle,
  Plus,
  Trash2,
  TriangleAlert,
  Upload,
} from 'lucide-react';
import { api } from './api';
import Modal from './Modal';
import { openPdf, renderPdfPage, type OpenPdf } from './pdfPages';
import { emptyScene, roomSchema, type Scene } from '../shared/model';
import { buildFloorPlans, DEFAULT_WALL_HEIGHT, type FloorPlanReading } from '../shared/floor-plan';

type PlanImage = { url: string; width: number; height: number; fileName: string };
const MAX_SIDE = 2400;
const kinds = roomSchema.shape.kind.options;

type PlanPdf = OpenPdf & { fileName: string; page: number };
/** One drawn floor under review, lowest first. */
type FloorDraft = {
  key: number;
  image: PlanImage;
  reading: FloorPlanReading;
  excluded: string[];
  wallHeight: string;
  nudge: { x: string; z: string };
};
const numberIn = (text: string, min: number, max: number) => {
  const value = Number(text);
  return text.trim() && Number.isFinite(value) && value >= min && value <= max ? value : undefined;
};
const isPdf = (file: File) => file.type === 'application/pdf' || /\.pdf$/i.test(file.name);

/** PNG keeps line work crisp; very large drawings fall back to high-quality JPEG. */
function canvasImage(canvas: HTMLCanvasElement, fileName: string): PlanImage {
  let url = canvas.toDataURL('image/png');
  if (url.length > 8_000_000) url = canvas.toDataURL('image/jpeg', 0.92);
  return { url, width: canvas.width, height: canvas.height, fileName };
}

/** Decode any browser-readable image on white and cap its size. */
async function prepareImage(file: File): Promise<PlanImage> {
  if (!file.type.startsWith('image/')) throw new Error('Choose a PDF, PNG, JPEG or WebP file.');
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error('This image could not be opened.');
  });
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const context = canvas.getContext('2d')!;
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvasImage(canvas, file.name);
}

const meters = (value: number | undefined) =>
  value === undefined ? '' : String(Math.round(value * 100) / 100);
/** Plans are often lettered in capitals; "PRIMARY BEDROOM" reads better as "Primary Bedroom". */
const tidy = (text: string) =>
  text === text.toUpperCase() && /[A-Z]/.test(text)
    ? text
        .toLowerCase()
        .replace(/(^|[\s\-—/(])([a-z])/g, (_, gap, letter) => gap + letter.toUpperCase())
    : text;
const parseMeters = (text: string) => {
  const value = Number(text);
  return text.trim() && Number.isFinite(value) && value >= 0.3 && value <= 80 ? value : undefined;
};

export default function FloorPlanImport({
  onClose,
  onBuild,
  newHouse,
  houseName,
  disabled,
}: {
  onClose: () => void;
  onBuild: (scene: Scene) => Promise<void>;
  /** True when building will create a separate house rather than fill this empty one. */
  newHouse: boolean;
  /** Name kept when the plan fills the current empty house. */
  houseName: string;
  disabled: boolean;
}) {
  const [image, setImage] = useState<PlanImage | null>(null);
  const [pdf, setPdf] = useState<PlanPdf | null>(null);
  const [loading, setLoading] = useState(false);
  const [note, setNote] = useState('');
  const [floors, setFloors] = useState<FloorDraft[]>([]);
  const [active, setActive] = useState(0);
  const [picking, setPicking] = useState(true);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState<'reading' | 'building' | null>(null);
  const [error, setError] = useState('');
  const [focus, setFocus] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const keyRef = useRef(0);

  const build = useMemo(() => {
    if (!floors.length) return null;
    return buildFloorPlans(
      floors.map((floor) => ({
        reading: floor.reading,
        image: floor.image,
        excludedRoomIds: floor.excluded,
        wallHeight: numberIn(floor.wallHeight, 2.2, 6),
        nudge: {
          x: numberIn(floor.nudge.x, -60, 60) || 0,
          z: numberIn(floor.nudge.z, -60, 60) || 0,
        },
      })),
      emptyScene,
      { name: newHouse ? name.trim() || 'Imported plan' : houseName },
    );
  }, [floors, name, newHouse, houseName]);

  // Release the previous PDF's worker resources when it is replaced or the dialog closes.
  useEffect(() => () => void pdf?.close(), [pdf?.close]);
  const showPage = async (source: PlanPdf) => {
    const canvas = await renderPdfPage(source.document, source.page, MAX_SIDE);
    const base = source.fileName.replace(/\.pdf$/i, '');
    setImage(
      canvasImage(canvas, source.document.numPages > 1 ? `${base} page ${source.page}` : base),
    );
  };
  const choose = async (file: File | undefined) => {
    if (!file) return;
    setError('');
    setLoading(true);
    try {
      if (isPdf(file)) {
        const source = { ...(await openPdf(file)), fileName: file.name, page: 1 };
        try {
          await showPage(source);
        } catch {
          void source.close();
          throw new Error('The first page of this PDF could not be rendered.');
        }
        setPdf(source);
      } else {
        setImage(await prepareImage(file));
        setPdf(null);
      }
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setLoading(false);
    }
  };
  const turnPage = async (page: number) => {
    if (!pdf || page < 1 || page > pdf.document.numPages) return;
    setError('');
    setLoading(true);
    try {
      const next = { ...pdf, page };
      await showPage(next);
      setPdf(next);
    } catch {
      setError('This page could not be rendered.');
    } finally {
      setLoading(false);
    }
  };
  /** Reads one floor and adds it above the floors already read. */
  const read = async (source: PlanImage, floor?: string) => {
    setError('');
    setBusy('reading');
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const result = await api<{ reading: FloorPlanReading }>('floor-plan/read', {
        method: 'POST',
        body: JSON.stringify({ image: source.url, note: note.trim() || undefined, floor }),
        signal: controller.signal,
      });
      const reading = {
        ...result.reading,
        title: result.reading.title && tidy(result.reading.title),
        level: tidy(result.reading.level),
        rooms: result.reading.rooms.map((room) => ({ ...room, name: tidy(room.name) })),
      };
      const draft: FloorDraft = {
        key: ++keyRef.current,
        image: source,
        reading,
        excluded: [],
        wallHeight: reading.wallHeightM ? String(reading.wallHeightM) : '',
        nudge: { x: '', z: '' },
      };
      if (!floors.length)
        setName(reading.title || source.fileName.replace(/\.[^.]+$/, '').slice(0, 100));
      setFloors((current) => [...current, draft]);
      setActive(floors.length);
      setPicking(false);
    } catch (failure) {
      if (!controller.signal.aborted) setError((failure as Error).message);
    } finally {
      abortRef.current = null;
      setBusy(null);
    }
  };
  const updateFloor = (index: number, patch: Partial<FloorDraft>) =>
    setFloors((current) =>
      current.map((floor, i) => (i === index ? { ...floor, ...patch } : floor)),
    );
  const updateRoom = (id: string, patch: Partial<FloorPlanReading['rooms'][number]>) =>
    setFloors((current) =>
      current.map((floor, i) =>
        i === active
          ? {
              ...floor,
              reading: {
                ...floor.reading,
                rooms: floor.reading.rooms.map((room) =>
                  room.id === id ? { ...room, ...patch } : room,
                ),
              },
            }
          : floor,
      ),
    );
  const moveFloor = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= floors.length) return;
    setFloors((current) => {
      const next = [...current];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
    setActive(target);
  };
  const removeFloor = (index: number) => {
    setFloors((current) => current.filter((_, i) => i !== index));
    setActive(Math.max(0, Math.min(index, floors.length - 2)));
    if (floors.length === 1) setPicking(true);
  };
  const submit = async () => {
    if (!build?.scene) return;
    setError('');
    setBusy('building');
    try {
      await onBuild(build.scene);
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const close = () => {
    abortRef.current?.abort();
    if (busy !== 'building') onClose();
  };

  const floor = floors[active];
  const floorBuild = build?.floors[active];
  const errors = build?.issues.filter((issue) => issue.severity === 'error') || [];
  const skipped = floorBuild?.openings.filter((opening) => !opening.built) || [];
  const builtRooms = floorBuild?.rooms.filter((room) => room.included) || [];
  const importedLevels = new Set(floors.map((item) => item.reading.level.toLowerCase()));
  const sameSheetLevels =
    floor?.reading.otherLevels.filter((level) => !importedLevels.has(level.toLowerCase())) || [];
  const stairsShown = floorBuild?.stairs.filter((stair) => stair.pixels) || [];

  return (
    <Modal
      title="Import a floor plan"
      subtitle="Upload a drawing of each floor. The design model reads its rooms, doors, windows and stairs; you check the reading before anything is built."
      onClose={close}
      wide
      className={!picking ? 'floor-plan-modal' : undefined}
    >
      {floors.length > 0 && (
        <div className="floor-plan-tabs" role="tablist" aria-label="Floors">
          {floors.map((item, index) => (
            <button
              key={item.key}
              role="tab"
              aria-selected={!picking && index === active}
              className={!picking && index === active ? 'active' : ''}
              disabled={!!busy}
              onClick={() => {
                setActive(index);
                setPicking(false);
              }}
            >
              <Layers size={13} /> {item.reading.level}
              {build && !build.floors[index]?.metersPerPixel && <TriangleAlert size={12} />}
            </button>
          ))}
          <button
            className={picking ? 'active' : ''}
            disabled={!!busy || floors.length >= 4}
            onClick={() => {
              setPicking(true);
              setError('');
            }}
          >
            <Plus size={13} /> Add the floor above
          </button>
        </div>
      )}
      {picking && (
        <div className="floor-plan-pick">
          {floors.length > 0 && (
            <p className="floor-plan-summary">
              Choose the drawing of the floor above {floors.at(-1)!.reading.level}. For a PDF set,
              step to its page.
            </p>
          )}
          <label className={`floor-plan-drop ${image ? 'has-image' : ''}`}>
            {loading ? (
              <span>
                <LoaderCircle size={22} className="spin" /> Opening…
              </span>
            ) : image ? (
              <img src={image.url} alt="Selected floor plan" />
            ) : (
              <span>
                <FileImage size={26} strokeWidth={1.3} />
                Choose a PDF or an image (PNG, JPEG, WebP) of the plan
              </span>
            )}
            <input
              type="file"
              accept="application/pdf,.pdf,image/png,image/jpeg,image/webp"
              disabled={!!busy || loading}
              onChange={(event) => void choose(event.target.files?.[0])}
            />
          </label>
          {pdf && pdf.document.numPages > 1 && (
            <div className="floor-plan-pages">
              <button
                className="icon-button"
                aria-label="Previous page"
                disabled={!!busy || loading || pdf.page === 1}
                onClick={() => void turnPage(pdf.page - 1)}
              >
                <ChevronLeft size={16} />
              </button>
              <span>
                Page {pdf.page} of {pdf.document.numPages} · choose the page with one floor
              </span>
              <button
                className="icon-button"
                aria-label="Next page"
                disabled={!!busy || loading || pdf.page === pdf.document.numPages}
                onClick={() => void turnPage(pdf.page + 1)}
              >
                <ChevronRight size={16} />
              </button>
            </div>
          )}
          <label className="field-label">
            Notes for the reader (optional)
            <input
              maxLength={500}
              placeholder="e.g. Dimensions are interior; read only the upper floor"
              value={note}
              disabled={!!busy}
              onChange={(event) => setNote(event.target.value)}
            />
            <small>
              A sharp drawing of one floor with printed room dimensions reads best. Reading uses one
              or two model calls and can take a couple of minutes per floor.
            </small>
          </label>
          <div className="floor-plan-actions">
            {busy === 'reading' ? (
              <button className="text-button" onClick={() => abortRef.current?.abort()}>
                Cancel
              </button>
            ) : floors.length ? (
              <button className="text-button" onClick={() => setPicking(false)}>
                <ArrowLeft size={15} /> Back to the floors
              </button>
            ) : (
              <span />
            )}
            <button
              className="primary"
              disabled={!image || !!busy || loading || disabled}
              onClick={() => image && void read(image)}
            >
              {busy === 'reading' ? (
                <>
                  <LoaderCircle size={15} className="spin" /> Reading the plan…
                </>
              ) : (
                <>
                  <Upload size={15} /> Read {floors.length ? 'this floor' : 'plan'}
                </>
              )}
            </button>
          </div>
        </div>
      )}
      {!picking && floor && floorBuild && build && (
        <div className="floor-plan-review">
          <figure className="floor-plan-figure">
            <div className="floor-plan-canvas">
              <img src={floor.image.url} alt={`${floor.reading.level} plan`} />
              <svg viewBox={`0 0 ${floor.image.width} ${floor.image.height}`} aria-hidden="true">
                {floorBuild.below.map((box, index) => (
                  <rect
                    key={`below-${index}`}
                    className="plan-below"
                    x={box.left}
                    y={box.top}
                    width={box.right - box.left}
                    height={box.bottom - box.top}
                  />
                ))}
                {floor.reading.rooms.map((source) => {
                  const room = floorBuild.rooms.find((item) => item.id === source.id)!;
                  const box = room.pixels || {
                    left: source.left * floor.image.width,
                    top: source.top * floor.image.height,
                    right: source.right * floor.image.width,
                    bottom: source.bottom * floor.image.height,
                  };
                  return (
                    <g
                      key={source.id}
                      className={`plan-room ${room.included ? 'built' : 'left-out'} ${focus === source.id ? 'focus' : ''} ${room.mismatch ? 'mismatch' : ''}`}
                    >
                      <rect
                        x={box.left}
                        y={box.top}
                        width={box.right - box.left}
                        height={box.bottom - box.top}
                      />
                      {/* Corner tag, so it does not cover the drawing's own room labels. */}
                      <text
                        x={box.left + floor.image.width / 160}
                        y={box.top + floor.image.width / 160}
                        fontSize={Math.max(10, floor.image.width / 85)}
                      >
                        {source.name}
                      </text>
                    </g>
                  );
                })}
                {stairsShown.map((stair) => (
                  <rect
                    key={`stair-${stair.index}`}
                    className={`plan-stair ${stair.built || stair.matched ? 'built' : 'skipped'}`}
                    x={stair.pixels!.left}
                    y={stair.pixels!.top}
                    width={stair.pixels!.right - stair.pixels!.left}
                    height={stair.pixels!.bottom - stair.pixels!.top}
                  >
                    <title>{stair.reason || stair.note}</title>
                  </rect>
                ))}
                {floorBuild.openings.map((opening) => (
                  <circle
                    key={opening.id}
                    className={`plan-opening ${opening.kind} ${opening.built ? 'built' : 'skipped'}`}
                    cx={opening.x}
                    cy={opening.y}
                    r={Math.max(5, floor.image.width / 160)}
                  >
                    <title>
                      {opening.kind} {opening.built ? '' : `— not built: ${opening.reason}`}
                    </title>
                  </circle>
                ))}
              </svg>
            </div>
            <figcaption>
              <span className="legend built" /> Built room <span className="legend left-out" /> Left
              out <span className="legend door" /> Door <span className="legend window" /> Window{' '}
              <span className="legend stair" /> Stair
              {active > 0 && (
                <>
                  {' '}
                  <span className="legend below" /> {floors[active - 1].reading.level}
                </>
              )}{' '}
              <span className="legend skipped" /> Not built
            </figcaption>
          </figure>
          <div className="floor-plan-panel">
            {active === 0 && (
              <label className="field-label">
                {newHouse ? 'New house name' : 'House'}
                <input
                  maxLength={100}
                  value={newHouse ? name : houseName}
                  disabled={!newHouse}
                  onChange={(event) => setName(event.target.value)}
                />
              </label>
            )}
            <div className="floor-plan-fields">
              <label className="field-label">
                Floor
                <input
                  maxLength={60}
                  value={floor.reading.level}
                  onChange={(event) =>
                    updateFloor(active, {
                      reading: { ...floor.reading, level: event.target.value },
                    })
                  }
                />
              </label>
              <label className="field-label">
                Floor-to-floor (m)
                <input
                  inputMode="decimal"
                  placeholder={`${DEFAULT_WALL_HEIGHT} assumed`}
                  value={floor.wallHeight}
                  onChange={(event) => updateFloor(active, { wallHeight: event.target.value })}
                />
              </label>
            </div>
            {active > 0 && (
              <div className="floor-plan-alignment">
                <p>
                  Placed on {floors[active - 1].reading.level} by matching{' '}
                  {floorBuild.alignment === 'stairs' ? 'the stairs' : 'outlines'}. The dashed
                  outline is the floor below; shift this floor if they do not line up.
                </p>
                <label>
                  East (m)
                  <input
                    inputMode="decimal"
                    placeholder="0"
                    value={floor.nudge.x}
                    onChange={(event) =>
                      updateFloor(active, { nudge: { ...floor.nudge, x: event.target.value } })
                    }
                  />
                </label>
                <label>
                  South (m)
                  <input
                    inputMode="decimal"
                    placeholder="0"
                    value={floor.nudge.z}
                    onChange={(event) =>
                      updateFloor(active, { nudge: { ...floor.nudge, z: event.target.value } })
                    }
                  />
                </label>
              </div>
            )}
            <p className="floor-plan-summary">
              {builtRooms.length} of {floor.reading.rooms.length} rooms ·{' '}
              {floorBuild.openings.length - skipped.length} of {floorBuild.openings.length} openings
              {floorBuild.metersPerPixel
                ? ` · scale from ${floorBuild.scaleSamples} printed dimension${floorBuild.scaleSamples === 1 ? '' : 's'}`
                : ''}
              {floors.length > 1 ? ` · floor at ${floorBuild.elevation} m` : ''}
            </p>
            <table className="floor-plan-rooms">
              <thead>
                <tr>
                  <th aria-label="Build" />
                  <th>Room</th>
                  <th>Plan (m)</th>
                  <th>Built (m)</th>
                </tr>
              </thead>
              <tbody>
                {floor.reading.rooms.map((source) => {
                  const room = floorBuild.rooms.find((item) => item.id === source.id)!;
                  const left = floor.excluded.includes(source.id);
                  return (
                    <tr
                      key={`${floor.key}-${source.id}`}
                      className={room.included ? '' : 'left-out'}
                      onMouseEnter={() => setFocus(source.id)}
                      onMouseLeave={() => setFocus(null)}
                    >
                      <td>
                        <input
                          type="checkbox"
                          aria-label={`Build ${source.name}`}
                          checked={!left}
                          onChange={() =>
                            updateFloor(active, {
                              excluded: left
                                ? floor.excluded.filter((id) => id !== source.id)
                                : [...floor.excluded, source.id],
                            })
                          }
                        />
                      </td>
                      <td>
                        <input
                          aria-label="Room name"
                          maxLength={60}
                          value={source.name}
                          onChange={(event) => updateRoom(source.id, { name: event.target.value })}
                        />
                        <select
                          aria-label="Room kind"
                          value={source.kind}
                          onChange={(event) =>
                            updateRoom(source.id, {
                              kind: event.target.value as (typeof kinds)[number],
                            })
                          }
                        >
                          {kinds.map((kind) => (
                            <option key={kind}>{kind}</option>
                          ))}
                        </select>
                      </td>
                      <td className="plan-dimensions">
                        <input
                          aria-label="Printed width left to right, meters"
                          inputMode="decimal"
                          placeholder="—"
                          defaultValue={meters(source.widthM)}
                          onBlur={(event) => {
                            // Leave an untouched (display-rounded) reading at full precision.
                            if (event.target.value !== meters(source.widthM))
                              updateRoom(source.id, { widthM: parseMeters(event.target.value) });
                          }}
                        />
                        ×
                        <input
                          aria-label="Printed depth top to bottom, meters"
                          inputMode="decimal"
                          placeholder="—"
                          defaultValue={meters(source.depthM)}
                          onBlur={(event) => {
                            if (event.target.value !== meters(source.depthM))
                              updateRoom(source.id, { depthM: parseMeters(event.target.value) });
                          }}
                        />
                        {source.dimensionLabel && <small>{source.dimensionLabel}</small>}
                      </td>
                      <td>
                        {room.included ? (
                          <span className={room.mismatch ? 'warn' : ''} title={room.mismatch}>
                            {room.mismatch && <TriangleAlert size={12} />}
                            {room.width} × {room.depth}
                          </span>
                        ) : (
                          <small>{room.excludedReason}</small>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {floorBuild.stairs.length > 0 && (
              <ul className="floor-plan-stairs">
                {floorBuild.stairs.map((stair) => (
                  <li key={stair.index} className={stair.built || stair.matched ? '' : 'skipped'}>
                    {stair.built || stair.matched ? (
                      <Check size={12} />
                    ) : (
                      <TriangleAlert size={12} />
                    )}{' '}
                    {stair.note}
                    {stair.built
                      ? ' — built.'
                      : stair.matched
                        ? ' — the same flight, built from the floor below.'
                        : ` — not built: ${stair.reason}`}
                  </li>
                ))}
              </ul>
            )}
            {(floor.reading.uncertainties.length > 0 ||
              floorBuild.notes.length > 0 ||
              build.notes.length > 0 ||
              skipped.length > 0 ||
              errors.length > 0 ||
              floorBuild.wallHeightAssumed ||
              builtRooms.some((room) => room.mismatch)) && (
              <div className="floor-plan-notes">
                <h3>Check before building</h3>
                <ul>
                  {errors.map((issue, index) => (
                    <li key={`e${index}`} className="error">
                      {issue.message}
                    </li>
                  ))}
                  {[...floorBuild.notes, ...build.notes].map((text, index) => (
                    <li key={`n${index}`}>{text}</li>
                  ))}
                  {builtRooms
                    .filter((room) => room.mismatch)
                    .map((room) => (
                      <li key={`m${room.id}`}>
                        {room.name}: {room.mismatch}
                      </li>
                    ))}
                  {floorBuild.wallHeightAssumed && (
                    <li>No ceiling height is printed; {DEFAULT_WALL_HEIGHT} m is assumed.</li>
                  )}
                  {skipped.length > 0 && (
                    <li>
                      {skipped.length} opening{skipped.length === 1 ? ' was' : 's were'} not built:{' '}
                      {skipped.map((opening) => `${opening.id} (${opening.reason})`).join('; ')}
                    </li>
                  )}
                  {floor.reading.uncertainties.map((text, index) => (
                    <li key={`u${index}`} className="reader">
                      {text}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {sameSheetLevels.length > 0 && floors.length < 4 && (
              <div className="floor-plan-more">
                {sameSheetLevels.map((level) => (
                  <button
                    key={level}
                    className="text-button"
                    disabled={!!busy || disabled}
                    onClick={() => void read(floor.image, level)}
                  >
                    {busy === 'reading' ? (
                      <LoaderCircle size={14} className="spin" />
                    ) : (
                      <Plus size={14} />
                    )}{' '}
                    Read {level} from this sheet
                  </button>
                ))}
              </div>
            )}
            {floors.length > 1 && (
              <div className="floor-plan-order">
                <button
                  className="text-button"
                  disabled={!!busy || active === 0}
                  onClick={() => moveFloor(active, -1)}
                >
                  <ArrowDown size={14} /> Move down
                </button>
                <button
                  className="text-button"
                  disabled={!!busy || active === floors.length - 1}
                  onClick={() => moveFloor(active, 1)}
                >
                  <ArrowUp size={14} /> Move up
                </button>
                <button
                  className="text-button"
                  disabled={!!busy}
                  onClick={() => removeFloor(active)}
                >
                  <Trash2 size={14} /> Remove this floor
                </button>
              </div>
            )}
            <p className="floor-plan-footnote">
              Rooms are built as rectangles snapped to shared walls, and each stair as one straight
              flight. Furniture and materials can be added afterwards in the design chat.
            </p>
          </div>
          {error && (
            <p className="inline-error floor-plan-error" role="alert">
              {error}
            </p>
          )}
          <div className="floor-plan-actions">
            <button
              className="text-button"
              disabled={!!busy}
              onClick={() => {
                if (floors.length === 1) {
                  setFloors([]);
                  setPicking(true);
                } else removeFloor(active);
                setError('');
              }}
            >
              <ArrowLeft size={15} />{' '}
              {floors.length === 1 ? 'Choose another image' : 'Discard this floor'}
            </button>
            <button
              className="primary"
              disabled={!build.scene || !!busy || disabled}
              onClick={submit}
            >
              {busy === 'building' ? (
                <LoaderCircle size={15} className="spin" />
              ) : (
                <Check size={15} />
              )}{' '}
              {newHouse ? 'Build as a new house' : 'Build house'}
              {floors.length > 1 ? ` (${floors.length} floors)` : ''}
            </button>
          </div>
        </div>
      )}
      {picking && error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
    </Modal>
  );
}
