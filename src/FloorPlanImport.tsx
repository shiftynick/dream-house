import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  FileImage,
  LoaderCircle,
  TriangleAlert,
  Upload,
} from 'lucide-react';
import { api } from './api';
import Modal from './Modal';
import { openPdf, renderPdfPage, type OpenPdf } from './pdfPages';
import { emptyScene, roomSchema, type Scene } from '../shared/model';
import { buildFloorPlan, DEFAULT_WALL_HEIGHT, type FloorPlanReading } from '../shared/floor-plan';

type PlanImage = { url: string; width: number; height: number; fileName: string };
const MAX_SIDE = 2400;
const kinds = roomSchema.shape.kind.options;

type PlanPdf = OpenPdf & { fileName: string; page: number };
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
  const [reading, setReading] = useState<FloorPlanReading | null>(null);
  const [excluded, setExcluded] = useState<string[]>([]);
  const [wallHeight, setWallHeight] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState<'reading' | 'building' | null>(null);
  const [error, setError] = useState('');
  const [focus, setFocus] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const build = useMemo(() => {
    if (!reading || !image) return null;
    const height = Number(wallHeight);
    return buildFloorPlan(reading, image, emptyScene, {
      name: newHouse ? name.trim() || 'Imported plan' : houseName,
      excludedRoomIds: excluded,
      wallHeight: wallHeight && height >= 2.2 && height <= 6 ? height : undefined,
    });
  }, [reading, image, excluded, wallHeight, name, newHouse, houseName]);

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
      setReading(null);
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
  const read = async () => {
    if (!image) return;
    setError('');
    setBusy('reading');
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const result = await api<{ reading: FloorPlanReading }>('floor-plan/read', {
        method: 'POST',
        body: JSON.stringify({ image: image.url, note: note.trim() || undefined }),
        signal: controller.signal,
      });
      setReading({
        ...result.reading,
        title: result.reading.title && tidy(result.reading.title),
        rooms: result.reading.rooms.map((room) => ({ ...room, name: tidy(room.name) })),
      });
      setExcluded([]);
      setWallHeight(result.reading.wallHeightM ? String(result.reading.wallHeightM) : '');
      setName(
        tidy(result.reading.title || '') || image.fileName.replace(/\.[^.]+$/, '').slice(0, 100),
      );
    } catch (failure) {
      if (!controller.signal.aborted) setError((failure as Error).message);
    } finally {
      abortRef.current = null;
      setBusy(null);
    }
  };
  const updateRoom = (id: string, patch: Partial<FloorPlanReading['rooms'][number]>) =>
    setReading(
      (current) =>
        current && {
          ...current,
          rooms: current.rooms.map((room) => (room.id === id ? { ...room, ...patch } : room)),
        },
    );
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

  const errors = build?.issues.filter((issue) => issue.severity === 'error') || [];
  const skipped = build?.openings.filter((opening) => !opening.built) || [];
  const builtRooms = build?.rooms.filter((room) => room.included) || [];

  return (
    <Modal
      title="Import a floor plan"
      subtitle="Upload a drawing of one floor. The design model reads its rooms, doors and windows; you check the reading before anything is built."
      onClose={close}
      wide
      className={reading ? 'floor-plan-modal' : undefined}
    >
      {!reading && (
        <div className="floor-plan-pick">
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
              placeholder="e.g. Dimensions are interior; the garage is not part of the house"
              value={note}
              disabled={!!busy}
              onChange={(event) => setNote(event.target.value)}
            />
            <small>
              A sharp drawing of a single floor with printed room dimensions reads best. Reading
              uses one or two model calls and can take a couple of minutes.
            </small>
          </label>
          <div className="floor-plan-actions">
            {busy === 'reading' ? (
              <button className="text-button" onClick={() => abortRef.current?.abort()}>
                Cancel
              </button>
            ) : (
              <span />
            )}
            <button
              className="primary"
              disabled={!image || !!busy || loading || disabled}
              onClick={read}
            >
              {busy === 'reading' ? (
                <>
                  <LoaderCircle size={15} className="spin" /> Reading the plan…
                </>
              ) : (
                <>
                  <Upload size={15} /> Read plan
                </>
              )}
            </button>
          </div>
        </div>
      )}
      {reading && image && build && (
        <div className="floor-plan-review">
          <figure className="floor-plan-figure">
            <div className="floor-plan-canvas">
              <img src={image.url} alt="Uploaded floor plan" />
              <svg viewBox={`0 0 ${image.width} ${image.height}`} aria-hidden="true">
                {reading.rooms.map((source) => {
                  const room = build.rooms.find((item) => item.id === source.id)!;
                  const box = room.pixels || {
                    left: source.left * image.width,
                    top: source.top * image.height,
                    right: source.right * image.width,
                    bottom: source.bottom * image.height,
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
                        x={box.left + image.width / 160}
                        y={box.top + image.width / 160}
                        fontSize={Math.max(10, image.width / 85)}
                      >
                        {source.name}
                      </text>
                    </g>
                  );
                })}
                {build.openings.map((opening) => (
                  <circle
                    key={opening.id}
                    className={`plan-opening ${opening.kind} ${opening.built ? 'built' : 'skipped'}`}
                    cx={opening.x}
                    cy={opening.y}
                    r={Math.max(5, image.width / 160)}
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
              <span className="legend skipped" /> Not built
            </figcaption>
          </figure>
          <div className="floor-plan-panel">
            <div className="floor-plan-fields">
              <label className="field-label">
                {newHouse ? 'New house name' : 'House'}
                <input
                  maxLength={100}
                  value={newHouse ? name : houseName}
                  disabled={!newHouse}
                  onChange={(event) => setName(event.target.value)}
                />
              </label>
              <label className="field-label">
                Wall height (m)
                <input
                  inputMode="decimal"
                  placeholder={`${DEFAULT_WALL_HEIGHT} assumed`}
                  value={wallHeight}
                  onChange={(event) => setWallHeight(event.target.value)}
                />
              </label>
            </div>
            <p className="floor-plan-summary">
              {reading.level} · {builtRooms.length} of {reading.rooms.length} rooms ·{' '}
              {build.openings.length - skipped.length} of {build.openings.length} openings
              {build.metersPerPixel
                ? ` · scale from ${build.scaleSamples} printed dimension${build.scaleSamples === 1 ? '' : 's'}`
                : ''}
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
                {reading.rooms.map((source) => {
                  const room = build.rooms.find((item) => item.id === source.id)!;
                  const left = excluded.includes(source.id);
                  return (
                    <tr
                      key={source.id}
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
                            setExcluded((ids) =>
                              left ? ids.filter((id) => id !== source.id) : [...ids, source.id],
                            )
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
                            // Leave an untouched (display-rounded) reading at full precision.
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
            {(reading.uncertainties.length > 0 ||
              build.notes.length > 0 ||
              skipped.length > 0 ||
              errors.length > 0 ||
              build.wallHeightAssumed ||
              builtRooms.some((room) => room.mismatch)) && (
              <div className="floor-plan-notes">
                <h3>Check before building</h3>
                <ul>
                  {errors.map((issue, index) => (
                    <li key={`e${index}`} className="error">
                      {issue.message}
                    </li>
                  ))}
                  {build.notes.map((text, index) => (
                    <li key={`n${index}`}>{text}</li>
                  ))}
                  {builtRooms
                    .filter((room) => room.mismatch)
                    .map((room) => (
                      <li key={`m${room.id}`}>
                        {room.name}: {room.mismatch}
                      </li>
                    ))}
                  {build.wallHeightAssumed && (
                    <li>No ceiling height is printed; {DEFAULT_WALL_HEIGHT} m is assumed.</li>
                  )}
                  {skipped.length > 0 && (
                    <li>
                      {skipped.length} opening{skipped.length === 1 ? ' was' : 's were'} not built:{' '}
                      {skipped.map((opening) => `${opening.id} (${opening.reason})`).join('; ')}
                    </li>
                  )}
                  {reading.uncertainties.map((text, index) => (
                    <li key={`u${index}`} className="reader">
                      {text}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <p className="floor-plan-footnote">
              Rooms are built as rectangles snapped to shared walls. Furniture, materials and stairs
              can be added afterwards in the design chat.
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
                setReading(null);
                setError('');
              }}
            >
              <ArrowLeft size={15} /> Choose another image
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
            </button>
          </div>
        </div>
      )}
      {!reading && error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
    </Modal>
  );
}
