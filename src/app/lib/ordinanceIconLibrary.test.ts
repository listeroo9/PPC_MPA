import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_ORDINANCE_ICON_BYTES,
  validateOrdinanceIconEditor,
  validateOrdinanceIconImage,
} from "./ordinanceIconValidation.ts";

test("icon image validation accepts supported image formats through the 5 MB limit", () => {
  assert.equal(validateOrdinanceIconImage({ type: "image/png", size: MAX_ORDINANCE_ICON_BYTES }), undefined);
  assert.equal(validateOrdinanceIconImage({ type: "image/jpeg", size: 12 }), undefined);
  assert.equal(validateOrdinanceIconImage({ type: "image/webp", size: 12 }), undefined);
  assert.equal(validateOrdinanceIconImage({ type: "image/gif", size: 12 }), undefined);
});

test("icon image validation rejects unsupported, oversized, and empty files", () => {
  assert.equal(validateOrdinanceIconImage({ type: "text/plain", size: 10 }), "Choose a PNG, JPEG, WebP, or GIF image.");
  assert.equal(validateOrdinanceIconImage({ type: "image/png", size: MAX_ORDINANCE_ICON_BYTES + 1 }), "Icon images must be 5 MB or smaller.");
  assert.equal(validateOrdinanceIconImage({ type: "image/png", size: 0 }), "Choose a non-empty image file.");
});

test("icon editor validation requires category, name, and a new image", () => {
  assert.equal(
    validateOrdinanceIconEditor({ category: "", name: "Icon", file: null, hasExistingImage: false }),
    "Select an icon category.",
  );
  assert.equal(
    validateOrdinanceIconEditor({ category: "allowed", name: " ", file: null, hasExistingImage: false }),
    "Icon name is required.",
  );
  assert.equal(
    validateOrdinanceIconEditor({ category: "allowed", name: "New icon", file: null, hasExistingImage: false }),
    "Choose a valid icon image.",
  );
  assert.equal(
    validateOrdinanceIconEditor({ category: "prohibited", name: "Existing", file: null, hasExistingImage: true }),
    undefined,
  );
});
