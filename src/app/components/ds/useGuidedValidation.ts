import { useCallback, useEffect, useRef, useState } from "react";

import { type FieldErrors, focusFirstInvalid, hasFieldErrors, invalidControlProps } from "../../lib/guidedValidation";

/**
 * Moves focus to the first invalid control under `rootRef` after the render that marks it (see lib/guidedValidation). For forms that
 * already decide when their own field errors show (e.g. a touched/blur rule): call `requestFocus()` when a submission is blocked.
 */
export function useGuidedFocus<T extends HTMLElement = HTMLElement>() {
  const rootRef = useRef<T | null>(null);
  const [request, setRequest] = useState(0);
  useEffect(() => {
    if (request > 0) focusFirstInvalid(rootRef.current);
  }, [request]);
  const requestFocus = useCallback(() => setRequest((value) => value + 1), []);
  return { rootRef, requestFocus };
}

const NO_ERRORS: FieldErrors = {};

/**
 * Field errors computed from the current values (`errors`) are shown only after a blocked submission and clear one by one as values
 * become valid. `check()` returns true when the form may be submitted; otherwise it shows every error and guides to the first.
 */
export function useGuidedValidation<T extends HTMLElement = HTMLElement>(errors: FieldErrors) {
  const { rootRef, requestFocus } = useGuidedFocus<T>();
  const [attempted, setAttempted] = useState(false);
  const shown = attempted ? errors : NO_ERRORS;
  const check = () => {
    if (!hasFieldErrors(errors)) return true;
    setAttempted(true);
    requestFocus();
    return false;
  };
  const reset = useCallback(() => setAttempted(false), []);
  const errorFor = (id: string) => shown[id] || "";
  const controlProps = (id: string, describedBy?: string) => invalidControlProps(id, shown[id], describedBy);
  return { rootRef, attempted, shown, check, reset, errorFor, controlProps };
}
