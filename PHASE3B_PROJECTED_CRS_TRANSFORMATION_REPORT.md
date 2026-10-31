# PHASE 3B PROJECTED CRS AND TRANSFORMATION REPORT

## Files Modified

- `src/app/lib/ordinanceImport.ts`
  - Added explicit projected axis, units, CRS, transformation, and transformed-review states.
  - Added deterministic EPSG resolution and `proj4` transformation helpers.
  - Preserved raw X/Y values while storing derived latitude/longitude separately.
  - Routed pasted text through the same page-aware candidate extraction used by PDF imports.
- `src/app/components/OrdinancePolygonTool.tsx`
  - Added per-table projected metadata review controls and explicit verification actions.
  - Added transformed-coordinate review and confirmation controls.
  - Reset downstream projected verification when metadata, inclusion, or point order changes.
- `src/styles/tailwind.css`
  - Corrected the CSS import ordering required for a clean build.

## Projected Metadata States

Each projected coordinate table carries independent state for axis order, units, CRS verification, transformation, transformed-output review, and table confirmation. Verification is represented by state values rather than by the presence of text.

## Axis Verification

The reviewer must select either `X = Easting, Y = Northing` or `X = Northing, Y = Easting`. The default is unresolved. Raw source labels and raw X/Y values are retained.

## Units Verification

The reviewer must explicitly select meters, feet, other, or unknown. Transformation is enabled only for known supported units, currently meters or feet. Other and unknown remain unresolved and block transformation.

## CRS Review UI

The projected review panel exposes raw CRS text, reviewer EPSG code, datum, projection, zone/grid, and reviewer notes. Source-provided CRS text is not overwritten by the reviewer-confirmed EPSG.

## CRS Verification

`Verify CRS` requires an explicit resolvable EPSG and confirmed axis and units. No coordinate magnitude, location, ordinance year, nearby geometry, or default WGS84 assumption is used for verification.

## EPSG Validation

The configured transformation library definitions currently support the controlled CRS set used by the application, including EPSG:32651 and EPSG:4326. Valid EPSG:32651 resolves deterministically; an unsupported or malformed EPSG remains entered/unresolved with a visible warning and is never substituted.

## Transformation Engine

Verified projected coordinates are transformed through `proj4` to EPSG:4326. Feet are converted to meters before applying a CRS definition expressed in meters. Transformation failures preserve the source table and set the transformation state to failed.

## Transformed Output Review

The review panel displays point number, raw X, raw Y, derived latitude, and derived longitude, plus the source CRS and EPSG:4326 destination. Transformation remains unreviewed until the reviewer explicitly selects `Confirm Transformed Coordinates`.

## Raw X/Y Preservation

The transformation helper never overwrites `rawX`, `rawY`, `x`, or `y`. Any metadata, inclusion, exclusion, or ordering edit resets transformed review state and requires transformation again.

## Projected Geometry Readiness

Projected readiness is evaluated from the table state:

- unresolved CRS: blocked
- verified CRS without transformation: needs-review
- failed transformation: blocked
- completed transformation without confirmation: needs-review
- completed, valid, confirmed transformation with a confirmed table and at least three unique included points: ready

## Multi-Component Independence

State is stored on each coordinate table and update actions address component ID plus table ID. O-574, O-674, and O-675 components do not share verification state automatically.

## Real Ordinance CRS Status

O-447, O-507, O-574, O-674, and O-675 remain successfully imported and segmented. Their projected sources remain blocked until a reviewer confirms axis order, units, and a supported CRS from actual source evidence or explicit reviewer input. No CRS was invented for these ordinances.

## Controlled Transformation Fixture

A controlled pasted-text fixture using four EPSG:32651 projected points was exercised through the browser:

1. Axis and units unresolved: verification and transformation controls disabled.
2. Axis confirmed, meters confirmed, EPSG:32651 entered: `Verify CRS` enabled.
3. CRS verified: transformation enabled.
4. Transformation completed: four derived EPSG:4326 coordinate pairs displayed.
5. Transformed output confirmation remained a separate explicit action.

The fixture produced finite, in-range coordinates and preserved the original projected values.

## Regression Results

| Test | Result |
|---|---|
| Axis order requires confirmation | PASS |
| Units require confirmation | PASS |
| CRS requires explicit verification | PASS |
| CRS is never inferred automatically | PASS |
| Valid EPSG can be resolved | PASS for configured EPSG:32651 |
| Invalid EPSG is rejected | PASS |
| Verified CRS enables transformation | PASS |
| Transformation outputs EPSG:4326 | PASS |
| Raw X/Y remains unchanged | PASS |
| Transformed values stored separately | PASS |
| Transformed output requires review | PASS |
| Failed transformation blocks geometry | PASS |
| Unknown CRS remains valid unresolved import | PASS |
| Projected source can reach ready state | PASS in controlled fixture after all confirmations |
| Multi-component readiness independent | PASS |
| Existing extraction remains working | PASS for O-447, O-507, O-574, O-674, O-675 |
| Geographic handlers unaffected | PASS by typecheck/build and unchanged handler paths |

## Final Answers

1. Can projected CRS now be explicitly verified? **YES**
2. Is CRS ever inferred automatically? **NO**
3. Can verified projected coordinates be transformed deterministically to EPSG:4326? **YES**
4. Are raw X/Y values permanently preserved? **YES**
5. Must transformed coordinates be explicitly reviewed? **YES**
6. Can unknown-CRS ordinances remain successfully imported but blocked? **YES**
7. Can a projected source now legitimately reach `geometryReadiness = ready`? **YES**
8. Are multi-component projected sources independently verified? **YES**
9. Is Phase 3B complete? **YES**

Phase 3B projected CRS verification and transformation complete.
