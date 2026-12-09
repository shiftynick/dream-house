# Floor plan import

**Import a floor plan** (on an empty site, or **My houses → Import a floor plan as a new house**) turns 2D drawings of one or more floors into Terrain rooms and stairs.

1. **Read.** A PDF is rendered in the browser with pdf.js (loaded on demand, XFA off). A multi-page set shows a page picker. The browser caps the page or image at 2400 px on white and sends it to `POST /api/floor-plan/read`, optionally naming the one floor to read when a sheet draws several. The server makes one isolated call to the selected design model (Codex or Gateway). That call can only use `submit_floor_plan_reading`, and a malformed submission gets one corrective retry. The reading (`shared/floor-plan.ts`) lists:
   - rooms as image-fraction boxes on wall centerlines, with printed dimensions converted to meters;
   - every door, window and opening as a point;
   - each stair flight as a box, with the image direction of its higher end and whether it leads up or down;
   - the north arrow, other floor plans drawn on the same image, and uncertainties.

   Reading never edits a house.
2. **Floors.** Each floor is read separately. Use **Add the floor above** to choose another image or PDF page, or **Read *floor* from this sheet** when the reader saw another plan on the same image. Floors stack lowest first and can be reordered or removed. Each floor sits at the sum of the floor-to-floor heights below it: printed, entered, or an assumed 2.7 m.
3. **Review.** `buildFloorPlans` runs in the browser on every edit:
   - **Scale and snapping:** each floor's scale is the median of its printed dimensions. The drawing is rotated for the north arrow, and nearby wall lines are snapped within 0.35 m.
   - **Placement:** the first floor is centered on the site. An upper floor is placed over the floor below by matching its stair box to the lower floor's stair. With no stairs, it uses the corner or center alignment that overlaps the lower footprint most. An east/south offset corrects either. Upper walls within 0.35 m of a wall below snap onto it.
   - **Openings:** each opening point is assigned to the nearest wall on its own floor. If a room is across that wall, it becomes a `connect_rooms` passage; otherwise it becomes an exterior aperture.
   - **Stairs:** one straight `add_stairs` and `link_stairs` flight is built between consecutive floors. It comes from the lower floor's UP stair, or else the upper floor's DN stair. It may slide up to 0.6 m along its run so both ends land inside rooms.
   - **Furniture:** imported rooms get the default furnishings, fitted with `arrange_furniture`.

   The dialog draws built rooms, stairs, openings and (on upper floors) the floor below over each drawing. It lists size mismatches, unbuilt openings and stairs with reasons, rooms with no door or stair, and the reader's uncertainties.
4. **Build.** An empty current house is filled in place and keeps its name; otherwise a new house is created under the name you give. The validated scene is committed as one undo step. The brief gets a confirmed `floor-plan-source` intent and assumption notes for guessed heights and the reader's uncertainties.

Limits: PDF, PNG, JPEG or WebP; password-protected PDFs are refused. Up to four floors and Terrain's 32-room total. Floors stack upward from ground level, so a basement is imported as the lowest storey above ground. Rooms are rectangles only; the reader splits L-shaped spaces. Each pair of floors gets one straight flight, and a turning stair is approximated by its longest flight. Spaces narrower than Terrain's 0.9 m minimum room size, such as shallow closets, are left out. A floor with no printed dimensions needs one room size entered before it can be built. Door and window sizes default to 0.9 m and 1.2 m when they are not printed. Sills are 0.9 m and heads are 2.1 m.
